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
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import { computeWorkspaceDailySendCap } from "../../shared/gates";
import { normalizeEmail } from "../auth/service";
import { randomHex } from "../crypto/vault";
import { sendResendEmail, textToHtml } from "../email/resend";
import { log } from "../env";
import { type AppEnv, requireSession } from "../middleware/session";

const SENT_MESSAGE_STATUSES = [
  "SENT",
  "DELIVERED",
  "OPENED",
  "CLICKED",
  "BOUNCED",
] as const;

const ONE_HOUR_MS = 60 * 60 * 1000;
const MESSAGE_PREVIEW_MAX_LEN = 180;

const replyBodySchema = z.object({
  body: z.string().trim().min(1, "Reply body is required").max(20000),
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

function normalizeTimezone(tz: string | null | undefined): string {
  const candidate = tz?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}

function getStartOfLocalDayIso(now: Date, timeZone: string): string {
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

export const inboxRoutes = new Hono<AppEnv>();

inboxRoutes.use("*", requireSession);

// GET /api/inbox?filter=all|unread|mine|bounces
inboxRoutes.get("/", async (c) => {
  const session = c.get("session");
  const filter = (c.req.query("filter") ?? "all").toLowerCase();
  const db = createDb(c.env.DB);
  const workspaceId = session.workspaceId;

  const allThreads = await db
    .select()
    .from(threads)
    .where(eq(threads.workspaceId, workspaceId))
    .orderBy(desc(threads.lastMessageAt), desc(threads.createdAt));

  const unreadThreadCount = allThreads.filter((t) => t.unreadCount > 0).length;

  const filteredThreads = allThreads.filter((t) => {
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
      threads: filteredThreads.map((t) => ({
        ...t,
        unread: t.unreadCount > 0,
        assignedUserName: t.assignedUserId
          ? (userNameMap.get(t.assignedUserId) ?? null)
          : null,
        prospect: t.prospectId ? (prospectMap.get(t.prospectId) ?? null) : null,
      })),
      unreadThreadCount,
    },
    200,
  );
});

// GET /api/inbox/:threadId?markRead=true
inboxRoutes.get("/:threadId", async (c) => {
  const session = c.get("session");
  const threadId = c.req.param("threadId");
  const markRead = c.req.query("markRead") === "true";
  const db = createDb(c.env.DB);
  const workspaceId = session.workspaceId;

  const [thread] = await db
    .select()
    .from(threads)
    .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)));

  if (!thread) {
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

  const [thread] = await db
    .select()
    .from(threads)
    .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)));

  if (!thread) {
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
  const effectiveDailyCap = computeWorkspaceDailySendCap(
    workspace.dailySendCap,
    workspace.domainVerifiedAt,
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
        inArray(messages.status, [...SENT_MESSAGE_STATUSES]),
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
        inArray(messages.status, [...SENT_MESSAGE_STATUSES]),
        gte(messages.sentAt, oneHourAgoIso),
      ),
    );
  const sentLastHour = Number(hourlyCountRow?.count ?? 0);
  if (sentLastHour >= workspace.hourlySendCap) {
    return c.json({ error: "Workspace hourly send cap reached" }, 409);
  }

  // Resolve replying seat's verified From identity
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

  const fromEmail =
    seatMember?.senderEmail?.trim() || session.senderEmail?.trim() || "";
  if (!fromEmail) {
    return c.json(
      { error: "Replying seat has no verified sender email configured" },
      409,
    );
  }
  const fromName =
    seatMember?.senderName?.trim() ||
    session.senderName?.trim() ||
    session.name ||
    workspace.name;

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

  const inboundDomain =
    workspace.inboundDomain?.trim() ||
    (workspace.domain?.trim()
      ? `reply.${workspace.domain.trim().toLowerCase()}`
      : "reply.outliaz.local");
  const replyTo = `replies+${threadId}@${inboundDomain}`;

  const rawSubject = thread.subject?.trim() || "Following up";
  const replySubject = /^re:/i.test(rawSubject)
    ? rawSubject
    : `Re: ${rawSubject}`;

  const bodyText = parsed.data.body;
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

  const preview = buildPreview(bodyText);
  await db
    .update(threads)
    .set({
      unreadCount: 0,
      status: "WAITING",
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
        providerMessageId: sendResult.providerMessageId,
      }),
      createdAt: nowIso,
    });
  }

  log("info", "inbox.reply.sent", {
    workspaceId,
    threadId,
    messageId,
    sentByUserId: session.userId,
  });

  return c.json(
    {
      message: newMessage,
      thread: {
        ...thread,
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
  const [thread] = await db
    .select()
    .from(threads)
    .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)));

  if (!thread) {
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
  const [thread] = await db
    .select()
    .from(threads)
    .where(and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)));

  if (!thread) {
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
        updatedAt: nowIso,
      },
    },
    200,
  );
});
