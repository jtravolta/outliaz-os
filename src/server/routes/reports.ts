import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb, type DrizzleD1 } from "../../db/client";
import {
  enrollments,
  messages,
  offers,
  prospectEvents,
  prospects,
  sequences,
  threads,
  users,
  workspaceMembers,
} from "../../db/schema";
import {
  humanLabel,
  type PipelineStage,
  STAGES,
} from "../../shared/taxonomy";
import { randomHex } from "../crypto/vault";
import { log } from "../env";
import { type AppEnv, requireSession } from "../middleware/session";
import { putWorkspaceObject } from "../storage/files";

const REPORT_RANGES = ["7d", "30d", "90d", "all"] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

const EXPORT_TYPES = ["prospects", "funnel", "offers", "seats"] as const;
export type ReportExportType = (typeof EXPORT_TYPES)[number];

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const SENT_OUTBOUND_STATUSES = new Set([
  "SENT",
  "DELIVERED",
  "OPENED",
  "CLICKED",
  "BOUNCED",
]);

const TERMINAL_STAGES = new Set<string>(["WON", "LOST", "DISQUALIFIED"]);
const RESEARCHED_OR_BEYOND_STAGES = new Set<string>([
  "RESEARCHED",
  "QUALIFIED",
  "CONTACTED",
  "FOLLOW_UP",
  "REPLIED",
  "MEETING",
  "PROPOSAL",
  "WON",
]);
const QUALIFIED_OR_BEYOND_STAGES = new Set<string>([
  "QUALIFIED",
  "CONTACTED",
  "FOLLOW_UP",
  "REPLIED",
  "MEETING",
  "PROPOSAL",
  "WON",
]);
const CONTACTED_OR_BEYOND_STAGES = new Set<string>([
  "CONTACTED",
  "FOLLOW_UP",
  "REPLIED",
  "MEETING",
  "PROPOSAL",
  "WON",
]);
const MEETING_OR_BEYOND_STAGES = new Set<string>([
  "MEETING",
  "PROPOSAL",
  "WON",
]);

const exportRequestSchema = z.object({
  type: z.enum(EXPORT_TYPES).optional().default("prospects"),
  range: z.enum(REPORT_RANGES).optional().default("all"),
  stage: z.enum(STAGES).optional(),
});

export interface ReportsSummaryResponse {
  range: ReportRange;
  totals: {
    totalProspects: number;
    activePipeline: number;
    sentEmails: number;
    openedEmails: number;
    clickedEmails: number;
    repliedProspects: number;
    meetingsBooked: number;
    wonDeals: number;
    openRate: number;
    replyRate: number;
  };
  funnel: Array<{
    stage: PipelineStage;
    label: string;
    count: number;
    sharePct: number;
  }>;
  byOffer: Array<{
    offerId: string;
    offerName: string;
    enrolled: number;
    sent: number;
    opened: number;
    replied: number;
    meetings: number;
    replyRate: number;
  }>;
  byIndustry: Array<{
    industrySlug: string;
    industryLabel: string;
    prospects: number;
    qualified: number;
    sent: number;
    replied: number;
    meetings: number;
    replyRate: number;
  }>;
  bySeat: Array<{
    userId: string;
    name: string;
    role: string;
    researched: number;
    qualified: number;
    contacted: number;
    repliesHandled: number;
    meetings: number;
  }>;
}

function parseRangeParam(raw: string | undefined): ReportRange | null {
  if (raw === undefined || raw === "") {
    return "30d";
  }
  if ((REPORT_RANGES as readonly string[]).includes(raw)) {
    return raw as ReportRange;
  }
  return null;
}

function computeCutoffMs(range: ReportRange): number | null {
  if (range === "all") return null;
  const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  return Date.now() - days * MS_PER_DAY;
}

/**
 * Parses both ISO-8601 timestamps and SQLite CURRENT_TIMESTAMP ("YYYY-MM-DD HH:MM:SS" UTC).
 */
function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

function isWithinRange(
  ts: string | null | undefined,
  cutoffMs: number | null,
): boolean {
  if (cutoffMs === null) return true;
  const ms = parseTimestampMs(ts);
  return ms !== null && ms >= cutoffMs;
}

function pct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  const raw = Math.round((numerator / denominator) * 1000) / 10;
  return Math.min(100, Math.max(0, raw));
}

function isSentOutbound(msg: {
  direction: string;
  status: string;
}): boolean {
  return (
    msg.direction === "OUTBOUND" && SENT_OUTBOUND_STATUSES.has(msg.status)
  );
}

function isOpenedMessage(msg: {
  openedAt: string | null;
  status: string;
}): boolean {
  return (
    msg.openedAt !== null ||
    msg.status === "OPENED" ||
    msg.status === "CLICKED"
  );
}

function isClickedMessage(msg: {
  clickedAt: string | null;
  status: string;
}): boolean {
  return msg.clickedAt !== null || msg.status === "CLICKED";
}

/**
 * RFC 4180 CSV cell escaping with formula-injection neutralization
 * for leading =, +, -, @, tab, or carriage return characters.
 */
export function escapeCsvCell(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): string {
  const lines: string[] = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

async function computeWorkspaceReports(
  db: DrizzleD1,
  workspaceId: string,
  range: ReportRange,
): Promise<ReportsSummaryResponse> {
  const cutoffMs = computeCutoffMs(range);

  const [
    allProspects,
    allOffers,
    allSequences,
    allEnrollments,
    allThreads,
    allMessages,
    allEvents,
    seatRows,
  ] = await Promise.all([
    db
      .select({
        id: prospects.id,
        industrySlug: prospects.industrySlug,
        stage: prospects.stage,
        ownerUserId: prospects.ownerUserId,
        createdAt: prospects.createdAt,
      })
      .from(prospects)
      .where(
        and(eq(prospects.workspaceId, workspaceId), isNull(prospects.deletedAt)),
      ),
    db
      .select({
        id: offers.id,
        name: offers.name,
      })
      .from(offers)
      .where(eq(offers.workspaceId, workspaceId)),
    db
      .select({
        id: sequences.id,
        offerId: sequences.offerId,
      })
      .from(sequences)
      .where(eq(sequences.workspaceId, workspaceId)),
    db
      .select({
        id: enrollments.id,
        sequenceId: enrollments.sequenceId,
        prospectId: enrollments.prospectId,
        status: enrollments.status,
        enrolledAt: enrollments.enrolledAt,
        createdAt: enrollments.createdAt,
      })
      .from(enrollments)
      .where(eq(enrollments.workspaceId, workspaceId)),
    db
      .select({
        id: threads.id,
        prospectId: threads.prospectId,
        enrollmentId: threads.enrollmentId,
        assignedUserId: threads.assignedUserId,
        status: threads.status,
      })
      .from(threads)
      .where(eq(threads.workspaceId, workspaceId)),
    db
      .select({
        id: messages.id,
        threadId: messages.threadId,
        prospectId: messages.prospectId,
        enrollmentId: messages.enrollmentId,
        sentByUserId: messages.sentByUserId,
        direction: messages.direction,
        status: messages.status,
        sentAt: messages.sentAt,
        receivedAt: messages.receivedAt,
        openedAt: messages.openedAt,
        clickedAt: messages.clickedAt,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(eq(messages.workspaceId, workspaceId)),
    db
      .select({
        id: prospectEvents.id,
        prospectId: prospectEvents.prospectId,
        actorUserId: prospectEvents.actorUserId,
        kind: prospectEvents.kind,
        toStage: prospectEvents.toStage,
        payloadJson: prospectEvents.payloadJson,
        createdAt: prospectEvents.createdAt,
      })
      .from(prospectEvents)
      .where(eq(prospectEvents.workspaceId, workspaceId)),
    db
      .select({
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        name: users.name,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      ),
  ]);

  // Index non-deleted prospects
  const nonDeletedProspectById = new Map(allProspects.map((p) => [p.id, p]));

  // Range-filtered subsets
  const rangeProspects = allProspects.filter((p) =>
    isWithinRange(p.createdAt, cutoffMs),
  );
  const rangeProspectById = new Map(rangeProspects.map((p) => [p.id, p]));

  const rangeSentMessages = allMessages.filter(
    (m) =>
      isSentOutbound(m) && isWithinRange(m.sentAt ?? m.createdAt, cutoffMs),
  );
  const rangeInboundMessages = allMessages.filter(
    (m) =>
      m.direction === "INBOUND" &&
      isWithinRange(m.receivedAt ?? m.createdAt, cutoffMs),
  );
  const rangeEnrollments = allEnrollments.filter(
    (e) =>
      nonDeletedProspectById.has(e.prospectId) &&
      isWithinRange(e.enrolledAt ?? e.createdAt, cutoffMs),
  );
  const rangeEvents = allEvents.filter(
    (ev) =>
      nonDeletedProspectById.has(ev.prospectId) &&
      isWithinRange(ev.createdAt, cutoffMs),
  );

  // Totals
  const totalProspects = rangeProspects.length;
  let activePipeline = 0;
  let meetingsBooked = 0;
  let wonDeals = 0;
  const stageCounts = new Map<PipelineStage, number>();
  for (const stage of STAGES) {
    stageCounts.set(stage, 0);
  }

  for (const p of rangeProspects) {
    const stageKey = p.stage as PipelineStage;
    if (stageCounts.has(stageKey)) {
      stageCounts.set(stageKey, (stageCounts.get(stageKey) ?? 0) + 1);
    }
    if (!TERMINAL_STAGES.has(p.stage)) {
      activePipeline += 1;
    }
    if (MEETING_OR_BEYOND_STAGES.has(p.stage)) {
      meetingsBooked += 1;
    }
    if (p.stage === "WON") {
      wonDeals += 1;
    }
  }

  const sentEmails = rangeSentMessages.length;
  let openedEmails = 0;
  let clickedEmails = 0;
  for (const m of rangeSentMessages) {
    if (isOpenedMessage(m)) openedEmails += 1;
    if (isClickedMessage(m)) clickedEmails += 1;
  }

  const repliedProspectIds = new Set<string>();
  for (const m of rangeInboundMessages) {
    if (m.prospectId && nonDeletedProspectById.has(m.prospectId)) {
      repliedProspectIds.add(m.prospectId);
    }
  }
  for (const p of rangeProspects) {
    if (p.stage === "REPLIED") {
      repliedProspectIds.add(p.id);
    }
  }

  const repliedProspects = repliedProspectIds.size;

  const totals = {
    totalProspects,
    activePipeline,
    sentEmails,
    openedEmails,
    clickedEmails,
    repliedProspects,
    meetingsBooked,
    wonDeals,
    openRate: pct(openedEmails, sentEmails),
    replyRate: pct(repliedProspects, sentEmails),
  };

  // Funnel (always 11 canonical stages with clean labels)
  const funnel = STAGES.map((stage) => {
    const count = stageCounts.get(stage) ?? 0;
    return {
      stage,
      label: humanLabel("stage", stage),
      count,
      sharePct: pct(count, totalProspects),
    };
  });

  // Lookup maps for Offer attribution
  const seqToOfferId = new Map<string, string>();
  for (const seq of allSequences) {
    if (seq.offerId) {
      seqToOfferId.set(seq.id, seq.offerId);
    }
  }
  const enrollmentToOfferId = new Map<string, string>();
  const enrollmentToProspectId = new Map<string, string>();
  for (const enr of allEnrollments) {
    const offerId = seqToOfferId.get(enr.sequenceId);
    if (offerId) {
      enrollmentToOfferId.set(enr.id, offerId);
    }
    enrollmentToProspectId.set(enr.id, enr.prospectId);
  }
  const threadById = new Map(allThreads.map((t) => [t.id, t]));

  // By Offer
  const offerStats = new Map<
    string,
    {
      offerId: string;
      offerName: string;
      enrolled: number;
      sent: number;
      opened: number;
      repliedProspectIds: Set<string>;
      meetingProspectIds: Set<string>;
    }
  >();

  for (const off of allOffers) {
    offerStats.set(off.id, {
      offerId: off.id,
      offerName: off.name,
      enrolled: 0,
      sent: 0,
      opened: 0,
      repliedProspectIds: new Set(),
      meetingProspectIds: new Set(),
    });
  }

  for (const enr of rangeEnrollments) {
    const offerId = seqToOfferId.get(enr.sequenceId);
    if (!offerId) continue;
    const stat = offerStats.get(offerId);
    if (!stat) continue;

    stat.enrolled += 1;
    if (enr.status === "REPLIED") {
      stat.repliedProspectIds.add(enr.prospectId);
    }
    const prospect = nonDeletedProspectById.get(enr.prospectId);
    if (prospect && MEETING_OR_BEYOND_STAGES.has(prospect.stage)) {
      stat.meetingProspectIds.add(prospect.id);
    }
  }

  for (const m of rangeSentMessages) {
    const enrId =
      m.enrollmentId ?? threadById.get(m.threadId)?.enrollmentId ?? null;
    if (!enrId) continue;
    const offerId = enrollmentToOfferId.get(enrId);
    if (!offerId) continue;
    const stat = offerStats.get(offerId);
    if (!stat) continue;

    stat.sent += 1;
    if (isOpenedMessage(m)) {
      stat.opened += 1;
    }
  }

  for (const m of rangeInboundMessages) {
    const enrId =
      m.enrollmentId ?? threadById.get(m.threadId)?.enrollmentId ?? null;
    if (!enrId) continue;
    const offerId = enrollmentToOfferId.get(enrId);
    if (!offerId) continue;
    const stat = offerStats.get(offerId);
    if (!stat) continue;

    const pid = m.prospectId ?? enrollmentToProspectId.get(enrId) ?? null;
    if (pid && nonDeletedProspectById.has(pid)) {
      stat.repliedProspectIds.add(pid);
    }
  }

  const byOffer = Array.from(offerStats.values())
    .map((s) => ({
      offerId: s.offerId,
      offerName: s.offerName,
      enrolled: s.enrolled,
      sent: s.sent,
      opened: s.opened,
      replied: s.repliedProspectIds.size,
      meetings: s.meetingProspectIds.size,
      replyRate: pct(s.repliedProspectIds.size, s.sent),
    }))
    .sort(
      (a, b) =>
        b.enrolled - a.enrolled || a.offerName.localeCompare(b.offerName),
    );

  // By Industry
  const industryStats = new Map<
    string,
    {
      industrySlug: string;
      industryLabel: string;
      prospects: number;
      qualified: number;
      sent: number;
      repliedProspectIds: Set<string>;
      meetings: number;
    }
  >();

  function getOrCreateIndustry(slug: string) {
    let stat = industryStats.get(slug);
    if (!stat) {
      stat = {
        industrySlug: slug,
        industryLabel: humanLabel("industry", slug),
        prospects: 0,
        qualified: 0,
        sent: 0,
        repliedProspectIds: new Set(),
        meetings: 0,
      };
      industryStats.set(slug, stat);
    }
    return stat;
  }

  for (const p of rangeProspects) {
    const slug = p.industrySlug?.trim() || "OTHER";
    const stat = getOrCreateIndustry(slug);
    stat.prospects += 1;
    if (QUALIFIED_OR_BEYOND_STAGES.has(p.stage)) {
      stat.qualified += 1;
    }
    if (MEETING_OR_BEYOND_STAGES.has(p.stage)) {
      stat.meetings += 1;
    }
    if (repliedProspectIds.has(p.id)) {
      stat.repliedProspectIds.add(p.id);
    }
  }

  for (const m of rangeSentMessages) {
    if (!m.prospectId) continue;
    const prospect =
      rangeProspectById.get(m.prospectId) ??
      nonDeletedProspectById.get(m.prospectId);
    if (!prospect) continue;
    const slug = prospect.industrySlug?.trim() || "OTHER";
    const stat = getOrCreateIndustry(slug);
    stat.sent += 1;
  }

  for (const m of rangeInboundMessages) {
    if (!m.prospectId) continue;
    const prospect = nonDeletedProspectById.get(m.prospectId);
    if (!prospect) continue;
    const slug = prospect.industrySlug?.trim() || "OTHER";
    const stat = industryStats.get(slug);
    if (stat) {
      stat.repliedProspectIds.add(prospect.id);
    }
  }

  const byIndustry = Array.from(industryStats.values())
    .map((s) => ({
      industrySlug: s.industrySlug,
      industryLabel: s.industryLabel,
      prospects: s.prospects,
      qualified: s.qualified,
      sent: s.sent,
      replied: s.repliedProspectIds.size,
      meetings: s.meetings,
      replyRate: pct(s.repliedProspectIds.size, s.sent),
    }))
    .sort(
      (a, b) =>
        b.prospects - a.prospects ||
        a.industryLabel.localeCompare(b.industryLabel),
    );

  // By Seat
  const seatStats = new Map<
    string,
    {
      userId: string;
      name: string;
      role: string;
      researchedIds: Set<string>;
      qualifiedIds: Set<string>;
      contactedIds: Set<string>;
      handledThreadIds: Set<string>;
      meetingIds: Set<string>;
    }
  >();

  for (const seat of seatRows) {
    seatStats.set(seat.userId, {
      userId: seat.userId,
      name: seat.name,
      role: seat.role,
      researchedIds: new Set(),
      qualifiedIds: new Set(),
      contactedIds: new Set(),
      handledThreadIds: new Set(),
      meetingIds: new Set(),
    });
  }

  // Ownership-based attribution from rangeProspects
  for (const p of rangeProspects) {
    if (!p.ownerUserId) continue;
    const seat = seatStats.get(p.ownerUserId);
    if (!seat) continue;

    if (RESEARCHED_OR_BEYOND_STAGES.has(p.stage)) {
      seat.researchedIds.add(p.id);
    }
    if (QUALIFIED_OR_BEYOND_STAGES.has(p.stage)) {
      seat.qualifiedIds.add(p.id);
    }
    if (CONTACTED_OR_BEYOND_STAGES.has(p.stage)) {
      seat.contactedIds.add(p.id);
    }
    if (MEETING_OR_BEYOND_STAGES.has(p.stage)) {
      seat.meetingIds.add(p.id);
    }
  }

  // Event-based attribution from prospect_events in range
  for (const ev of rangeEvents) {
    if (!ev.actorUserId) continue;
    const seat = seatStats.get(ev.actorUserId);
    if (!seat) continue;

    if (
      ev.kind === "STAGE_CHANGED" ||
      ev.kind === "STAGE_CHANGED_OVERRIDE"
    ) {
      if (ev.toStage === "RESEARCHED") seat.researchedIds.add(ev.prospectId);
      if (ev.toStage === "QUALIFIED") seat.qualifiedIds.add(ev.prospectId);
      if (ev.toStage === "CONTACTED") seat.contactedIds.add(ev.prospectId);
      if (ev.toStage === "MEETING") seat.meetingIds.add(ev.prospectId);
    } else if (ev.kind === "INBOX_REPLY_SENT") {
      let threadId = ev.prospectId;
      if (ev.payloadJson) {
        try {
          const parsed = JSON.parse(ev.payloadJson) as { threadId?: string };
          if (parsed.threadId) {
            threadId = parsed.threadId;
          }
        } catch {
          // ignore malformed payload
        }
      }
      seat.handledThreadIds.add(threadId);
    }
  }

  // Outbound messages sent by seat + inbound threads assigned to seat
  const threadsWithInboundInRange = new Set<string>();
  for (const m of rangeInboundMessages) {
    threadsWithInboundInRange.add(m.threadId);
  }

  for (const m of rangeSentMessages) {
    if (!m.sentByUserId) continue;
    const seat = seatStats.get(m.sentByUserId);
    if (!seat) continue;
    if (m.prospectId && nonDeletedProspectById.has(m.prospectId)) {
      seat.contactedIds.add(m.prospectId);
    }
    if (!m.enrollmentId && threadsWithInboundInRange.has(m.threadId)) {
      seat.handledThreadIds.add(m.threadId);
    }
  }

  for (const threadId of threadsWithInboundInRange) {
    const thread = threadById.get(threadId);
    if (!thread?.assignedUserId) continue;
    const seat = seatStats.get(thread.assignedUserId);
    if (!seat) continue;
    seat.handledThreadIds.add(thread.id);
  }

  const bySeat = Array.from(seatStats.values())
    .map((s) => ({
      userId: s.userId,
      name: s.name,
      role: s.role,
      researched: s.researchedIds.size,
      qualified: s.qualifiedIds.size,
      contacted: s.contactedIds.size,
      repliesHandled: s.handledThreadIds.size,
      meetings: s.meetingIds.size,
    }))
    .sort(
      (a, b) =>
        b.meetings - a.meetings ||
        b.repliesHandled - a.repliesHandled ||
        a.name.localeCompare(b.name),
    );

  return {
    range,
    totals,
    funnel,
    byOffer,
    byIndustry,
    bySeat,
  };
}

export const reportsRoutes = new Hono<AppEnv>();

reportsRoutes.use("*", requireSession);

reportsRoutes.get("/", async (c) => {
  const session = c.get("session");
  const range = parseRangeParam(c.req.query("range"));
  if (!range) {
    return c.json(
      { error: "Invalid range. Must be one of: 7d, 30d, 90d, all" },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const summary = await computeWorkspaceReports(
    db,
    session.workspaceId,
    range,
  );
  return c.json(summary, 200);
});

reportsRoutes.post("/export", async (c) => {
  const session = c.get("session");
  const rawText = await c.req.text();
  let rawJson: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      rawJson = JSON.parse(rawText);
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
  }

  const parsed = exportRequestSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      {
        error: "Invalid export parameters",
        details: parsed.error.flatten().fieldErrors,
      },
      400,
    );
  }

  const { type, range, stage } = parsed.data;
  const db = createDb(c.env.DB);
  const cutoffMs = computeCutoffMs(range);
  let csvContent: string;

  if (type === "prospects") {
    const [prospectRows, memberUsers] = await Promise.all([
      db
        .select({
          businessName: prospects.businessName,
          website: prospects.website,
          industrySlug: prospects.industrySlug,
          companySize: prospects.companySize,
          city: prospects.city,
          region: prospects.region,
          countryCode: prospects.countryCode,
          fit: prospects.fit,
          priority: prospects.priority,
          stage: prospects.stage,
          contactability: prospects.contactability,
          contactName: prospects.contactName,
          contactRole: prospects.contactRole,
          contactEmail: prospects.contactEmail,
          contactPhone: prospects.contactPhone,
          contactQuality: prospects.contactQuality,
          ownerUserId: prospects.ownerUserId,
          createdAt: prospects.createdAt,
        })
        .from(prospects)
        .where(
          and(
            eq(prospects.workspaceId, session.workspaceId),
            isNull(prospects.deletedAt),
          ),
        ),
      db
        .select({
          userId: workspaceMembers.userId,
          name: users.name,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(eq(workspaceMembers.workspaceId, session.workspaceId)),
    ]);

    const ownerNameById = new Map(memberUsers.map((u) => [u.userId, u.name]));

    const filtered = prospectRows.filter((row) => {
      if (!isWithinRange(row.createdAt, cutoffMs)) return false;
      if (stage && row.stage !== stage) return false;
      return true;
    });

    const headers = [
      "Business Name",
      "Website",
      "Industry",
      "Company Size",
      "City",
      "Region",
      "Country",
      "Fit",
      "Priority",
      "Stage",
      "Contactability",
      "Contact Name",
      "Contact Role",
      "Contact Email",
      "Contact Phone",
      "Contact Quality",
      "Owner",
      "Created At",
    ];

    const rows = filtered.map((p) => [
      p.businessName,
      p.website ?? "",
      p.industrySlug ? humanLabel("industry", p.industrySlug) : "",
      humanLabel("companySize", p.companySize),
      p.city ?? "",
      p.region ?? "",
      p.countryCode ?? "",
      humanLabel("fit", p.fit),
      humanLabel("priority", p.priority),
      humanLabel("stage", p.stage),
      humanLabel("contactability", p.contactability),
      p.contactName ?? "",
      p.contactRole ? humanLabel("contactRole", p.contactRole) : "",
      p.contactEmail ?? "",
      p.contactPhone ?? "",
      humanLabel("contactQuality", p.contactQuality),
      p.ownerUserId ? (ownerNameById.get(p.ownerUserId) ?? "") : "",
      p.createdAt,
    ]);

    csvContent = buildCsv(headers, rows);
  } else {
    const summary = await computeWorkspaceReports(
      db,
      session.workspaceId,
      range,
    );

    if (type === "funnel") {
      csvContent = buildCsv(
        ["Stage", "Count", "Share %"],
        summary.funnel.map((f) => [f.label, f.count, f.sharePct]),
      );
    } else if (type === "offers") {
      csvContent = buildCsv(
        [
          "Offer",
          "Enrolled",
          "Sent",
          "Opened",
          "Replied",
          "Meetings",
          "Reply Rate %",
        ],
        summary.byOffer.map((o) => [
          o.offerName,
          o.enrolled,
          o.sent,
          o.opened,
          o.replied,
          o.meetings,
          o.replyRate,
        ]),
      );
    } else {
      csvContent = buildCsv(
        [
          "Name",
          "Role",
          "Researched",
          "Qualified",
          "Contacted",
          "Replies Handled",
          "Meetings",
        ],
        summary.bySeat.map((s) => [
          s.name,
          s.role.charAt(0).toUpperCase() + s.role.slice(1).toLowerCase(),
          s.researched,
          s.qualified,
          s.contacted,
          s.repliesHandled,
          s.meetings,
        ]),
      );
    }
  }

  const exportId = `exp_${randomHex(12)}`;
  const r2Key = `workspaces/${session.workspaceId}/exports/${exportId}.csv`;
  const dateStr = new Date().toISOString().slice(0, 10);
  const filename = `outliaz-${type}-${dateStr}.csv`;

  await putWorkspaceObject(c.env, r2Key, csvContent, {
    httpMetadata: { contentType: "text/csv; charset=utf-8" },
    customMetadata: {
      workspaceId: session.workspaceId,
      exportId,
      exportType: type,
      exportedByUserId: session.userId,
    },
  });

  log("info", "reports.export.created", {
    workspaceId: session.workspaceId,
    exportId,
    type,
    range,
    r2Key,
  });

  return new Response(csvContent, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Export-Id": exportId,
    },
  });
});
