import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { createDb, type DrizzleD1 } from "../../db/client";
import {
  enrollments,
  mailboxes,
  messages,
  offers,
  prospectEvents,
  prospects,
  sequences,
  sequenceSteps,
  suppressions,
  threads,
  users,
  workspaceDomains,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import {
  computeWorkspaceDailySendCap,
  validateStageTransition,
} from "../../shared/gates";
import type { PipelineStage } from "../../shared/taxonomy";
import { randomHex } from "../crypto/vault";
import {
  extractEmailDomain as extractSenderEmailDomain,
  resolveEffectiveDomainVerifiedAt,
  resolveReplyToAddress,
} from "../email/mailboxes";
import {
  escapeHtml,
  renderEmailTemplate,
  resolveTrackingSecret,
  sendResendEmail,
  signUnsubscribeToken,
  textToHtml,
} from "../email/resend";
import { type Env, log } from "../env";

export interface SequenceWorkflowParams {
  workspaceId: string;
  enrollmentId: string;
  appOrigin?: string;
}

export interface ExecuteSequenceStepParams {
  workspaceId: string;
  enrollmentId: string;
  stepPosition: number;
  now?: Date;
  appOrigin?: string;
}

export interface ExecuteSequenceStepResult {
  outcome: "sent" | "deferred" | "stopped" | "completed";
  nextRunAt?: Date;
  reason?: string;
  messageId?: string;
  threadId?: string;
}

const ELIGIBLE_SEND_STAGES = new Set<string>([
  "QUALIFIED",
  "CONTACTED",
  "FOLLOW_UP",
]);

const SENT_MESSAGE_STATUSES = [
  "SENT",
  "DELIVERED",
  "OPENED",
  "CLICKED",
  "BOUNCED",
] as const;

const MAX_DEFERRALS_PER_STEP = 30;
const ONE_HOUR_MS = 60 * 60 * 1000;

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: string;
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

function parseWindowTime(
  raw: string | null | undefined,
  fallbackHour: number,
  fallbackMinute: number,
): { hour: number; minute: number; totalMinutes: number } {
  const match = raw?.trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) {
    return {
      hour: fallbackHour,
      minute: fallbackMinute,
      totalMinutes: fallbackHour * 60 + fallbackMinute,
    };
  }
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  return { hour, minute, totalMinutes: hour * 60 + minute };
}

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "0";
  const rawHour = Number.parseInt(get("hour"), 10);
  return {
    year: Number.parseInt(get("year"), 10),
    month: Number.parseInt(get("month"), 10),
    day: Number.parseInt(get("day"), 10),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number.parseInt(get("minute"), 10),
    second: Number.parseInt(get("second"), 10),
    weekday: get("weekday"),
  };
}

function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = wallUtc;
  for (let i = 0; i < 2; i++) {
    const p = getZonedParts(new Date(guess), timeZone);
    const renderedWallUtc = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
    );
    const diff = renderedWallUtc - wallUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  return new Date(guess);
}

function isWeekendDate(year: number, month: number, day: number): boolean {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dow === 0 || dow === 6;
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  days: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function addBusinessDaysCalendar(
  year: number,
  month: number,
  day: number,
  businessDays: number,
): { year: number; month: number; day: number } {
  let cur = { year, month, day };
  let remaining = Math.max(0, Math.floor(businessDays));
  while (remaining > 0) {
    cur = addCalendarDays(cur.year, cur.month, cur.day, 1);
    if (!isWeekendDate(cur.year, cur.month, cur.day)) {
      remaining -= 1;
    }
  }
  return cur;
}

function nextWeekdayCalendar(
  year: number,
  month: number,
  day: number,
): { year: number; month: number; day: number } {
  let cur = { year, month, day };
  while (isWeekendDate(cur.year, cur.month, cur.day)) {
    cur = addCalendarDays(cur.year, cur.month, cur.day, 1);
  }
  return cur;
}

function resolveWindowBounds(
  sendWindowStart: string,
  sendWindowEnd: string,
) {
  const start = parseWindowTime(sendWindowStart, 8, 30);
  const end = parseWindowTime(sendWindowEnd, 17, 30);
  if (start.totalMinutes >= end.totalMinutes) {
    return {
      start: { hour: 8, minute: 30, totalMinutes: 510 },
      end: { hour: 17, minute: 30, totalMinutes: 1050 },
    };
  }
  return { start, end };
}

export function isWithinBusinessWindow(
  now: Date,
  timezone: string,
  sendWindowStart: string,
  sendWindowEnd: string,
): boolean {
  const tz = normalizeTimezone(timezone);
  const { start, end } = resolveWindowBounds(sendWindowStart, sendWindowEnd);
  const local = getZonedParts(now, tz);
  if (isWeekendDate(local.year, local.month, local.day)) {
    return false;
  }
  const nowMinutes = local.hour * 60 + local.minute;
  return nowMinutes >= start.totalMinutes && nowMinutes < end.totalMinutes;
}

export function computeNextEligibleSendTime(opts: {
  now: Date;
  timezone: string;
  sendWindowStart: string;
  sendWindowEnd: string;
  addBusinessDays?: number;
}): Date {
  const tz = normalizeTimezone(opts.timezone);
  const { start, end } = resolveWindowBounds(
    opts.sendWindowStart,
    opts.sendWindowEnd,
  );
  const local = getZonedParts(opts.now, tz);
  const nowMinutes = local.hour * 60 + local.minute;
  const addDays = opts.addBusinessDays ?? 0;

  if (addDays > 0) {
    const targetDay = addBusinessDaysCalendar(
      local.year,
      local.month,
      local.day,
      addDays,
    );
    const inWindow =
      nowMinutes >= start.totalMinutes && nowMinutes < end.totalMinutes;
    return zonedWallClockToUtc(
      targetDay.year,
      targetDay.month,
      targetDay.day,
      inWindow ? local.hour : start.hour,
      inWindow ? local.minute : start.minute,
      inWindow ? local.second : 0,
      tz,
    );
  }

  if (isWeekendDate(local.year, local.month, local.day)) {
    const nextMon = nextWeekdayCalendar(local.year, local.month, local.day);
    return zonedWallClockToUtc(
      nextMon.year,
      nextMon.month,
      nextMon.day,
      start.hour,
      start.minute,
      0,
      tz,
    );
  }

  if (nowMinutes < start.totalMinutes) {
    return zonedWallClockToUtc(
      local.year,
      local.month,
      local.day,
      start.hour,
      start.minute,
      0,
      tz,
    );
  }

  if (nowMinutes >= end.totalMinutes) {
    const nextBiz = addBusinessDaysCalendar(
      local.year,
      local.month,
      local.day,
      1,
    );
    return zonedWallClockToUtc(
      nextBiz.year,
      nextBiz.month,
      nextBiz.day,
      start.hour,
      start.minute,
      0,
      tz,
    );
  }

  return new Date(opts.now.getTime());
}

function computeNextBusinessDayWindowStart(
  now: Date,
  timezone: string,
  sendWindowStart: string,
  sendWindowEnd: string,
): Date {
  const tz = normalizeTimezone(timezone);
  const { start } = resolveWindowBounds(sendWindowStart, sendWindowEnd);
  const local = getZonedParts(now, tz);
  const nextBiz = addBusinessDaysCalendar(
    local.year,
    local.month,
    local.day,
    1,
  );
  return zonedWallClockToUtc(
    nextBiz.year,
    nextBiz.month,
    nextBiz.day,
    start.hour,
    start.minute,
    0,
    tz,
  );
}

function getStartOfLocalDayUtc(now: Date, timezone: string): Date {
  const tz = normalizeTimezone(timezone);
  const local = getZonedParts(now, tz);
  return zonedWallClockToUtc(local.year, local.month, local.day, 0, 0, 0, tz);
}

function extractEmailDomain(email: string): string {
  const idx = email.lastIndexOf("@");
  if (idx === -1) return "outliaz.local";
  return email.slice(idx + 1).trim().toLowerCase() || "outliaz.local";
}

function buildMessageIdHeader(
  providerMessageId: string,
  fromEmail: string,
): string {
  return `<${providerMessageId}@${extractEmailDomain(fromEmail)}>`;
}

function isEmailOnWorkspaceDomain(
  email: string,
  workspaceDomain: string | null,
): boolean {
  if (!workspaceDomain || !workspaceDomain.trim()) {
    return true;
  }
  const target = workspaceDomain.trim().toLowerCase();
  const domain = extractEmailDomain(email);
  return domain === target || domain.endsWith(`.${target}`);
}

async function resolveSeatSender(
  db: DrizzleD1,
  workspaceId: string,
  enrolledByUserId: string | null,
  ownerUserId: string | null,
  workspaceName: string,
  workspaceDomain: string | null,
  enrollmentMailboxId?: string | null,
): Promise<{
  fromName: string;
  fromEmail: string;
  mailboxId: string | null;
} | null> {
  if (enrollmentMailboxId) {
    const [explicitMb] = await db
      .select()
      .from(mailboxes)
      .where(
        and(
          eq(mailboxes.id, enrollmentMailboxId),
          eq(mailboxes.workspaceId, workspaceId),
          eq(mailboxes.status, "ACTIVE"),
        ),
      );
    if (explicitMb) {
      return {
        fromName: explicitMb.displayName || workspaceName,
        fromEmail: explicitMb.email,
        mailboxId: explicitMb.id,
      };
    }
  }

  const candidateUserIds = [enrolledByUserId, ownerUserId].filter(
    (id): id is string => Boolean(id),
  );

  for (const uid of candidateUserIds) {
    const userMailboxes = await db
      .select()
      .from(mailboxes)
      .where(
        and(
          eq(mailboxes.workspaceId, workspaceId),
          eq(mailboxes.ownership, "PERSONAL"),
          eq(mailboxes.ownerUserId, uid),
          eq(mailboxes.status, "ACTIVE"),
        ),
      );

    const activeMatchingMailbox =
      userMailboxes.find(
        (m) =>
          m.isDefault &&
          isEmailOnWorkspaceDomain(m.email, workspaceDomain),
      ) ??
      userMailboxes.find((m) =>
        isEmailOnWorkspaceDomain(m.email, workspaceDomain),
      );

    if (activeMatchingMailbox) {
      return {
        fromName: activeMatchingMailbox.displayName || workspaceName,
        fromEmail: activeMatchingMailbox.email,
        mailboxId: activeMatchingMailbox.id,
      };
    }

    const [seat] = await db
      .select({
        senderName: workspaceMembers.senderName,
        senderEmail: workspaceMembers.senderEmail,
        userName: users.name,
        status: workspaceMembers.status,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, uid),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      );

    if (
      seat?.senderEmail &&
      isEmailOnWorkspaceDomain(seat.senderEmail, workspaceDomain)
    ) {
      return {
        fromName: seat.senderName?.trim() || seat.userName || workspaceName,
        fromEmail: seat.senderEmail.trim(),
        mailboxId: null,
      };
    }
  }

  // Fallback to any active workspace member with a verified-domain sender email
  const membersWithSender = await db
    .select({
      senderName: workspaceMembers.senderName,
      senderEmail: workspaceMembers.senderEmail,
      userName: users.name,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(workspaceMembers.userId, users.id))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.status, "ACTIVE"),
      ),
    );

  const prioritized = membersWithSender
    .filter(
      (m) =>
        Boolean(m.senderEmail) &&
        isEmailOnWorkspaceDomain(m.senderEmail!, workspaceDomain),
    )
    .sort((a, b) => {
      const rank = (r: string) => (r === "OWNER" ? 0 : r === "ADMIN" ? 1 : 2);
      return rank(a.role) - rank(b.role);
    });

  if (prioritized.length > 0 && prioritized[0].senderEmail) {
    return {
      fromName:
        prioritized[0].senderName?.trim() ||
        prioritized[0].userName ||
        workspaceName,
      fromEmail: prioritized[0].senderEmail.trim(),
      mailboxId: null,
    };
  }

  if (workspaceDomain?.trim()) {
    return {
      fromName: workspaceName,
      fromEmail: `outreach@${workspaceDomain.trim().toLowerCase()}`,
      mailboxId: null,
    };
  }

  return null;
}

export async function executeSequenceStepSend(
  env: Env,
  db: DrizzleD1,
  params: ExecuteSequenceStepParams,
): Promise<ExecuteSequenceStepResult> {
  const { workspaceId, enrollmentId, stepPosition } = params;
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  // 1. Load enrollment scoped to workspace
  const [enrollment] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, enrollmentId),
        eq(enrollments.workspaceId, workspaceId),
      ),
    );

  if (!enrollment) {
    return { outcome: "stopped", reason: "Enrollment not found" };
  }

  if (enrollment.status === "COMPLETED") {
    return { outcome: "completed", reason: "Enrollment already completed" };
  }

  // Preserve PAUSED status without overwriting it to STOPPED
  if (enrollment.status === "PAUSED") {
    return { outcome: "stopped", reason: "Enrollment is paused" };
  }

  if (enrollment.status !== "ACTIVE") {
    return {
      outcome: "stopped",
      reason: `Enrollment status is ${enrollment.status}`,
    };
  }

  const abortEnrollment = async (
    reason: string,
  ): Promise<ExecuteSequenceStepResult> => {
    await db
      .update(enrollments)
      .set({
        status: "STOPPED",
        stoppedReason: reason,
        nextSendAt: null,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(enrollments.id, enrollmentId),
          eq(enrollments.workspaceId, workspaceId),
          eq(enrollments.status, "ACTIVE"),
        ),
      );
    log("info", "workflow.sequence.aborted", {
      workspaceId,
      enrollmentId,
      stepPosition,
      reason,
    });
    return { outcome: "stopped", reason };
  };

  // 2. Load sequence and steps scoped to workspace
  const [sequence] = await db
    .select()
    .from(sequences)
    .where(
      and(
        eq(sequences.id, enrollment.sequenceId),
        eq(sequences.workspaceId, workspaceId),
      ),
    );

  if (!sequence || sequence.status === "ARCHIVED") {
    return abortEnrollment("Sequence unavailable");
  }

  if (sequence.status !== "ACTIVE") {
    const nextRunAt = new Date(now.getTime() + ONE_HOUR_MS);
    await db
      .update(enrollments)
      .set({ nextSendAt: nextRunAt.toISOString(), updatedAt: nowIso })
      .where(
        and(
          eq(enrollments.id, enrollmentId),
          eq(enrollments.workspaceId, workspaceId),
        ),
      );
    return {
      outcome: "deferred",
      nextRunAt,
      reason: `Sequence is ${sequence.status}`,
    };
  }

  const allSteps = await db
    .select()
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.workspaceId, workspaceId),
        eq(sequenceSteps.sequenceId, sequence.id),
      ),
    )
    .orderBy(asc(sequenceSteps.stepOrder));

  const stepIndex = allSteps.findIndex((s) => s.stepOrder === stepPosition);
  if (stepIndex === -1) {
    const hasLaterStep = allSteps.some((s) => s.stepOrder > stepPosition);
    if (!hasLaterStep) {
      await db
        .update(enrollments)
        .set({
          status: "COMPLETED",
          completedAt: nowIso,
          nextSendAt: null,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(enrollments.id, enrollmentId),
            eq(enrollments.workspaceId, workspaceId),
          ),
        );
      return { outcome: "completed", reason: "No remaining steps" };
    }
    return abortEnrollment(`Step ${stepPosition} not found`);
  }

  const step = allSteps[stepIndex];
  const nextStep = allSteps[stepIndex + 1] ?? null;

  // 3. Review Focus #5 race guards: re-verify live prospect & suppression state
  const [prospect] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.id, enrollment.prospectId),
        eq(prospects.workspaceId, workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!prospect) {
    return abortEnrollment("Prospect not found or deleted");
  }

  if (!ELIGIBLE_SEND_STAGES.has(prospect.stage)) {
    return abortEnrollment(`Prospect stage is ${prospect.stage}`);
  }

  if (prospect.contactability !== "OK") {
    return abortEnrollment(
      `Prospect contactability is ${prospect.contactability}`,
    );
  }

  if (!prospect.contactEmail || !prospect.contactEmailNormalized) {
    return abortEnrollment("Prospect has no contact email");
  }

  const [suppressionRow] = await db
    .select({ id: suppressions.id })
    .from(suppressions)
    .where(
      and(
        eq(suppressions.workspaceId, workspaceId),
        eq(suppressions.emailNormalized, prospect.contactEmailNormalized),
      ),
    );

  if (suppressionRow) {
    return abortEnrollment("Prospect email is suppressed");
  }

  const [repliedThread] = await db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.workspaceId, workspaceId),
        eq(threads.enrollmentId, enrollmentId),
        eq(threads.status, "REPLIED"),
      ),
    );

  if (repliedThread) {
    return abortEnrollment("Prospect has already replied on thread");
  }

  // 4. Load workspace and verify safe-by-default sending guardrails
  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  if (!workspace) {
    return abortEnrollment("Workspace not found");
  }

  // (a) Global workspace kill-switch
  if (!workspace.sendingEnabled) {
    const candidate = new Date(now.getTime() + ONE_HOUR_MS);
    const nextRunAt = computeNextEligibleSendTime({
      now: candidate,
      timezone: workspace.timezone,
      sendWindowStart: workspace.sendWindowStart,
      sendWindowEnd: workspace.sendWindowEnd,
    });
    await db
      .update(enrollments)
      .set({ nextSendAt: nextRunAt.toISOString(), updatedAt: nowIso })
      .where(
        and(
          eq(enrollments.id, enrollmentId),
          eq(enrollments.workspaceId, workspaceId),
        ),
      );
    log("info", "workflow.sequence.deferred", {
      workspaceId,
      enrollmentId,
      stepPosition,
      reason: "sending_disabled",
      nextRunAt: nextRunAt.toISOString(),
    });
    return {
      outcome: "deferred",
      nextRunAt,
      reason: "Workspace sending is disabled",
    };
  }

  // (b) Mon-Fri workspace business hours window
  if (
    !isWithinBusinessWindow(
      now,
      workspace.timezone,
      workspace.sendWindowStart,
      workspace.sendWindowEnd,
    )
  ) {
    const nextRunAt = computeNextEligibleSendTime({
      now,
      timezone: workspace.timezone,
      sendWindowStart: workspace.sendWindowStart,
      sendWindowEnd: workspace.sendWindowEnd,
    });
    await db
      .update(enrollments)
      .set({ nextSendAt: nextRunAt.toISOString(), updatedAt: nowIso })
      .where(
        and(
          eq(enrollments.id, enrollmentId),
          eq(enrollments.workspaceId, workspaceId),
        ),
      );
    log("info", "workflow.sequence.deferred", {
      workspaceId,
      enrollmentId,
      stepPosition,
      reason: "outside_send_window",
      nextRunAt: nextRunAt.toISOString(),
    });
    return {
      outcome: "deferred",
      nextRunAt,
      reason: "Outside workspace business hours",
    };
  }

  // (c) Workspace-wide daily ramp cap AND hourly cap across all seats
  const effectiveVerifiedAt = await resolveEffectiveDomainVerifiedAt(
    db,
    workspaceId,
    workspace.domainVerifiedAt,
  );
  const effectiveDailyCap = computeWorkspaceDailySendCap(
    workspace.dailySendCap,
    effectiveVerifiedAt,
    now,
  );
  const startOfDayIso = getStartOfLocalDayUtc(
    now,
    workspace.timezone,
  ).toISOString();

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
    const nextRunAt = computeNextBusinessDayWindowStart(
      now,
      workspace.timezone,
      workspace.sendWindowStart,
      workspace.sendWindowEnd,
    );
    await db
      .update(enrollments)
      .set({ nextSendAt: nextRunAt.toISOString(), updatedAt: nowIso })
      .where(
        and(
          eq(enrollments.id, enrollmentId),
          eq(enrollments.workspaceId, workspaceId),
        ),
      );
    log("info", "workflow.sequence.deferred", {
      workspaceId,
      enrollmentId,
      stepPosition,
      reason: "daily_cap_reached",
      sentToday,
      effectiveDailyCap,
      nextRunAt: nextRunAt.toISOString(),
    });
    return {
      outcome: "deferred",
      nextRunAt,
      reason: "Workspace daily send cap reached",
    };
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
    const candidate = new Date(now.getTime() + ONE_HOUR_MS);
    const nextRunAt = computeNextEligibleSendTime({
      now: candidate,
      timezone: workspace.timezone,
      sendWindowStart: workspace.sendWindowStart,
      sendWindowEnd: workspace.sendWindowEnd,
    });
    await db
      .update(enrollments)
      .set({ nextSendAt: nextRunAt.toISOString(), updatedAt: nowIso })
      .where(
        and(
          eq(enrollments.id, enrollmentId),
          eq(enrollments.workspaceId, workspaceId),
        ),
      );
    log("info", "workflow.sequence.deferred", {
      workspaceId,
      enrollmentId,
      stepPosition,
      reason: "hourly_cap_reached",
      sentLastHour,
      hourlySendCap: workspace.hourlySendCap,
      nextRunAt: nextRunAt.toISOString(),
    });
    return {
      outcome: "deferred",
      nextRunAt,
      reason: "Workspace hourly send cap reached",
    };
  }

  // 5. Idempotency check: avoid double-sending if this step already sent
  const [alreadySent] = await db
    .select({ id: messages.id, threadId: messages.threadId })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.enrollmentId, enrollmentId),
        eq(messages.sequenceStepId, step.id),
        eq(messages.direction, "OUTBOUND"),
        inArray(messages.status, [...SENT_MESSAGE_STATUSES]),
      ),
    );

  if (alreadySent) {
    if (!nextStep) {
      await db
        .update(enrollments)
        .set({
          status: "COMPLETED",
          currentStepOrder: step.stepOrder,
          completedAt: enrollment.completedAt ?? nowIso,
          nextSendAt: null,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(enrollments.id, enrollmentId),
            eq(enrollments.workspaceId, workspaceId),
          ),
        );
      return {
        outcome: "completed",
        messageId: alreadySent.id,
        threadId: alreadySent.threadId,
      };
    }
    const nextRunAt = computeNextEligibleSendTime({
      now,
      timezone: workspace.timezone,
      sendWindowStart: workspace.sendWindowStart,
      sendWindowEnd: workspace.sendWindowEnd,
      addBusinessDays: nextStep.delayDays,
    });
    if (
      enrollment.currentStepOrder < nextStep.stepOrder ||
      !enrollment.nextSendAt
    ) {
      await db
        .update(enrollments)
        .set({
          currentStepOrder: Math.max(
            enrollment.currentStepOrder,
            nextStep.stepOrder,
          ),
          nextSendAt: enrollment.nextSendAt ?? nextRunAt.toISOString(),
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(enrollments.id, enrollmentId),
            eq(enrollments.workspaceId, workspaceId),
          ),
        );
    }
    return {
      outcome: "sent",
      nextRunAt,
      messageId: alreadySent.id,
      threadId: alreadySent.threadId,
    };
  }

  // 6. Resolve per-seat From identity
  const sender = await resolveSeatSender(
    db,
    workspaceId,
    enrollment.enrolledByUserId,
    prospect.ownerUserId,
    workspace.name,
    workspace.domain,
    enrollment.mailboxId,
  );

  if (!sender) {
    return abortEnrollment("No workspace sender identity configured");
  }

  // 7. Find or prepare thread and threading headers
  const [existingThread] = await db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.workspaceId, workspaceId),
        eq(threads.enrollmentId, enrollmentId),
      ),
    )
    .orderBy(asc(threads.createdAt));

  const threadId = existingThread?.id ?? `thr_${randomHex(12)}`;
  let inReplyTo: string | null = null;
  let references: string | null = null;

  if (existingThread) {
    const priorMessages = await db
      .select({
        providerMessageId: messages.providerMessageId,
        fromEmail: messages.fromEmail,
      })
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(messages.threadId, existingThread.id),
          eq(messages.direction, "OUTBOUND"),
        ),
      )
      .orderBy(asc(messages.sentAt));

    const messageIdHeaders = priorMessages
      .filter((m) => Boolean(m.providerMessageId))
      .map((m) => buildMessageIdHeader(m.providerMessageId!, m.fromEmail));

    if (messageIdHeaders.length > 0) {
      inReplyTo = messageIdHeaders[messageIdHeaders.length - 1];
      references = messageIdHeaders.join(" ");
    }
  }

  const senderDomain = extractSenderEmailDomain(sender.fromEmail);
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
    fromEmail: sender.fromEmail,
    threadId,
    mailboxDomainReceivingEnabled: Boolean(senderDomainRow?.receivingEnabled),
    workspaceDomain: workspace.domain,
    workspaceInboundDomain: workspace.inboundDomain,
  });

  // 8. Load linked offer (if any), render subject/body, build signed unsubscribe URL
  let linkedOffer: typeof offers.$inferSelect | null = null;
  if (sequence.offerId) {
    const [offerRow] = await db
      .select()
      .from(offers)
      .where(
        and(
          eq(offers.id, sequence.offerId),
          eq(offers.workspaceId, workspaceId),
        ),
      );
    linkedOffer = offerRow ?? null;
  }

  const firstName = prospect.contactName?.trim().split(/\s+/)[0] ?? "";
  const templateVars: Record<string, string | null | undefined> = {
    businessName: prospect.businessName,
    business_name: prospect.businessName,
    companyName: prospect.businessName,
    company_name: prospect.businessName,
    contactName: prospect.contactName,
    contact_name: prospect.contactName,
    firstName,
    first_name: firstName,
    contactRole: prospect.contactRole,
    contact_role: prospect.contactRole,
    city: prospect.city,
    region: prospect.region,
    countryCode: prospect.countryCode,
    website: prospect.website,
    domain: prospect.domainNormalized,
    senderName: sender.fromName,
    sender_name: sender.fromName,
    senderEmail: sender.fromEmail,
    sender_email: sender.fromEmail,
    workspaceName: workspace.name,
    workspace_name: workspace.name,
    offerName: linkedOffer?.name,
    offer_name: linkedOffer?.name,
    offerSummary: linkedOffer?.summary,
    offer_summary: linkedOffer?.summary,
    ctaText: linkedOffer?.ctaText,
    cta_text: linkedOffer?.ctaText,
  };

  const renderedSubject = renderEmailTemplate(
    step.subjectTemplate,
    templateVars,
  );
  const renderedText = renderEmailTemplate(step.bodyTemplate, templateVars);

  const trackingSecret = resolveTrackingSecret(env);
  const unsubToken = await signUnsubscribeToken(
    {
      workspaceId,
      prospectId: prospect.id,
      email: prospect.contactEmailNormalized,
    },
    trackingSecret,
  );
  const appOrigin = (params.appOrigin ?? "https://app.outliaz.com").replace(
    /\/+$/,
    "",
  );
  const unsubscribeUrl = `${appOrigin}/u/${unsubToken}`;

  const renderedHtml = `${textToHtml(renderedText)}\n<p style="margin-top:24px;font-size:12px;color:#8E96A4;"><a href="${escapeHtml(unsubscribeUrl)}" style="color:#8E96A4;">Unsubscribe</a></p>`;

  // 9. Send via Resend
  const sendResult = await sendResendEmail(env, db, workspaceId, {
    fromName: sender.fromName,
    fromEmail: sender.fromEmail,
    replyTo,
    to: prospect.contactEmail,
    subject: renderedSubject,
    text: renderedText,
    html: renderedHtml,
    inReplyTo,
    references,
    unsubscribeUrl,
  });

  // 10. Persist thread + message rows
  if (!existingThread) {
    await db.insert(threads).values({
      id: threadId,
      workspaceId,
      prospectId: prospect.id,
      enrollmentId: enrollment.id,
      mailboxId: sender.mailboxId,
      subject: renderedSubject,
      contactEmail: prospect.contactEmail,
      contactEmailNormalized: prospect.contactEmailNormalized,
      status: "OPEN",
      lastMessageAt: nowIso,
      unreadCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  } else {
    await db
      .update(threads)
      .set({
        mailboxId: existingThread.mailboxId ?? sender.mailboxId,
        lastMessageAt: nowIso,
        updatedAt: nowIso,
      })
      .where(
        and(eq(threads.id, threadId), eq(threads.workspaceId, workspaceId)),
      );
  }

  const messageId = `msg_${randomHex(12)}`;
  await db.insert(messages).values({
    id: messageId,
    workspaceId,
    threadId,
    prospectId: prospect.id,
    enrollmentId: enrollment.id,
    sequenceStepId: step.id,
    mailboxId: sender.mailboxId,
    direction: "OUTBOUND",
    channel: "EMAIL",
    fromEmail: sender.fromEmail,
    toEmail: prospect.contactEmail,
    subject: renderedSubject,
    bodyText: renderedText,
    bodyHtml: renderedHtml,
    providerMessageId: sendResult.providerMessageId,
    inReplyTo,
    status: "SENT",
    sentAt: nowIso,
    createdAt: nowIso,
  });

  // 11. System stage promotion: QUALIFIED -> CONTACTED (step 1), CONTACTED -> FOLLOW_UP (step 2+)
  const currentStage = prospect.stage as PipelineStage;
  let promotedTo: PipelineStage | null = null;
  if (stepIndex === 0 && currentStage === "QUALIFIED") {
    promotedTo = "CONTACTED";
  } else if (stepIndex >= 1 && currentStage === "CONTACTED") {
    promotedTo = "FOLLOW_UP";
  }

  if (promotedTo) {
    const check = validateStageTransition(currentStage, promotedTo, {
      isSystem: true,
    });
    if (check.allowed) {
      await db
        .update(prospects)
        .set({ stage: promotedTo, updatedAt: nowIso })
        .where(
          and(
            eq(prospects.id, prospect.id),
            eq(prospects.workspaceId, workspaceId),
          ),
        );
      await db.insert(prospectEvents).values({
        id: `pe_${randomHex(12)}`,
        workspaceId,
        prospectId: prospect.id,
        actorUserId: null,
        kind: "STAGE_CHANGED",
        fromStage: currentStage,
        toStage: promotedTo,
        reason: `Sequence step ${step.stepOrder} sent`,
        payloadJson: JSON.stringify({
          enrollmentId,
          sequenceId: sequence.id,
          stepOrder: step.stepOrder,
          messageId,
        }),
        createdAt: nowIso,
      });
    }
  }

  // 12. Advance enrollment or mark COMPLETED
  if (!nextStep) {
    await db
      .update(enrollments)
      .set({
        status: "COMPLETED",
        currentStepOrder: step.stepOrder,
        completedAt: nowIso,
        nextSendAt: null,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(enrollments.id, enrollmentId),
          eq(enrollments.workspaceId, workspaceId),
        ),
      );

    await db.insert(prospectEvents).values({
      id: `pe_${randomHex(12)}`,
      workspaceId,
      prospectId: prospect.id,
      actorUserId: null,
      kind: "SEQUENCE_COMPLETED",
      payloadJson: JSON.stringify({
        enrollmentId,
        sequenceId: sequence.id,
        lastStepOrder: step.stepOrder,
      }),
      createdAt: nowIso,
    });

    log("info", "workflow.sequence.completed", {
      workspaceId,
      enrollmentId,
      stepPosition,
      messageId,
      threadId,
    });

    return {
      outcome: "completed",
      messageId,
      threadId,
    };
  }

  const nextRunAt = computeNextEligibleSendTime({
    now,
    timezone: workspace.timezone,
    sendWindowStart: workspace.sendWindowStart,
    sendWindowEnd: workspace.sendWindowEnd,
    addBusinessDays: nextStep.delayDays,
  });

  await db
    .update(enrollments)
    .set({
      currentStepOrder: nextStep.stepOrder,
      nextSendAt: nextRunAt.toISOString(),
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(enrollments.id, enrollmentId),
        eq(enrollments.workspaceId, workspaceId),
      ),
    );

  log("info", "workflow.sequence.step_sent", {
    workspaceId,
    enrollmentId,
    stepPosition,
    nextStepOrder: nextStep.stepOrder,
    nextRunAt: nextRunAt.toISOString(),
    messageId,
    threadId,
  });

  return {
    outcome: "sent",
    nextRunAt,
    messageId,
    threadId,
  };
}

interface SerializedStepPlan {
  active: boolean;
  startStepOrder: number;
  initialWakeAtMs: number | null;
  steps: Array<{ stepOrder: number; delayDays: number }>;
}

interface SerializedStepOutcome {
  outcome: "sent" | "deferred" | "stopped" | "completed";
  nextRunAtMs: number | null;
  reason: string | null;
  messageId: string | null;
  threadId: string | null;
}

export class SequenceWorkflow extends WorkflowEntrypoint<
  Env,
  SequenceWorkflowParams
> {
  async run(
    event: Readonly<WorkflowEvent<SequenceWorkflowParams>>,
    step: WorkflowStep,
  ): Promise<void> {
    const { workspaceId, enrollmentId, appOrigin } = event.payload;

    const plan = await step.do<SerializedStepPlan>(
      "load-sequence-plan",
      async () => {
        const db = createDb(this.env.DB);
        const [enrollment] = await db
          .select()
          .from(enrollments)
          .where(
            and(
              eq(enrollments.id, enrollmentId),
              eq(enrollments.workspaceId, workspaceId),
            ),
          );

        if (!enrollment || enrollment.status !== "ACTIVE") {
          return {
            active: false,
            startStepOrder: 1,
            initialWakeAtMs: null,
            steps: [],
          };
        }

        const [ws] = await db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId));

        const rows = await db
          .select({
            stepOrder: sequenceSteps.stepOrder,
            delayDays: sequenceSteps.delayDays,
          })
          .from(sequenceSteps)
          .where(
            and(
              eq(sequenceSteps.workspaceId, workspaceId),
              eq(sequenceSteps.sequenceId, enrollment.sequenceId),
            ),
          )
          .orderBy(asc(sequenceSteps.stepOrder));

        const remaining = rows.filter(
          (r) => r.stepOrder >= enrollment.currentStepOrder,
        );
        if (remaining.length === 0 || !ws) {
          return {
            active: false,
            startStepOrder: enrollment.currentStepOrder,
            initialWakeAtMs: null,
            steps: [],
          };
        }

        const firstDelay = remaining[0].delayDays;
        const now = new Date();
        const target = computeNextEligibleSendTime({
          now,
          timezone: ws.timezone,
          sendWindowStart: ws.sendWindowStart,
          sendWindowEnd: ws.sendWindowEnd,
          addBusinessDays: firstDelay,
        });

        return {
          active: true,
          startStepOrder: enrollment.currentStepOrder,
          initialWakeAtMs:
            target.getTime() > now.getTime() ? target.getTime() : null,
          steps: remaining,
        };
      },
    );

    if (!plan.active || plan.steps.length === 0) {
      return;
    }

    let pendingWakeAtMs: number | null = plan.initialWakeAtMs;

    for (const seqStep of plan.steps) {
      if (pendingWakeAtMs !== null) {
        await step.sleepUntil(
          `wait-for-step-${seqStep.stepOrder}`,
          pendingWakeAtMs,
        );
        pendingWakeAtMs = null;
      }

      let advanced = false;
      for (let attempt = 0; attempt < MAX_DEFERRALS_PER_STEP; attempt++) {
        const result = await step.do<SerializedStepOutcome>(
          `execute-step-${seqStep.stepOrder}-attempt-${attempt}`,
          async () => {
            const db = createDb(this.env.DB);
            const stepNow = new Date();
            const res = await executeSequenceStepSend(this.env, db, {
              workspaceId,
              enrollmentId,
              stepPosition: seqStep.stepOrder,
              now: stepNow,
              appOrigin,
            });
            let nextRunAtMs: number | null = null;
            if (res.outcome === "sent" && res.nextRunAt) {
              const targetMs = res.nextRunAt.getTime();
              nextRunAtMs = targetMs > stepNow.getTime() ? targetMs : null;
            } else if (res.outcome === "deferred") {
              const rawMs = res.nextRunAt
                ? res.nextRunAt.getTime()
                : Number.NaN;
              nextRunAtMs = Number.isNaN(rawMs)
                ? stepNow.getTime() + ONE_HOUR_MS
                : Math.max(rawMs, stepNow.getTime() + 60_000);
            }
            return {
              outcome: res.outcome,
              nextRunAtMs,
              reason: res.reason ?? null,
              messageId: res.messageId ?? null,
              threadId: res.threadId ?? null,
            };
          },
        );

        if (result.outcome === "completed" || result.outcome === "stopped") {
          return;
        }

        if (result.outcome === "sent") {
          pendingWakeAtMs = result.nextRunAtMs;
          advanced = true;
          break;
        }

        // Deferred: sleep until deterministic timestamp computed inside step.do
        if (result.nextRunAtMs !== null) {
          await step.sleepUntil(
            `defer-step-${seqStep.stepOrder}-attempt-${attempt}`,
            result.nextRunAtMs,
          );
        }
      }

      if (!advanced) {
        await step.do(
          `pause-max-deferrals-step-${seqStep.stepOrder}`,
          async () => {
            const db = createDb(this.env.DB);
            const pausedAtIso = new Date().toISOString();
            await db
              .update(enrollments)
              .set({
                status: "PAUSED",
                pausedAt: pausedAtIso,
                nextSendAt: null,
                updatedAt: pausedAtIso,
              })
              .where(
                and(
                  eq(enrollments.id, enrollmentId),
                  eq(enrollments.workspaceId, workspaceId),
                  eq(enrollments.status, "ACTIVE"),
                ),
              );
            log("warn", "workflow.sequence.max_deferrals_reached", {
              workspaceId,
              enrollmentId,
              stepOrder: seqStep.stepOrder,
            });
            return { paused: true };
          },
        );
        return;
      }
    }
  }
}
