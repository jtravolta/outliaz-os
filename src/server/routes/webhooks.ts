import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb, type DrizzleD1 } from "../../db/client";
import {
  mailboxes,
  messages,
  prospectEvents,
  prospects,
  suppressions,
  threads,
  webhookEvents,
  workspaces,
} from "../../db/schema";
import { validateStageTransition } from "../../shared/gates";
import type { PipelineStage } from "../../shared/taxonomy";
import { normalizeEmail } from "../auth/service";
import { getWorkspaceCredential, randomHex } from "../crypto/vault";
import {
  fetchReceivedResendEmail,
  registerMockReceivedEmail,
} from "../email/resend";
import { type Env, log } from "../env";
import { type AppEnv, requireSession } from "../middleware/session";
import { stopActiveEnrollmentsForProspect } from "../services/enrollments-stop";

const SVIX_TOLERANCE_SECONDS = 300; // 5 minutes
const MESSAGE_PREVIEW_MAX_LEN = 180;

export interface SvixHeaders {
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
}

export interface ResendWebhookPayload {
  type: string;
  created_at?: string;
  data?: {
    email_id?: string;
    from?: string;
    to?: string | string[];
    subject?: string;
    created_at?: string;
    bounce?: {
      message?: string;
      type?: string;
      subType?: string;
    };
    click?: {
      link?: string;
      timestamp?: string;
    };
    [key: string]: unknown;
  };
}

export interface ProcessWebhookResult {
  ok: true;
  duplicate?: boolean;
  handled: string;
}

function base64ToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  const cleaned = input.trim();
  if (!cleaned) return null;
  try {
    const binary = atob(cleaned);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeSvixSecret(secret: string): Uint8Array<ArrayBuffer> | null {
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("whsec_")) {
    return base64ToBytes(trimmed.slice("whsec_".length));
  }
  const decoded = base64ToBytes(trimmed);
  if (decoded) return decoded;
  const encoded = new TextEncoder().encode(trimmed);
  const buffer = new ArrayBuffer(encoded.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(encoded);
  return copy;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function computeSvixHmacBytes(
  rawBody: string,
  svixId: string,
  svixTimestamp: string,
  secretBytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signedPayload = `${svixId}.${svixTimestamp}.${rawBody}`;
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(signedPayload),
  );
  return new Uint8Array(sigBuffer);
}

export async function signSvixPayload(
  rawBody: string,
  svixId: string,
  svixTimestamp: string,
  secret: string,
): Promise<string> {
  const secretBytes = decodeSvixSecret(secret);
  if (!secretBytes) {
    throw new Error("Invalid Svix webhook secret");
  }
  const mac = await computeSvixHmacBytes(
    rawBody,
    svixId,
    svixTimestamp,
    secretBytes,
  );
  return `v1,${bytesToBase64(mac)}`;
}

export async function verifySvixSignature(
  rawBody: string,
  headers: SvixHeaders,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const svixId = headers.svixId?.trim() ?? "";
  const svixTimestamp = headers.svixTimestamp?.trim() ?? "";
  const svixSignature = headers.svixSignature?.trim() ?? "";

  if (!svixId || !svixTimestamp || !svixSignature || !secret.trim()) {
    return false;
  }

  if (!/^\d+$/.test(svixTimestamp)) {
    return false;
  }
  const timestampSec = Number.parseInt(svixTimestamp, 10);
  if (
    !Number.isFinite(timestampSec) ||
    Math.abs(nowSec - timestampSec) > SVIX_TOLERANCE_SECONDS
  ) {
    return false;
  }

  const secretBytes = decodeSvixSecret(secret);
  if (!secretBytes) {
    return false;
  }

  const expectedMac = await computeSvixHmacBytes(
    rawBody,
    svixId,
    svixTimestamp,
    secretBytes,
  );

  const tokens = svixSignature.split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    const commaIdx = token.indexOf(",");
    if (commaIdx <= 0) continue;
    const version = token.slice(0, commaIdx);
    const sigBase64 = token.slice(commaIdx + 1);
    if (version !== "v1" || !sigBase64) continue;

    const providedMac = base64ToBytes(sigBase64);
    if (!providedMac) continue;
    if (timingSafeEqualBytes(providedMac, expectedMac)) {
      return true;
    }
  }

  return false;
}

function extractEmailAddress(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  const angleMatch = trimmed.match(/<([^<>]+)>/);
  const candidate = angleMatch ? angleMatch[1].trim() : trimmed;
  return candidate;
}

function extractRecipientList(to: string | string[] | undefined): string[] {
  if (Array.isArray(to)) {
    return to.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof to === "string" && to.trim()) {
    return [to.trim()];
  }
  return [];
}

function stripPlusTag(email: string): string {
  const atIdx = email.indexOf("@");
  if (atIdx <= 0) return email;
  const local = email.slice(0, atIdx);
  const plusIdx = local.indexOf("+");
  if (plusIdx <= 0) return email;
  return `${local.slice(0, plusIdx)}${email.slice(atIdx)}`;
}

function extractThreadIdFromRecipients(recipients: string[]): string | null {
  for (const recipient of recipients) {
    const email = extractEmailAddress(recipient);
    const match = email.match(/^[^+@]+\+(thr_[a-zA-Z0-9_-]+)@/i) ??
      email.match(/^replies\+([a-zA-Z0-9_-]+)@/i);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function extractMessageIds(headerValue: string | null | undefined): string[] {
  if (!headerValue) return [];
  const matches = headerValue.match(/<[^>]+>/g);
  if (matches && matches.length > 0) {
    return matches.map((m) => m.trim());
  }
  const trimmed = headerValue.trim();
  return trimmed ? [trimmed] : [];
}

function extractProviderIdFromMessageIdHeader(headerId: string): string | null {
  const cleaned = headerId.trim().replace(/^<|>$/g, "");
  const atIdx = cleaned.indexOf("@");
  if (atIdx <= 0) return null;
  return cleaned.slice(0, atIdx).trim() || null;
}

function buildPreview(text: string | null | undefined): string {
  const normalized = (text ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length <= MESSAGE_PREVIEW_MAX_LEN) {
    return normalized;
  }
  return `${normalized.slice(0, MESSAGE_PREVIEW_MAX_LEN - 1)}…`;
}

async function handleEmailReceived(
  env: Env,
  db: DrizzleD1,
  workspaceId: string,
  payload: ResendWebhookPayload,
): Promise<ProcessWebhookResult> {
  const emailId = payload.data?.email_id?.trim();
  if (!emailId) {
    return { ok: true, handled: "email.received" };
  }

  // Secondary idempotency guard: if this Resend email_id was already stored
  // as an inbound message (e.g. re-delivered under a different svix-id), skip.
  const [existingInbound] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.providerMessageId, emailId),
        eq(messages.direction, "INBOUND"),
      ),
    );

  if (existingInbound) {
    return { ok: true, duplicate: true, handled: "email.received" };
  }

  const received = await fetchReceivedResendEmail(env, db, workspaceId, emailId);
  const nowIso = new Date().toISOString();
  const receivedAt = received.receivedAt || payload.created_at || nowIso;

  const senderEmail =
    extractEmailAddress(received.from) ||
    extractEmailAddress(payload.data?.from);
  const senderEmailNormalized = senderEmail ? normalizeEmail(senderEmail) : "";
  const allRecipients = [
    ...received.to,
    ...extractRecipientList(payload.data?.to),
  ];

  // 1. Match thread strictly within workspaceId
  let matchedThread: typeof threads.$inferSelect | null = null;

  const plusThreadId = extractThreadIdFromRecipients(allRecipients);
  if (plusThreadId) {
    const [byPlus] = await db
      .select()
      .from(threads)
      .where(
        and(eq(threads.id, plusThreadId), eq(threads.workspaceId, workspaceId)),
      );
    if (byPlus) {
      matchedThread = byPlus;
    }
  }

  if (!matchedThread) {
    const candidateHeaderIds = [
      ...extractMessageIds(received.inReplyTo),
      ...extractMessageIds(received.references).reverse(),
    ];

    if (candidateHeaderIds.length > 0) {
      const [byHeader] = await db
        .select({ threadId: messages.threadId })
        .from(messages)
        .where(
          and(
            eq(messages.workspaceId, workspaceId),
            inArray(messages.messageIdHeader, candidateHeaderIds),
          ),
        );

      let matchedThreadId = byHeader?.threadId ?? null;

      if (!matchedThreadId) {
        const providerIds = candidateHeaderIds
          .map(extractProviderIdFromMessageIdHeader)
          .filter((id): id is string => Boolean(id));
        if (providerIds.length > 0) {
          const [byProviderId] = await db
            .select({ threadId: messages.threadId })
            .from(messages)
            .where(
              and(
                eq(messages.workspaceId, workspaceId),
                inArray(messages.providerMessageId, providerIds),
              ),
            );
          matchedThreadId = byProviderId?.threadId ?? null;
        }
      }

      if (matchedThreadId) {
        const [threadRow] = await db
          .select()
          .from(threads)
          .where(
            and(
              eq(threads.id, matchedThreadId),
              eq(threads.workspaceId, workspaceId),
            ),
          );
        if (threadRow) {
          matchedThread = threadRow;
        }
      }
    }
  }

  if (!matchedThread && senderEmailNormalized) {
    const [byContact] = await db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.workspaceId, workspaceId),
          eq(threads.contactEmailNormalized, senderEmailNormalized),
        ),
      )
      .orderBy(desc(threads.lastMessageAt), desc(threads.createdAt));
    if (byContact) {
      matchedThread = byContact;
    }
  }

  // 2. Match prospect strictly within workspaceId
  let matchedProspect: typeof prospects.$inferSelect | null = null;
  if (matchedThread?.prospectId) {
    const [byThreadProspect] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.id, matchedThread.prospectId),
          eq(prospects.workspaceId, workspaceId),
        ),
      );
    matchedProspect = byThreadProspect ?? null;
  }

  if (!matchedProspect && senderEmailNormalized) {
    const [byEmailProspect] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, workspaceId),
          eq(prospects.contactEmailNormalized, senderEmailNormalized),
        ),
      );
    matchedProspect = byEmailProspect ?? null;
  }

  // 2b. Match receiving mailbox by recipient email address within workspaceId
  const recipientEmailsNormalized = Array.from(
    new Set(
      allRecipients
        .map((r) => extractEmailAddress(r))
        .filter((e): e is string => Boolean(e))
        .flatMap((e) => {
          const norm = normalizeEmail(e);
          const stripped = stripPlusTag(norm);
          return stripped !== norm ? [norm, stripped] : [norm];
        }),
    ),
  );

  let matchedMailbox: typeof mailboxes.$inferSelect | null = null;
  if (recipientEmailsNormalized.length > 0) {
    const [byRecipient] = await db
      .select()
      .from(mailboxes)
      .where(
        and(
          eq(mailboxes.workspaceId, workspaceId),
          inArray(mailboxes.emailNormalized, recipientEmailsNormalized),
        ),
      );
    matchedMailbox = byRecipient ?? null;
  }

  // 3. Create or update thread
  const preview = buildPreview(received.text || received.subject);
  const threadId = matchedThread?.id ?? `thr_${randomHex(12)}`;
  const resolvedMailboxId =
    matchedThread?.mailboxId ?? matchedMailbox?.id ?? null;
  const mailboxAutoAssignee =
    matchedMailbox?.ownership === "PERSONAL"
      ? (matchedMailbox.ownerUserId ?? null)
      : null;

  if (!matchedThread) {
    await db.insert(threads).values({
      id: threadId,
      workspaceId,
      prospectId: matchedProspect?.id ?? null,
      enrollmentId: null,
      assignedUserId:
        matchedProspect?.ownerUserId ?? mailboxAutoAssignee ?? null,
      mailboxId: resolvedMailboxId,
      subject: received.subject || "(No subject)",
      contactEmail: senderEmail || null,
      contactEmailNormalized: senderEmailNormalized || null,
      status: "OPEN",
      lastMessageAt: receivedAt,
      lastMessagePreview: preview,
      unreadCount: 1,
      createdAt: receivedAt,
      updatedAt: nowIso,
    });
  } else {
    await db
      .update(threads)
      .set({
        status: "OPEN",
        unreadCount: matchedThread.unreadCount + 1,
        lastMessageAt: receivedAt,
        lastMessagePreview: preview,
        prospectId: matchedThread.prospectId ?? matchedProspect?.id ?? null,
        mailboxId: resolvedMailboxId,
        assignedUserId:
          matchedThread.assignedUserId ??
          matchedProspect?.ownerUserId ??
          mailboxAutoAssignee ??
          null,
        updatedAt: nowIso,
      })
      .where(
        and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)),
      );
  }

  // 4. Insert inbound message
  const messageId = `msg_${randomHex(12)}`;
  await db.insert(messages).values({
    id: messageId,
    workspaceId,
    threadId,
    prospectId: matchedProspect?.id ?? matchedThread?.prospectId ?? null,
    enrollmentId: matchedThread?.enrollmentId ?? null,
    sequenceStepId: null,
    sentByUserId: null,
    mailboxId: matchedMailbox?.id ?? resolvedMailboxId,
    direction: "INBOUND",
    channel: "EMAIL",
    fromEmail: senderEmail || received.from || "unknown@inbound.local",
    toEmail: allRecipients[0] ?? "",
    subject: received.subject || matchedThread?.subject || null,
    bodyText: received.text,
    bodyHtml: received.html,
    providerMessageId: emailId,
    messageIdHeader: received.messageId,
    inReplyTo: received.inReplyTo,
    referencesHeader: received.references,
    status: "RECEIVED",
    receivedAt,
    createdAt: receivedAt,
  });

  // 5. Prospect side effects: log reply, stop active enrollments, transition to REPLIED
  if (matchedProspect) {
    await db.insert(prospectEvents).values({
      id: `pe_${randomHex(12)}`,
      workspaceId,
      prospectId: matchedProspect.id,
      actorUserId: null,
      kind: "EMAIL_REPLIED",
      reason: "Inbound email reply received",
      payloadJson: JSON.stringify({
        threadId,
        messageId,
        providerMessageId: emailId,
        from: senderEmail,
      }),
      createdAt: nowIso,
    });

    await stopActiveEnrollmentsForProspect(
      db,
      env,
      workspaceId,
      matchedProspect.id,
      "Prospect replied",
    );

    const currentStage = matchedProspect.stage as PipelineStage;
    const transitionCheck = validateStageTransition(currentStage, "REPLIED", {
      isSystem: true,
    });
    if (transitionCheck.allowed) {
      await db
        .update(prospects)
        .set({
          stage: "REPLIED",
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(prospects.id, matchedProspect.id),
            eq(prospects.workspaceId, workspaceId),
          ),
        );

      await db.insert(prospectEvents).values({
        id: `pe_${randomHex(12)}`,
        workspaceId,
        prospectId: matchedProspect.id,
        actorUserId: null,
        kind: "STAGE_CHANGED",
        fromStage: currentStage,
        toStage: "REPLIED",
        reason: "Inbound reply received",
        payloadJson: JSON.stringify({
          threadId,
          messageId,
          automated: true,
        }),
        createdAt: nowIso,
      });
    }
  }

  log("info", "webhook.resend.email_received", {
    workspaceId,
    emailId,
    threadId,
    messageId,
    prospectId: matchedProspect?.id ?? null,
  });

  return { ok: true, handled: "email.received" };
}

async function handleDeliveryTelemetry(
  db: DrizzleD1,
  workspaceId: string,
  payload: ResendWebhookPayload,
): Promise<ProcessWebhookResult> {
  const emailId = payload.data?.email_id?.trim();
  if (!emailId) {
    return { ok: true, handled: payload.type };
  }

  const [msg] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.providerMessageId, emailId),
      ),
    );

  if (!msg) {
    return { ok: true, handled: payload.type };
  }

  const eventTime =
    payload.data?.click?.timestamp ||
    payload.created_at ||
    new Date().toISOString();

  if (payload.type === "email.delivered") {
    if (msg.status === "QUEUED" || msg.status === "SENT") {
      await db
        .update(messages)
        .set({ status: "DELIVERED" })
        .where(
          and(eq(messages.id, msg.id), eq(messages.workspaceId, workspaceId)),
        );
    }
  } else if (payload.type === "email.opened") {
    const nextStatus =
      msg.status === "QUEUED" ||
      msg.status === "SENT" ||
      msg.status === "DELIVERED"
        ? "OPENED"
        : msg.status;
    await db
      .update(messages)
      .set({
        openedAt: msg.openedAt ?? eventTime,
        status: nextStatus,
      })
      .where(
        and(eq(messages.id, msg.id), eq(messages.workspaceId, workspaceId)),
      );
  } else if (payload.type === "email.clicked") {
    const nextStatus =
      msg.status === "QUEUED" ||
      msg.status === "SENT" ||
      msg.status === "DELIVERED" ||
      msg.status === "OPENED"
        ? "CLICKED"
        : msg.status;
    await db
      .update(messages)
      .set({
        clickedAt: msg.clickedAt ?? eventTime,
        status: nextStatus,
      })
      .where(
        and(eq(messages.id, msg.id), eq(messages.workspaceId, workspaceId)),
      );
  }

  return { ok: true, handled: payload.type };
}

async function handleBounceOrComplaint(
  env: Env,
  db: DrizzleD1,
  workspaceId: string,
  payload: ResendWebhookPayload,
): Promise<ProcessWebhookResult> {
  const isComplaint = payload.type === "email.complained";
  const nowIso = new Date().toISOString();
  const eventTime = payload.created_at || nowIso;
  const emailId = payload.data?.email_id?.trim() ?? null;

  let matchedMsg: typeof messages.$inferSelect | null = null;
  if (emailId) {
    const [msg] = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(messages.providerMessageId, emailId),
        ),
      );
    matchedMsg = msg ?? null;
  }

  const recipients = extractRecipientList(payload.data?.to);
  const recipientEmail =
    matchedMsg?.toEmail ||
    extractEmailAddress(recipients[0]) ||
    "";
  const recipientEmailNormalized = recipientEmail
    ? normalizeEmail(recipientEmail)
    : "";

  const bounceDetail = isComplaint
    ? "Recipient marked message as spam"
    : payload.data?.bounce?.message || "Email delivery bounced";

  if (matchedMsg) {
    await db
      .update(messages)
      .set({
        status: "BOUNCED",
        bouncedAt: eventTime,
        errorMessage: bounceDetail,
      })
      .where(
        and(
          eq(messages.id, matchedMsg.id),
          eq(messages.workspaceId, workspaceId),
        ),
      );
  }

  // Match prospect within workspace
  let matchedProspect: typeof prospects.$inferSelect | null = null;
  if (matchedMsg?.prospectId) {
    const [byId] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.id, matchedMsg.prospectId),
          eq(prospects.workspaceId, workspaceId),
        ),
      );
    matchedProspect = byId ?? null;
  }
  if (!matchedProspect && recipientEmailNormalized) {
    const [byEmail] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, workspaceId),
          eq(prospects.contactEmailNormalized, recipientEmailNormalized),
        ),
      );
    matchedProspect = byEmail ?? null;
  }

  // Update prospect contactability (and contactQuality for bounces), NEVER changing stage
  if (matchedProspect) {
    await db
      .update(prospects)
      .set(
        isComplaint
          ? {
              contactability: "DO_NOT_CONTACT",
              updatedAt: nowIso,
            }
          : {
              contactability: "BOUNCED",
              contactQuality: "BOUNCED",
              updatedAt: nowIso,
            },
      )
      .where(
        and(
          eq(prospects.id, matchedProspect.id),
          eq(prospects.workspaceId, workspaceId),
        ),
      );

    await stopActiveEnrollmentsForProspect(
      db,
      env,
      workspaceId,
      matchedProspect.id,
      isComplaint ? "Spam complaint received" : "Email bounced",
    );

    await db.insert(prospectEvents).values({
      id: `pe_${randomHex(12)}`,
      workspaceId,
      prospectId: matchedProspect.id,
      actorUserId: null,
      kind: isComplaint ? "EMAIL_COMPLAINED" : "EMAIL_BOUNCED",
      reason: bounceDetail,
      payloadJson: JSON.stringify({
        providerMessageId: emailId,
        email: recipientEmailNormalized,
        bounceType: payload.data?.bounce?.type ?? null,
      }),
      createdAt: nowIso,
    });
  }

  // Add to workspace suppression list
  const suppressionEmail =
    recipientEmail || matchedProspect?.contactEmail || "";
  const suppressionEmailNormalized = suppressionEmail
    ? normalizeEmail(suppressionEmail)
    : "";
  if (suppressionEmailNormalized) {
    await db
      .insert(suppressions)
      .values({
        id: `sup_${randomHex(12)}`,
        workspaceId,
        email: suppressionEmail,
        emailNormalized: suppressionEmailNormalized,
        reason: isComplaint ? "COMPLAINT" : "BOUNCED",
        source: isComplaint
          ? "resend_complaint_webhook"
          : "resend_bounce_webhook",
        createdAt: nowIso,
      })
      .onConflictDoNothing();
  }

  // Surface bounce/complaint notice thread in Shared Inbox
  let targetThread: typeof threads.$inferSelect | null = null;
  if (matchedMsg?.threadId) {
    const [byId] = await db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.id, matchedMsg.threadId),
          eq(threads.workspaceId, workspaceId),
        ),
      );
    targetThread = byId ?? null;
  }
  if (!targetThread && matchedProspect) {
    const [byProspect] = await db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.workspaceId, workspaceId),
          eq(threads.prospectId, matchedProspect.id),
        ),
      )
      .orderBy(desc(threads.lastMessageAt), desc(threads.createdAt));
    targetThread = byProspect ?? null;
  }
  if (!targetThread && suppressionEmailNormalized) {
    const [byEmail] = await db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.workspaceId, workspaceId),
          eq(threads.contactEmailNormalized, suppressionEmailNormalized),
        ),
      )
      .orderBy(desc(threads.lastMessageAt), desc(threads.createdAt));
    targetThread = byEmail ?? null;
  }

  const noticePreview = buildPreview(
    isComplaint
      ? `Spam complaint: ${bounceDetail}`
      : `Delivery bounced: ${bounceDetail}`,
  );

  if (targetThread) {
    await db
      .update(threads)
      .set({
        status: "BOUNCED",
        unreadCount: targetThread.unreadCount + 1,
        lastMessageAt: eventTime,
        lastMessagePreview: noticePreview,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(threads.id, targetThread.id),
          eq(threads.workspaceId, workspaceId),
        ),
      );
  } else {
    await db.insert(threads).values({
      id: `thr_${randomHex(12)}`,
      workspaceId,
      prospectId: matchedProspect?.id ?? null,
      enrollmentId: matchedMsg?.enrollmentId ?? null,
      assignedUserId: matchedProspect?.ownerUserId ?? null,
      subject: isComplaint
        ? "Spam complaint notice"
        : "Delivery bounce notice",
      contactEmail: suppressionEmail || null,
      contactEmailNormalized: suppressionEmailNormalized || null,
      status: "BOUNCED",
      lastMessageAt: eventTime,
      lastMessagePreview: noticePreview,
      unreadCount: 1,
      createdAt: eventTime,
      updatedAt: nowIso,
    });
  }

  log("warn", isComplaint ? "webhook.resend.complained" : "webhook.resend.bounced", {
    workspaceId,
    emailId,
    prospectId: matchedProspect?.id ?? null,
    email: suppressionEmailNormalized,
  });

  return { ok: true, handled: payload.type };
}

export async function processResendWebhookEvent(
  env: Env,
  db: DrizzleD1,
  workspaceId: string,
  providerEventId: string,
  payload: ResendWebhookPayload,
): Promise<ProcessWebhookResult> {
  const nowIso = new Date().toISOString();
  const webhookEventRowId = `whe_${randomHex(12)}`;

  // Atomic idempotency claim via UNIQUE(workspace_id, provider_event_id)
  const inserted = await db
    .insert(webhookEvents)
    .values({
      id: webhookEventRowId,
      workspaceId,
      provider: "RESEND",
      providerEventId,
      eventType: payload.type,
      payloadJson: JSON.stringify(payload),
      status: "PROCESSED",
      processedAt: nowIso,
      createdAt: nowIso,
    })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });

  if (inserted.length === 0) {
    log("info", "webhook.resend.duplicate", {
      workspaceId,
      providerEventId,
      eventType: payload.type,
    });
    return { ok: true, duplicate: true, handled: payload.type };
  }

  try {
    switch (payload.type) {
      case "email.received":
        return await handleEmailReceived(env, db, workspaceId, payload);
      case "email.delivered":
      case "email.opened":
      case "email.clicked":
        return await handleDeliveryTelemetry(db, workspaceId, payload);
      case "email.bounced":
      case "email.complained":
        return await handleBounceOrComplaint(env, db, workspaceId, payload);
      default:
        return { ok: true, handled: payload.type };
    }
  } catch (err) {
    // Release the idempotency claim on transient failure so provider retries can succeed
    await db
      .delete(webhookEvents)
      .where(
        and(
          eq(webhookEvents.id, webhookEventRowId),
          eq(webhookEvents.workspaceId, workspaceId),
        ),
      );
    throw err;
  }
}

export const resendWebhookRoutes = new Hono<{ Bindings: Env }>();

resendWebhookRoutes.post("/resend/:workspaceId", async (c) => {
  const workspaceId = c.req.param("workspaceId");
  const rawBody = await c.req.text();

  const svixId = c.req.header("svix-id") ?? null;
  const svixTimestamp = c.req.header("svix-timestamp") ?? null;
  const svixSignature = c.req.header("svix-signature") ?? null;

  if (
    !svixId ||
    !svixTimestamp ||
    !svixSignature ||
    !c.env.APP_ENCRYPTION_KEY
  ) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const db = createDb(c.env.DB);
  const secret = await getWorkspaceCredential(
    db,
    workspaceId,
    "RESEND_WEBHOOK_SECRET",
    c.env.APP_ENCRYPTION_KEY,
  );

  if (!secret) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const valid = await verifySvixSignature(
    rawBody,
    { svixId, svixTimestamp, svixSignature },
    secret,
  );

  if (!valid) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let payload: ResendWebhookPayload;
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as { type?: unknown }).type !== "string"
    ) {
      return c.json({ error: "Invalid webhook payload" }, 400);
    }
    payload = parsed as ResendWebhookPayload;
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const result = await processResendWebhookEvent(
    c.env,
    db,
    workspaceId,
    svixId,
    payload,
  );

  return c.json(result, 200);
});

const simulateWebhookSchema = z.object({
  type: z.enum([
    "email.received",
    "email.delivered",
    "email.opened",
    "email.clicked",
    "email.bounced",
    "email.complained",
  ]),
  emailId: z.string().trim().min(1).optional(),
  prospectId: z.string().trim().min(1).optional(),
  threadId: z.string().trim().min(1).optional(),
  subject: z.string().trim().optional(),
  text: z.string().optional(),
  fromEmail: z.string().trim().optional(),
  svixId: z.string().trim().min(1).optional(),
});

export const devWebhookRoutes = new Hono<AppEnv>();

// Strictly disabled unless MOCK_PROVIDERS === "true"
devWebhookRoutes.use("*", async (c, next) => {
  if (c.env.MOCK_PROVIDERS !== "true") {
    return c.json({ error: "Not found" }, 404);
  }
  await next();
});

devWebhookRoutes.use("*", requireSession);

devWebhookRoutes.post("/simulate-webhook", async (c) => {
  const session = c.get("session");
  let rawJson: unknown;
  try {
    rawJson = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = simulateWebhookSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const input = parsed.data;
  const db = createDb(c.env.DB);
  const workspaceId = session.workspaceId;

  let targetThread: typeof threads.$inferSelect | null = null;
  if (input.threadId) {
    const [row] = await db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.id, input.threadId),
          eq(threads.workspaceId, workspaceId),
        ),
      );
    if (!row) {
      return c.json({ error: "Thread not found" }, 404);
    }
    targetThread = row;
  }

  let targetProspect: typeof prospects.$inferSelect | null = null;
  const lookupProspectId = input.prospectId ?? targetThread?.prospectId ?? null;
  if (lookupProspectId) {
    const [row] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.id, lookupProspectId),
          eq(prospects.workspaceId, workspaceId),
        ),
      );
    if (!row && input.prospectId) {
      return c.json({ error: "Prospect not found" }, 404);
    }
    targetProspect = row ?? null;
  }

  const [ws] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  const inboundDomain =
    ws?.inboundDomain?.trim() ||
    (ws?.domain?.trim()
      ? `reply.${ws.domain.trim().toLowerCase()}`
      : "reply.outliaz.local");

  const providerEventId = input.svixId ?? `svix_sim_${randomHex(8)}`;
  const nowIso = new Date().toISOString();

  if (input.type === "email.received") {
    const emailId = input.emailId ?? `re_sim_in_${randomHex(8)}`;
    const fromEmail =
      input.fromEmail ||
      targetProspect?.contactEmail ||
      targetThread?.contactEmail ||
      "prospect@example.test";
    const toAddress = targetThread
      ? `replies+${targetThread.id}@${inboundDomain}`
      : `replies@${inboundDomain}`;
    const subject =
      input.subject ||
      (targetThread?.subject
        ? targetThread.subject.toLowerCase().startsWith("re:")
          ? targetThread.subject
          : `Re: ${targetThread.subject}`
        : "Re: Quick question");

    let inReplyTo: string | null = null;
    if (targetThread) {
      const [latestMsg] = await db
        .select({ messageIdHeader: messages.messageIdHeader })
        .from(messages)
        .where(
          and(
            eq(messages.workspaceId, workspaceId),
            eq(messages.threadId, targetThread.id),
          ),
        )
        .orderBy(desc(messages.createdAt));
      inReplyTo = latestMsg?.messageIdHeader ?? null;
    }

    registerMockReceivedEmail(emailId, {
      from: fromEmail,
      to: [toAddress],
      subject,
      text: input.text ?? "Simulated reply",
      inReplyTo,
      receivedAt: nowIso,
    });

    const result = await processResendWebhookEvent(
      c.env,
      db,
      workspaceId,
      providerEventId,
      {
        type: "email.received",
        created_at: nowIso,
        data: {
          email_id: emailId,
          from: fromEmail,
          to: [toAddress],
          subject,
        },
      },
    );
    return c.json(result, 200);
  }

  // Delivery/bounce/complaint events: resolve outbound email_id
  let emailId = input.emailId;
  if (!emailId && targetThread) {
    const [latestOut] = await db
      .select({ providerMessageId: messages.providerMessageId })
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(messages.threadId, targetThread.id),
          eq(messages.direction, "OUTBOUND"),
        ),
      )
      .orderBy(desc(messages.createdAt));
    emailId = latestOut?.providerMessageId ?? undefined;
  }

  const recipientEmail =
    input.fromEmail ||
    targetProspect?.contactEmail ||
    targetThread?.contactEmail ||
    undefined;

  const result = await processResendWebhookEvent(
    c.env,
    db,
    workspaceId,
    providerEventId,
    {
      type: input.type,
      created_at: nowIso,
      data: {
        email_id: emailId,
        to: recipientEmail ? [recipientEmail] : undefined,
        bounce:
          input.type === "email.bounced"
            ? { message: input.text || "Simulated permanent bounce", type: "Permanent" }
            : undefined,
      },
    },
  );

  return c.json(result, 200);
});
