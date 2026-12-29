import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../../db/client";
import {
  messages,
  prospectEvents,
  prospects,
  suppressions,
  threads,
  users,
  workspaceDomains,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import { computeWorkspaceDailySendCap } from "../../shared/gates";
import { normalizeEmail } from "../auth/service";
import { randomHex } from "../crypto/vault";
import {
  canSendFromMailbox,
  canViewMailbox,
  extractEmailDomain,
  getMailboxSentCountToday,
  getStartOfLocalDayIso,
  loadWorkspaceMailboxContext,
  type MailboxRow,
  resolveEffectiveDomainVerifiedAt,
  resolveReplyToAddress,
  SENT_MAILBOX_STATUSES,
  toMailboxSummary,
} from "../email/mailboxes";
import { sendResendEmail, textToHtml } from "../email/resend";
import { log } from "../env";
import { type AppEnv, requireSession } from "../middleware/session";

const ONE_HOUR_MS = 60 * 60 * 1000;
const MESSAGE_PREVIEW_MAX_LEN = 180;

const replyBodySchema = z.object({
  body: z.string().trim().min(1, "Reply body is required").max(20000),
  mailboxId: z.string().trim().min(1).optional(),
  includeSignature: z.boolean().optional(),
});

const composeEmailSchema = z.object({
  mailboxId: z.string().trim().min(1, "From address is required"),
  toEmail: z.string().trim().email("Valid recipient email is required").max(254),
  contactName: z.string().trim().max(160).optional(),
  subject: z.string().trim().min(1, "Subject is required").max(300),
  body: z.string().trim().min(1, "Message body is required").max(20000),
  includeSignature: z.boolean().optional(),
});

const assignThreadSchema = z.object({
  assignedUserId: z.string().trim().min(1).nullable(),
});

const patchThreadSchema = z
  .object({
    unread: z.boolean().optional(),
    status: z.enum(["OPEN", "WAITING", "CLOSED"]).optional(),
  })
  .refine((val) => val.unread !== undefined || val.status !== undefined, {
    message: "At least one of unread or status must be provided",
  });

function buildPreview(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= MESSAGE_PREVIEW_MAX_LEN) {
    return normalized;
  }
  return `${normalized.slice(0, MESSAGE_PREVIEW_MAX_LEN - 1)}…`;
}

function extractDomain(email: string): string {
  const atIdx = email.lastIndexOf("@");
  if (atIdx === -1) return "outliaz.local";
  return email.slice(atIdx + 1).trim().toLowerCase() || "outliaz.local";
}

function appendSignature(
  body: string,
  signature: string | null | undefined,
  includeSignature: boolean | undefined,
): string {
  if (includeSignature === false) return body;
  const sig = signature?.trim();
  if (!sig) return body;
  return `${body}\n\n${sig}`;
}

export const inboxRoutes = new Hono<AppEnv>();

inboxRoutes.use("*", requireSession);

// GET /api/inbox?scope=all|mine|shared&mailboxId=...&filter=all|unread|mine|bounces
inboxRoutes.get("/", async (c) => {
  const session = c.get("session");
  const filter = (c.req.query("filter") ?? "all").toLowerCase();
  const scope = (c.req.query("scope") ?? "all").toLowerCase();
  const mailboxIdParam = c.req.query("mailboxId")?.trim() || null;
  const db = createDb(c.env.DB);
  const workspaceId = session.workspaceId;
  const actor = { userId: session.userId, role: session.role };

  const [allThreads, mbCtx] = await Promise.all([
    db
      .select()
      .from(threads)
      .where(eq(threads.workspaceId, workspaceId))
      .orderBy(desc(threads.lastMessageAt), desc(threads.createdAt)),
    loadWorkspaceMailboxContext(db, workspaceId),
  ]);

  // Enforce mailbox privacy & shared membership visibility server-side
  const visibleThreads = allThreads.filter((t) => {
    if (!t.mailboxId) return true;
    const mb = mbCtx.mailboxById.get(t.mailboxId);
    if (!mb) return true;
    return canViewMailbox(
      mb,
      actor,
      mbCtx.sharedMemberIdsByMailbox.get(mb.id) ?? new Set(),
    );
  });

  const unreadThreadCount = visibleThreads.filter(
    (t) => t.unreadCount > 0,
  ).length;

  const scopedThreads = visibleThreads.filter((t) => {
    if (mailboxIdParam) {
      return t.mailboxId === mailboxIdParam;
    }
    if (scope === "mine") {
      if (!t.mailboxId) return false;
      const mb = mbCtx.mailboxById.get(t.mailboxId);
      return Boolean(
        mb && mb.ownership === "PERSONAL" && mb.ownerUserId === session.userId,
      );
    }
    if (scope === "shared") {
      if (!t.mailboxId) return false;
      const mb = mbCtx.mailboxById.get(t.mailboxId);
      return Boolean(mb && mb.ownership === "SHARED");
    }
    return true;
  });

  const filteredThreads = scopedThreads.filter((t) => {
    if (filter === "unread") return t.unreadCount > 0;
    if (filter === "mine") return t.assignedUserId === session.userId;
    if (filter === "bounces") return t.status === "BOUNCED";
    return true;
  });

  const prospectIds = Array.from(
    new Set(
      filteredThreads
        .map((t) => t.prospectId)
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const assignedUserIds = Array.from(
    new Set(
      filteredThreads
        .map((t) => t.assignedUserId)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const prospectMap = new Map<
    string,
    {
      id: string;
      businessName: string;
      contactName: string | null;
      contactEmail: string | null;
      stage: string;
      contactability: string;
      contactQuality: string;
      fit: string;
      priority: string;
    }
  >();

  if (prospectIds.length > 0) {
    const prospectRows = await db
      .select({
        id: prospects.id,
        businessName: prospects.businessName,
        contactName: prospects.contactName,
        contactEmail: prospects.contactEmail,
        stage: prospects.stage,
        contactability: prospects.contactability,
        contactQuality: prospects.contactQuality,
        fit: prospects.fit,
        priority: prospects.priority,
      })
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, workspaceId),
          inArray(prospects.id, prospectIds),
        ),
      );

    for (const p of prospectRows) {
      prospectMap.set(p.id, p);
    }
  }

  const userNameMap = new Map<string, string>();
  if (assignedUserIds.length > 0) {
    const userRows = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, assignedUserIds));
    for (const u of userRows) {
      userNameMap.set(u.id, u.name);
    }
  }

  return c.json(
    {
      threads: filteredThreads.map((t) => {
        const mb = t.mailboxId ? mbCtx.mailboxById.get(t.mailboxId) : undefined;
        return {
          ...t,
          unread: t.unreadCount > 0,
          assignedUserName: t.assignedUserId
            ? (userNameMap.get(t.assignedUserId) ?? null)
            : null,
          prospect: t.prospectId ? (prospectMap.get(t.prospectId) ?? null) : null,
          mailbox: mb ? toMailboxSummary(mb, mbCtx) : null,
        };
      }),
      unreadThreadCount,
    },
    200,
  );
});

// POST /api/inbox/compose — Start a new 1:1 email thread from an allowed active mailbox
inboxRoutes.post("/compose", async (c) => {
  const session = c.get("session");
  const workspaceId = session.workspaceId;
  const actor = { userId: session.userId, role: session.role };

  let rawJson: unknown;
  try {
    rawJson = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = composeEmailSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  if (!workspace || !workspace.sendingEnabled) {
    return c.json({ error: "Workspace sending is disabled" }, 409);
  }

  const mbCtx = await loadWorkspaceMailboxContext(db, workspaceId);
  const senderMailbox = mbCtx.mailboxById.get(parsed.data.mailboxId);
  if (!senderMailbox) {
    return c.json({ error: "Selected mailbox not found" }, 404);
  }

  const sendSet =
    mbCtx.sharedSendMemberIdsByMailbox.get(senderMailbox.id) ?? new Set();
  if (!canSendFromMailbox(senderMailbox, actor, sendSet)) {
    return c.json(
      { error: "You do not have permission to send from this email address" },
      403,
    );
  }

  if (senderMailbox.status !== "ACTIVE") {
    return c.json({ error: "Selected email address is paused" }, 409);
  }

  const recipientEmail = parsed.data.toEmail.trim();
  const recipientEmailNormalized = normalizeEmail(recipientEmail);

  const [suppressed] = await db
    .select({ id: suppressions.id, reason: suppressions.reason })
    .from(suppressions)
    .where(
      and(
        eq(suppressions.workspaceId, workspaceId),
        eq(suppressions.emailNormalized, recipientEmailNormalized),
      ),
    );
  if (suppressed) {
    return c.json(
      { error: `Recipient is suppressed (${suppressed.reason})` },
      409,
    );
  }

  const [matchedProspect] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.workspaceId, workspaceId),
        eq(prospects.contactEmailNormalized, recipientEmailNormalized),
      ),
    );
  if (matchedProspect && matchedProspect.contactability !== "OK") {
    return c.json(
      {
        error: `Cannot send: prospect contactability is ${matchedProspect.contactability}`,
      },
      409,
    );
  }

  // Enforce workspace caps AND per-mailbox daily cap
  const now = new Date();
  const nowIso = now.toISOString();
  const startOfDayIso = getStartOfLocalDayIso(now, workspace.timezone);
  const effectiveVerifiedAt = await resolveEffectiveDomainVerifiedAt(
    db,
    workspaceId,
    workspace.domainVerifiedAt,
    senderMailbox.email,
  );
  if (!effectiveVerifiedAt) {
    return c.json(
      {
        error:
          "Sending domain is not verified yet. Open Manage addresses and click Sync from Resend.",
      },
      409,
    );
  }
  const effectiveDailyCap = computeWorkspaceDailySendCap(
    workspace.dailySendCap,
    effectiveVerifiedAt,
    now,
  );

  const [dailyCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.direction, "OUTBOUND"),
        inArray(messages.status, [...SENT_MAILBOX_STATUSES]),
        gte(messages.sentAt, startOfDayIso),
      ),
    );
  if (effectiveDailyCap <= 0 || Number(dailyCountRow?.count ?? 0) >= effectiveDailyCap) {
    return c.json({ error: "Workspace daily send cap reached" }, 409);
  }

  const oneHourAgoIso = new Date(now.getTime() - ONE_HOUR_MS).toISOString();
  const [hourlyCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.direction, "OUTBOUND"),
        inArray(messages.status, [...SENT_MAILBOX_STATUSES]),
        gte(messages.sentAt, oneHourAgoIso),
      ),
    );
  if (Number(hourlyCountRow?.count ?? 0) >= workspace.hourlySendCap) {
    return c.json({ error: "Workspace hourly send cap reached" }, 409);
  }

  const mailboxSentToday = await getMailboxSentCountToday(
    db,
    workspaceId,
    senderMailbox.id,
    startOfDayIso,
  );
  if (mailboxSentToday >= senderMailbox.dailySendCap) {
    return c.json(
      { error: `Daily send cap reached for ${senderMailbox.email}` },
      409,
    );
  }

  const threadId = `thr_${randomHex(12)}`;
  const senderDomain = extractEmailDomain(senderMailbox.email);
  const [senderDomainRow] = senderDomain
    ? await db
        .select({ receivingEnabled: workspaceDomains.receivingEnabled })
        .from(workspaceDomains)
        .where(
          and(
            eq(workspaceDomains.workspaceId, workspaceId),
            eq(workspaceDomains.domain, senderDomain),
          ),
        )
    : [];
  const replyTo = resolveReplyToAddress({
    fromEmail: senderMailbox.email,
    threadId,
    mailboxDomainReceivingEnabled: Boolean(senderDomainRow?.receivingEnabled),
    workspaceDomain: workspace.domain,
    workspaceInboundDomain: workspace.inboundDomain,
  });

  const bodyText = appendSignature(
    parsed.data.body,
    senderMailbox.signatureText,
    parsed.data.includeSignature,
  );
  const bodyHtml = textToHtml(bodyText);

  const sendResult = await sendResendEmail(c.env, db, workspaceId, {
    fromName: senderMailbox.displayName,
    fromEmail: senderMailbox.email,
    replyTo,
    to: recipientEmail,
    subject: parsed.data.subject,
    text: bodyText,
    html: bodyHtml,
  });

  const preview = buildPreview(bodyText);
  const newThread = {
    id: threadId,
    workspaceId,
    prospectId: matchedProspect?.id ?? null,
    enrollmentId: null,
    assignedUserId: session.userId,
    mailboxId: senderMailbox.id,
    subject: parsed.data.subject,
    contactEmail: recipientEmail,
    contactEmailNormalized: recipientEmailNormalized,
    status: "WAITING" as const,
    lastMessageAt: nowIso,
    lastMessagePreview: preview,
    unreadCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await db.insert(threads).values(newThread);

  const messageId = `msg_${randomHex(12)}`;
  const newMessage = {
    id: messageId,
    workspaceId,
    threadId,
    prospectId: matchedProspect?.id ?? null,
    enrollmentId: null,
    sequenceStepId: null,
    sentByUserId: session.userId,
    mailboxId: senderMailbox.id,
    direction: "OUTBOUND" as const,
    channel: "EMAIL",
    fromEmail: senderMailbox.email,
    toEmail: recipientEmail,
    subject: parsed.data.subject,
    bodyText,
    bodyHtml,
    providerMessageId: sendResult.providerMessageId,
    messageIdHeader: sendResult.messageIdHeader,
    inReplyTo: null,
    referencesHeader: null,
    status: "SENT" as const,
    errorMessage: null,
    sentAt: nowIso,
    receivedAt: null,
    openedAt: null,
    clickedAt: null,
    bouncedAt: null,
    createdAt: nowIso,
  };
  await db.insert(messages).values(newMessage);

  if (matchedProspect) {
    await db.insert(prospectEvents).values({
      id: `pe_${randomHex(12)}`,
      workspaceId,
      prospectId: matchedProspect.id,
      actorUserId: session.userId,
      kind: "INBOX_REPLY_SENT",
      reason: "Sent direct email from inbox",
      payloadJson: JSON.stringify({
        threadId,
        messageId,
        mailboxId: senderMailbox.id,
        providerMessageId: sendResult.providerMessageId,
      }),
      createdAt: nowIso,
    });
  }

  return c.json(
    {
      thread: {
        ...newThread,
        unread: false,
        assignedUserName: session.name,
        mailbox: toMailboxSummary(senderMailbox, mbCtx),
        prospect: matchedProspect
          ? {
              id: matchedProspect.id,
              businessName: matchedProspect.businessName,
              contactName: matchedProspect.contactName,
              contactEmail: matchedProspect.contactEmail,
              stage: matchedProspect.stage,
              contactability: matchedProspect.contactability,
              contactQuality: matchedProspect.contactQuality,
              fit: matchedProspect.fit,
              priority: matchedProspect.priority,
            }
          : null,
      },
      message: newMessage,
    },
    201,
  );
});

// GET /api/inbox/:threadId?markRead=true
inboxRoutes.get("/:threadId", async (c) => {
  const session = c.get("session");
  const threadId = c.req.param("threadId");
  const markRead = c.req.query("markRead") === "true";
  const db = createDb(c.env.DB);
  const workspaceId = session.workspaceId;
  const actor = { userId: session.userId, role: session.role };

  const [[thread], mbCtx] = await Promise.all([
    db
      .select()
      .from(threads)
      .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId))),
    loadWorkspaceMailboxContext(db, workspaceId),
  ]);

  if (!thread) {
    return c.json({ error: "Thread not found" }, 404);
  }

  const threadMailbox = thread.mailboxId
    ? mbCtx.mailboxById.get(thread.mailboxId)
    : undefined;
  if (
    threadMailbox &&
    !canViewMailbox(
      threadMailbox,
      actor,
      mbCtx.sharedMemberIdsByMailbox.get(threadMailbox.id) ?? new Set(),
    )
  ) {
    return c.json({ error: "Thread not found" }, 404);
  }

  let currentThread = thread;
  if (markRead && thread.unreadCount > 0) {
    const nowIso = new Date().toISOString();
    await db
      .update(threads)
      .set({ unreadCount: 0, updatedAt: nowIso })
      .where(
        and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)),
      );
    currentThread = { ...thread, unreadCount: 0, updatedAt: nowIso };
  }

  const threadMessages = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.threadId, threadId),
      ),
    )
    .orderBy(asc(messages.createdAt));

  let prospectSummary: {
    id: string;
    businessName: string;
    contactName: string | null;
    contactEmail: string | null;
    stage: string;
    contactability: string;
    contactQuality: string;
    fit: string;
    priority: string;
  } | null = null;

  if (currentThread.prospectId) {
    const [p] = await db
      .select({
        id: prospects.id,
        businessName: prospects.businessName,
        contactName: prospects.contactName,
        contactEmail: prospects.contactEmail,
        stage: prospects.stage,
        contactability: prospects.contactability,
        contactQuality: prospects.contactQuality,
        fit: prospects.fit,
        priority: prospects.priority,
      })
      .from(prospects)
      .where(
        and(
          eq(prospects.id, currentThread.prospectId),
          eq(prospects.workspaceId, workspaceId),
        ),
      );
    prospectSummary = p ?? null;
  }

  let assignedUserName: string | null = null;
  if (currentThread.assignedUserId) {
    const [u] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, currentThread.assignedUserId));
    assignedUserName = u?.name ?? null;
  }

  return c.json(
    {
      thread: {
        ...currentThread,
        unread: currentThread.unreadCount > 0,
        assignedUserName,
        mailbox: threadMailbox ? toMailboxSummary(threadMailbox, mbCtx) : null,
      },
      messages: threadMessages,
      prospect: prospectSummary,
    },
    200,
  );
});

// POST /api/inbox/:threadId/reply
inboxRoutes.post("/:threadId/reply", async (c) => {
  const session = c.get("session");
  const threadId = c.req.param("threadId");
  const workspaceId = session.workspaceId;
  const actor = { userId: session.userId, role: session.role };

  let rawJson: unknown;
  try {
    rawJson = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = replyBodySchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);

  const [[thread], mbCtx] = await Promise.all([
    db
      .select()
      .from(threads)
      .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId))),
    loadWorkspaceMailboxContext(db, workspaceId),
  ]);

  if (!thread) {
    return c.json({ error: "Thread not found" }, 404);
  }

  const threadMailbox = thread.mailboxId
    ? mbCtx.mailboxById.get(thread.mailboxId)
    : undefined;
  if (
    threadMailbox &&
    !canViewMailbox(
      threadMailbox,
      actor,
      mbCtx.sharedMemberIdsByMailbox.get(threadMailbox.id) ?? new Set(),
    )
  ) {
    return c.json({ error: "Thread not found" }, 404);
  }

  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  if (!workspace || !workspace.sendingEnabled) {
    return c.json({ error: "Workspace sending is disabled" }, 409);
  }

  let prospect: typeof prospects.$inferSelect | null = null;
  if (thread.prospectId) {
    const [p] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.id, thread.prospectId),
          eq(prospects.workspaceId, workspaceId),
        ),
      );
    prospect = p ?? null;
  }

  if (prospect && prospect.contactability !== "OK") {
    return c.json(
      {
        error: `Cannot reply: prospect contactability is ${prospect.contactability}`,
      },
      409,
    );
  }

  const recipientEmail =
    prospect?.contactEmail?.trim() || thread.contactEmail?.trim() || "";
  if (!recipientEmail) {
    return c.json({ error: "Thread has no recipient email address" }, 409);
  }

  const recipientEmailNormalized = normalizeEmail(recipientEmail);
  const [suppressed] = await db
    .select({ id: suppressions.id, reason: suppressions.reason })
    .from(suppressions)
    .where(
      and(
        eq(suppressions.workspaceId, workspaceId),
        eq(suppressions.emailNormalized, recipientEmailNormalized),
      ),
    );

  if (suppressed) {
    return c.json(
      { error: `Recipient is suppressed (${suppressed.reason})` },
      409,
    );
  }

  // Enforce workspace daily ramp cap and hourly cap
  const now = new Date();
  const nowIso = now.toISOString();
  const effectiveVerifiedAt = await resolveEffectiveDomainVerifiedAt(
    db,
    workspaceId,
    workspace.domainVerifiedAt,
  );
  if (!effectiveVerifiedAt) {
    return c.json(
      {
        error:
          "Sending domain is not verified yet. Open Manage addresses and click Sync from Resend.",
      },
      409,
    );
  }
  const effectiveDailyCap = computeWorkspaceDailySendCap(
    workspace.dailySendCap,
    effectiveVerifiedAt,
    now,
  );
  const startOfDayIso = getStartOfLocalDayIso(now, workspace.timezone);

  const [dailyCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.direction, "OUTBOUND"),
        inArray(messages.status, [...SENT_MAILBOX_STATUSES]),
        gte(messages.sentAt, startOfDayIso),
      ),
    );
  const sentToday = Number(dailyCountRow?.count ?? 0);
  if (effectiveDailyCap <= 0 || sentToday >= effectiveDailyCap) {
    return c.json({ error: "Workspace daily send cap reached" }, 409);
  }

  const oneHourAgoIso = new Date(now.getTime() - ONE_HOUR_MS).toISOString();
  const [hourlyCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.direction, "OUTBOUND"),
        inArray(messages.status, [...SENT_MAILBOX_STATUSES]),
        gte(messages.sentAt, oneHourAgoIso),
      ),
    );
  const sentLastHour = Number(hourlyCountRow?.count ?? 0);
  if (sentLastHour >= workspace.hourlySendCap) {
    return c.json({ error: "Workspace hourly send cap reached" }, 409);
  }

  // Resolve sender mailbox (explicit mailboxId -> thread mailbox if sendable -> user's default active mailbox -> legacy workspace_members fallback)
  let resolvedMailbox: MailboxRow | null = null;

  if (parsed.data.mailboxId) {
    const requested = mbCtx.mailboxById.get(parsed.data.mailboxId);
    if (!requested) {
      return c.json({ error: "Selected mailbox not found" }, 404);
    }
    const sendSet =
      mbCtx.sharedSendMemberIdsByMailbox.get(requested.id) ?? new Set();
    if (!canSendFromMailbox(requested, actor, sendSet)) {
      return c.json(
        { error: "You do not have permission to send from this email address" },
        403,
      );
    }
    if (requested.status !== "ACTIVE") {
      return c.json({ error: "Selected email address is paused" }, 409);
    }
    const mbSentToday = await getMailboxSentCountToday(
      db,
      workspaceId,
      requested.id,
      startOfDayIso,
    );
    if (mbSentToday >= requested.dailySendCap) {
      return c.json(
        { error: `Daily send cap reached for ${requested.email}` },
        409,
      );
    }
    resolvedMailbox = requested;
  } else {
    const sendableOwnedOrShared = mbCtx.mailboxes.filter((mb) => {
      const sendSet =
        mbCtx.sharedSendMemberIdsByMailbox.get(mb.id) ?? new Set();
      return mb.status === "ACTIVE" && canSendFromMailbox(mb, actor, sendSet);
    });

    const candidates: MailboxRow[] = [];
    if (
      threadMailbox &&
      sendableOwnedOrShared.some((m) => m.id === threadMailbox.id)
    ) {
      candidates.push(threadMailbox);
    }
    const personalDefault = sendableOwnedOrShared.find(
      (m) =>
        m.ownership === "PERSONAL" &&
        m.ownerUserId === session.userId &&
        m.isDefault &&
        m.id !== threadMailbox?.id,
    );
    if (personalDefault) candidates.push(personalDefault);
    for (const m of sendableOwnedOrShared) {
      if (!candidates.some((cItem) => cItem.id === m.id)) {
        candidates.push(m);
      }
    }

    for (const candidate of candidates) {
      const mbSent = await getMailboxSentCountToday(
        db,
        workspaceId,
        candidate.id,
        startOfDayIso,
      );
      if (mbSent < candidate.dailySendCap) {
        resolvedMailbox = candidate;
        break;
      }
    }

    if (!resolvedMailbox && candidates.length > 0) {
      return c.json(
        { error: `Daily send cap reached for ${candidates[0].email}` },
        409,
      );
    }
  }

  let fromEmail = "";
  let fromName = "";
  if (resolvedMailbox) {
    fromEmail = resolvedMailbox.email;
    fromName = resolvedMailbox.displayName;
  } else {
    const [seatMember] = await db
      .select({
        senderName: workspaceMembers.senderName,
        senderEmail: workspaceMembers.senderEmail,
      })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, session.userId),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      );

    fromEmail =
      seatMember?.senderEmail?.trim() || session.senderEmail?.trim() || "";
    if (!fromEmail) {
      return c.json(
        { error: "Replying seat has no verified sender email configured" },
        409,
      );
    }
    fromName =
      seatMember?.senderName?.trim() ||
      session.senderName?.trim() ||
      session.name ||
      workspace.name;
  }

  // Build In-Reply-To & References from thread history
  const priorMessages = await db
    .select({
      messageIdHeader: messages.messageIdHeader,
      providerMessageId: messages.providerMessageId,
      fromEmail: messages.fromEmail,
    })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.threadId, threadId),
      ),
    )
    .orderBy(asc(messages.createdAt));

  const messageIdChain: string[] = [];
  for (const m of priorMessages) {
    const idHeader =
      m.messageIdHeader?.trim() ||
      (m.providerMessageId
        ? `<${m.providerMessageId}@${extractDomain(m.fromEmail)}>`
        : null);
    if (idHeader && !messageIdChain.includes(idHeader)) {
      messageIdChain.push(idHeader);
    }
  }

  const inReplyTo =
    messageIdChain.length > 0
      ? messageIdChain[messageIdChain.length - 1]
      : null;
  const references =
    messageIdChain.length > 0 ? messageIdChain.join(" ") : null;

  const senderDomain = extractEmailDomain(fromEmail);
  const [senderDomainRow] = senderDomain
    ? await db
        .select({ receivingEnabled: workspaceDomains.receivingEnabled })
        .from(workspaceDomains)
        .where(
          and(
            eq(workspaceDomains.workspaceId, workspaceId),
            eq(workspaceDomains.domain, senderDomain),
          ),
        )
    : [];
  const replyTo = resolveReplyToAddress({
    fromEmail,
    threadId,
    mailboxDomainReceivingEnabled: Boolean(senderDomainRow?.receivingEnabled),
    workspaceDomain: workspace.domain,
    workspaceInboundDomain: workspace.inboundDomain,
  });

  const rawSubject = thread.subject?.trim() || "Following up";
  const replySubject = /^re:/i.test(rawSubject)
    ? rawSubject
    : `Re: ${rawSubject}`;

  const bodyText = appendSignature(
    parsed.data.body,
    resolvedMailbox?.signatureText,
    parsed.data.includeSignature,
  );
  const bodyHtml = textToHtml(bodyText);

  const sendResult = await sendResendEmail(c.env, db, workspaceId, {
    fromName,
    fromEmail,
    replyTo,
    to: recipientEmail,
    subject: replySubject,
    text: bodyText,
    html: bodyHtml,
    inReplyTo,
    references,
  });

  const messageId = `msg_${randomHex(12)}`;
  const newMessage = {
    id: messageId,
    workspaceId,
    threadId,
    prospectId: thread.prospectId,
    enrollmentId: thread.enrollmentId,
    sequenceStepId: null,
    sentByUserId: session.userId,
    mailboxId: resolvedMailbox?.id ?? thread.mailboxId ?? null,
    direction: "OUTBOUND" as const,
    channel: "EMAIL",
    fromEmail,
    toEmail: recipientEmail,
    subject: replySubject,
    bodyText,
    bodyHtml,
    providerMessageId: sendResult.providerMessageId,
    messageIdHeader: sendResult.messageIdHeader,
    inReplyTo,
    referencesHeader: references,
    status: "SENT" as const,
    errorMessage: null,
    sentAt: nowIso,
    receivedAt: null,
    openedAt: null,
    clickedAt: null,
    bouncedAt: null,
    createdAt: nowIso,
  };

  await db.insert(messages).values(newMessage);

  const nextThreadMailboxId = thread.mailboxId ?? resolvedMailbox?.id ?? null;
  const preview = buildPreview(bodyText);
  await db
    .update(threads)
    .set({
      unreadCount: 0,
      status: "WAITING",
      mailboxId: nextThreadMailboxId,
      lastMessageAt: nowIso,
      lastMessagePreview: preview,
      updatedAt: nowIso,
    })
    .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)));

  if (prospect) {
    await db.insert(prospectEvents).values({
      id: `pe_${randomHex(12)}`,
      workspaceId,
      prospectId: prospect.id,
      actorUserId: session.userId,
      kind: "INBOX_REPLY_SENT",
      reason: "Sent reply from shared inbox",
      payloadJson: JSON.stringify({
        threadId,
        messageId,
        mailboxId: resolvedMailbox?.id ?? null,
        providerMessageId: sendResult.providerMessageId,
      }),
      createdAt: nowIso,
    });
  }

  log("info", "inbox.reply.sent", {
    workspaceId,
    threadId,
    messageId,
    mailboxId: resolvedMailbox?.id ?? null,
    sentByUserId: session.userId,
  });

  const finalMb = nextThreadMailboxId
    ? mbCtx.mailboxById.get(nextThreadMailboxId)
    : undefined;

  return c.json(
    {
      message: newMessage,
      thread: {
        ...thread,
        mailboxId: nextThreadMailboxId,
        mailbox: finalMb ? toMailboxSummary(finalMb, mbCtx) : null,
        unreadCount: 0,
        unread: false,
        status: "WAITING",
        lastMessageAt: nowIso,
        lastMessagePreview: preview,
        updatedAt: nowIso,
      },
    },
    201,
  );
});

// PATCH /api/inbox/:threadId/assign
inboxRoutes.patch("/:threadId/assign", async (c) => {
  const session = c.get("session");
  const threadId = c.req.param("threadId");
  const workspaceId = session.workspaceId;
  const actor = { userId: session.userId, role: session.role };

  let rawJson: unknown;
  try {
    rawJson = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = assignThreadSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const [[thread], mbCtx] = await Promise.all([
    db
      .select()
      .from(threads)
      .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId))),
    loadWorkspaceMailboxContext(db, workspaceId),
  ]);

  if (!thread) {
    return c.json({ error: "Thread not found" }, 404);
  }

  const threadMailbox = thread.mailboxId
    ? mbCtx.mailboxById.get(thread.mailboxId)
    : undefined;
  if (
    threadMailbox &&
    !canViewMailbox(
      threadMailbox,
      actor,
      mbCtx.sharedMemberIdsByMailbox.get(threadMailbox.id) ?? new Set(),
    )
  ) {
    return c.json({ error: "Thread not found" }, 404);
  }

  let assignedUserName: string | null = null;
  if (parsed.data.assignedUserId !== null) {
    const [member] = await db
      .select({
        userId: workspaceMembers.userId,
        userName: users.name,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, parsed.data.assignedUserId),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      );

    if (!member) {
      return c.json(
        { error: "Assigned user must be an active member of this workspace" },
        400,
      );
    }
    assignedUserName = member.userName;
  }

  const nowIso = new Date().toISOString();
  await db
    .update(threads)
    .set({
      assignedUserId: parsed.data.assignedUserId,
      updatedAt: nowIso,
    })
    .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)));

  return c.json(
    {
      thread: {
        ...thread,
        assignedUserId: parsed.data.assignedUserId,
        assignedUserName,
        mailbox: threadMailbox ? toMailboxSummary(threadMailbox, mbCtx) : null,
        unread: thread.unreadCount > 0,
        updatedAt: nowIso,
      },
    },
    200,
  );
});

// PATCH /api/inbox/:threadId
inboxRoutes.patch("/:threadId", async (c) => {
  const session = c.get("session");
  const threadId = c.req.param("threadId");
  const workspaceId = session.workspaceId;
  const actor = { userId: session.userId, role: session.role };

  let rawJson: unknown;
  try {
    rawJson = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = patchThreadSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const [[thread], mbCtx] = await Promise.all([
    db
      .select()
      .from(threads)
      .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId))),
    loadWorkspaceMailboxContext(db, workspaceId),
  ]);

  if (!thread) {
    return c.json({ error: "Thread not found" }, 404);
  }

  const threadMailbox = thread.mailboxId
    ? mbCtx.mailboxById.get(thread.mailboxId)
    : undefined;
  if (
    threadMailbox &&
    !canViewMailbox(
      threadMailbox,
      actor,
      mbCtx.sharedMemberIdsByMailbox.get(threadMailbox.id) ?? new Set(),
    )
  ) {
    return c.json({ error: "Thread not found" }, 404);
  }

  const nowIso = new Date().toISOString();
  const nextUnreadCount =
    parsed.data.unread === undefined
      ? thread.unreadCount
      : parsed.data.unread
        ? Math.max(1, thread.unreadCount)
        : 0;
  const nextStatus = parsed.data.status ?? thread.status;

  await db
    .update(threads)
    .set({
      unreadCount: nextUnreadCount,
      status: nextStatus,
      updatedAt: nowIso,
    })
    .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)));

  let assignedUserName: string | null = null;
  if (thread.assignedUserId) {
    const [u] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, thread.assignedUserId));
    assignedUserName = u?.name ?? null;
  }

  return c.json(
    {
      thread: {
        ...thread,
        unreadCount: nextUnreadCount,
        unread: nextUnreadCount > 0,
        status: nextStatus,
        assignedUserName,
        mailbox: threadMailbox ? toMailboxSummary(threadMailbox, mbCtx) : null,
        updatedAt: nowIso,
      },
    },
    200,
  );
});
