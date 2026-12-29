import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { DrizzleD1 } from "../../db/client";
import {
  mailboxMembers,
  mailboxes,
  messages,
  users,
  workspaceDomains,
  workspaceMembers,
} from "../../db/schema";
import { normalizeEmail } from "../auth/service";
import { randomHex } from "../crypto/vault";

export const SENT_MAILBOX_STATUSES = [
  "SENT",
  "DELIVERED",
  "OPENED",
  "CLICKED",
  "BOUNCED",
] as const;

export type MailboxRow = typeof mailboxes.$inferSelect;
export type WorkspaceDomainRow = typeof workspaceDomains.$inferSelect;

export interface MailboxActor {
  userId: string;
  role: "OWNER" | "ADMIN" | "MEMBER";
}

export interface MailboxSummary {
  id: string;
  email: string;
  displayName: string;
  ownership: "PERSONAL" | "SHARED";
  ownerUserId: string | null;
  ownerName: string | null;
  visibility: "TEAM" | "PRIVATE";
  sharedAccessMode: "ALL_MEMBERS" | "SELECTED";
  sharedMemberIds: string[];
  isDefault: boolean;
  status: "ACTIVE" | "PAUSED";
  dailySendCap: number;
  signatureText: string | null;
}

export function extractEmailDomain(email: string): string {
  const atIdx = email.lastIndexOf("@");
  if (atIdx === -1) return "";
  return email.slice(atIdx + 1).trim().toLowerCase();
}

export function normalizeTimezone(tz: string | null | undefined): string {
  const candidate = tz?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}

export function getStartOfLocalDayIso(now: Date, timeZone: string): string {
  const tz = normalizeTimezone(timeZone);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const getParts = (d: Date) => {
    const parts = formatter.formatToParts(d);
    const get = (type: string) =>
      Number.parseInt(parts.find((p) => p.type === type)?.value ?? "0", 10);
    const rawHour = get("hour");
    return {
      year: get("year"),
      month: get("month"),
      day: get("day"),
      hour: rawHour === 24 ? 0 : rawHour,
      minute: get("minute"),
      second: get("second"),
    };
  };
  const local = getParts(now);
  const wallUtc = Date.UTC(local.year, local.month - 1, local.day, 0, 0, 0);
  let guess = wallUtc;
  for (let i = 0; i < 2; i++) {
    const p = getParts(new Date(guess));
    const rendered = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
    );
    const diff = rendered - wallUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  return new Date(guess).toISOString();
}

export function isAdminOrOwner(role: MailboxActor["role"]): boolean {
  return role === "OWNER" || role === "ADMIN";
}

export function canViewMailbox(
  mailbox: MailboxRow,
  actor: MailboxActor,
  sharedMemberIds: ReadonlySet<string>,
): boolean {
  if (mailbox.ownership === "PERSONAL") {
    if (mailbox.visibility === "PRIVATE") {
      return mailbox.ownerUserId === actor.userId;
    }
    return true;
  }
  if (mailbox.sharedAccessMode === "ALL_MEMBERS") {
    return true;
  }
  return sharedMemberIds.has(actor.userId) || actor.role === "OWNER";
}

export function canSendFromMailbox(
  mailbox: MailboxRow,
  actor: MailboxActor,
  sharedSendMemberIds: ReadonlySet<string>,
): boolean {
  if (mailbox.ownership === "PERSONAL") {
    return mailbox.ownerUserId === actor.userId;
  }
  if (mailbox.sharedAccessMode === "ALL_MEMBERS") {
    return true;
  }
  return sharedSendMemberIds.has(actor.userId);
}

export function canManageMailbox(
  mailbox: MailboxRow,
  actor: MailboxActor,
): boolean {
  if (mailbox.ownership === "PERSONAL") {
    if (mailbox.visibility === "PRIVATE") {
      return mailbox.ownerUserId === actor.userId;
    }
    return mailbox.ownerUserId === actor.userId || isAdminOrOwner(actor.role);
  }
  return isAdminOrOwner(actor.role);
}

export interface WorkspaceMailboxContext {
  mailboxes: MailboxRow[];
  mailboxById: Map<string, MailboxRow>;
  sharedMemberIdsByMailbox: Map<string, Set<string>>;
  sharedSendMemberIdsByMailbox: Map<string, Set<string>>;
  ownerNameByUserId: Map<string, string>;
}

export async function loadWorkspaceMailboxContext(
  db: DrizzleD1,
  workspaceId: string,
): Promise<WorkspaceMailboxContext> {
  const [mailboxRows, memberRows] = await Promise.all([
    db.select().from(mailboxes).where(eq(mailboxes.workspaceId, workspaceId)),
    db
      .select()
      .from(mailboxMembers)
      .where(eq(mailboxMembers.workspaceId, workspaceId)),
  ]);

  const mailboxById = new Map<string, MailboxRow>();
  const ownerIds = new Set<string>();
  for (const row of mailboxRows) {
    mailboxById.set(row.id, row);
    if (row.ownerUserId) ownerIds.add(row.ownerUserId);
  }

  const sharedMemberIdsByMailbox = new Map<string, Set<string>>();
  const sharedSendMemberIdsByMailbox = new Map<string, Set<string>>();
  for (const m of memberRows) {
    let viewSet = sharedMemberIdsByMailbox.get(m.mailboxId);
    if (!viewSet) {
      viewSet = new Set<string>();
      sharedMemberIdsByMailbox.set(m.mailboxId, viewSet);
    }
    viewSet.add(m.userId);
    if (m.canSend) {
      let sendSet = sharedSendMemberIdsByMailbox.get(m.mailboxId);
      if (!sendSet) {
        sendSet = new Set<string>();
        sharedSendMemberIdsByMailbox.set(m.mailboxId, sendSet);
      }
      sendSet.add(m.userId);
    }
  }

  const ownerNameByUserId = new Map<string, string>();
  if (ownerIds.size > 0) {
    const userRows = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, Array.from(ownerIds)));
    for (const u of userRows) {
      ownerNameByUserId.set(u.id, u.name);
    }
  }

  return {
    mailboxes: mailboxRows,
    mailboxById,
    sharedMemberIdsByMailbox,
    sharedSendMemberIdsByMailbox,
    ownerNameByUserId,
  };
}

export function toMailboxSummary(
  row: MailboxRow,
  ctx: WorkspaceMailboxContext,
): MailboxSummary {
  const sharedSet = ctx.sharedMemberIdsByMailbox.get(row.id);
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    ownership: row.ownership,
    ownerUserId: row.ownerUserId,
    ownerName: row.ownerUserId
      ? (ctx.ownerNameByUserId.get(row.ownerUserId) ?? null)
      : null,
    visibility: row.visibility,
    sharedAccessMode: row.sharedAccessMode,
    sharedMemberIds: sharedSet ? Array.from(sharedSet) : [],
    isDefault: row.isDefault,
    status: row.status,
    dailySendCap: row.dailySendCap,
    signatureText: row.signatureText,
  };
}

export async function getMailboxSentCountToday(
  db: DrizzleD1,
  workspaceId: string,
  mailboxId: string,
  startOfDayIso: string,
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.mailboxId, mailboxId),
        eq(messages.direction, "OUTBOUND"),
        inArray(messages.status, [...SENT_MAILBOX_STATUSES]),
        gte(messages.sentAt, startOfDayIso),
      ),
    );
  return Number(row?.count ?? 0);
}

export async function getSentCountsByMailboxToday(
  db: DrizzleD1,
  workspaceId: string,
  startOfDayIso: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      mailboxId: messages.mailboxId,
      count: sql<number>`count(*)`,
    })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.direction, "OUTBOUND"),
        inArray(messages.status, [...SENT_MAILBOX_STATUSES]),
        gte(messages.sentAt, startOfDayIso),
      ),
    )
    .groupBy(messages.mailboxId);

  const map = new Map<string, number>();
  for (const r of rows) {
    if (r.mailboxId) {
      map.set(r.mailboxId, Number(r.count ?? 0));
    }
  }
  return map;
}

/**
 * Ensures that when a member updates their legacy senderEmail/senderName on workspace_members,
 * a matching PERSONAL mailbox exists and is marked default if they have no personal default yet.
 */
export async function syncDefaultMailboxFromMemberSeat(
  db: DrizzleD1,
  params: {
    workspaceId: string;
    userId: string;
    senderEmail: string | null | undefined;
    senderName: string | null | undefined;
  },
): Promise<void> {
  const rawEmail = params.senderEmail?.trim();
  if (!rawEmail || !rawEmail.includes("@")) return;
  const emailNormalized = normalizeEmail(rawEmail);
  const domain = extractEmailDomain(emailNormalized);

  const [existing] = await db
    .select()
    .from(mailboxes)
    .where(
      and(
        eq(mailboxes.workspaceId, params.workspaceId),
        eq(mailboxes.emailNormalized, emailNormalized),
      ),
    );

  if (existing) {
    if (
      existing.ownership === "PERSONAL" &&
      existing.ownerUserId === params.userId &&
      params.senderName?.trim()
    ) {
      await db
        .update(mailboxes)
        .set({
          displayName: params.senderName.trim(),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(mailboxes.id, existing.id));
    }
    return;
  }

  const existingOwned = await db
    .select({ id: mailboxes.id, isDefault: mailboxes.isDefault })
    .from(mailboxes)
    .where(
      and(
        eq(mailboxes.workspaceId, params.workspaceId),
        eq(mailboxes.ownership, "PERSONAL"),
        eq(mailboxes.ownerUserId, params.userId),
      ),
    );

  const [matchedDomain] = domain
    ? await db
        .select({ id: workspaceDomains.id })
        .from(workspaceDomains)
        .where(
          and(
            eq(workspaceDomains.workspaceId, params.workspaceId),
            eq(workspaceDomains.domain, domain),
          ),
        )
    : [];

  const hasDefault = existingOwned.some((m) => m.isDefault);
  const nowIso = new Date().toISOString();

  await db.insert(mailboxes).values({
    id: `mb_${randomHex(12)}`,
    workspaceId: params.workspaceId,
    domainId: matchedDomain?.id ?? null,
    email: rawEmail,
    emailNormalized,
    displayName: params.senderName?.trim() || rawEmail,
    ownership: "PERSONAL",
    ownerUserId: params.userId,
    visibility: "TEAM",
    sharedAccessMode: "ALL_MEMBERS",
    isDefault: !hasDefault,
    status: "ACTIVE",
    dailySendCap: 40,
    signatureText: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
}

/**
 * Keeps workspace_members.sender_email & sender_name synced with a user's default personal mailbox
 * for backward compatibility with legacy code paths.
 */
export async function syncMemberSeatFromDefaultMailbox(
  db: DrizzleD1,
  workspaceId: string,
  userId: string,
  displayName: string,
  email: string,
): Promise<void> {
  await db
    .update(workspaceMembers)
    .set({
      senderName: displayName,
      senderEmail: email,
    })
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    );
}

/**
 * Validates a bare domain hostname (e.g. "outliaz.space" or "reply.outliaz.space").
 * Rejects email addresses ("reply@outliaz.space"), URLs ("https://..."), or whitespace.
 */
export function isValidDomainHostname(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (!trimmed || trimmed.length > 253) return false;
  if (trimmed.includes("@") || trimmed.includes("://") || /\s/.test(trimmed)) {
    return false;
  }
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(trimmed);
}

/**
 * Resolves the Reply-To header for outbound emails:
 * 1. If a valid workspace inboundDomain hostname is explicitly configured (e.g. "reply.agency.com"),
 *    use `replies+<threadId>@<inboundDomain>`.
 * 2. Else if the sender mailbox's domain has Resend Receiving enabled in workspace_domains,
 *    use `fromEmail` directly (clean human Reply-To, zero extra subdomain MX required).
 * 3. Else fall back to `replies+<threadId>@reply.<workspace.domain>` (legacy behavior),
 *    or `fromEmail` if workspace.domain is absent.
 * Never produces an invalid double-`@` address even if legacy DB data contains an email in inboundDomain.
 */
export function resolveReplyToAddress(params: {
  fromEmail: string;
  threadId: string;
  mailboxDomainReceivingEnabled?: boolean;
  workspaceDomain?: string | null;
  workspaceInboundDomain?: string | null;
}): string {
  const {
    fromEmail,
    threadId,
    mailboxDomainReceivingEnabled,
    workspaceDomain,
    workspaceInboundDomain,
  } = params;

  if (isValidDomainHostname(workspaceInboundDomain)) {
    const cleanInbound = workspaceInboundDomain!.trim().toLowerCase();
    return `replies+${threadId}@${cleanInbound}`;
  }

  if (mailboxDomainReceivingEnabled && fromEmail.includes("@")) {
    return fromEmail.trim();
  }

  if (isValidDomainHostname(workspaceDomain)) {
    return `replies+${threadId}@reply.${workspaceDomain!.trim().toLowerCase()}`;
  }

  return fromEmail.trim() || `replies+${threadId}@reply.outliaz.local`;
}

/**
 * Resolves the effective domain verification timestamp for daily send ramp calculation:
 * prefers workspaces.domain_verified_at, falling back to verified workspace_domains rows
 * so syncing a verified domain from Resend immediately unlocks sending.
 */
export async function resolveEffectiveDomainVerifiedAt(
  db: DrizzleD1,
  workspaceId: string,
  workspaceDomainVerifiedAt: string | null | undefined,
  fromEmail?: string | null,
): Promise<string | null> {
  if (workspaceDomainVerifiedAt?.trim()) {
    return workspaceDomainVerifiedAt.trim();
  }

  const domainRows = await db
    .select({
      domain: workspaceDomains.domain,
      verifiedAt: workspaceDomains.verifiedAt,
      sendingEnabled: workspaceDomains.sendingEnabled,
    })
    .from(workspaceDomains)
    .where(eq(workspaceDomains.workspaceId, workspaceId));

  const senderDomain = fromEmail ? extractEmailDomain(fromEmail) : "";
  if (senderDomain) {
    const exact = domainRows.find(
      (d) =>
        d.domain.trim().toLowerCase() === senderDomain &&
        d.sendingEnabled &&
        Boolean(d.verifiedAt),
    );
    if (exact?.verifiedAt) return exact.verifiedAt;
  }

  const anyVerified = domainRows.find((d) => d.sendingEnabled && d.verifiedAt);
  return anyVerified?.verifiedAt ?? null;
}

