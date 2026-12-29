import { and, asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../../db/client";
import {
  mailboxMembers,
  mailboxes,
  threads,
  workspaceDomains,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import { normalizeEmail } from "../auth/service";
import { getWorkspaceCredential, randomHex } from "../crypto/vault";
import {
  canManageMailbox,
  canSendFromMailbox,
  canViewMailbox,
  extractEmailDomain,
  getSentCountsByMailboxToday,
  getStartOfLocalDayIso,
  isAdminOrOwner,
  loadWorkspaceMailboxContext,
  syncMemberSeatFromDefaultMailbox,
  toMailboxSummary,
} from "../email/mailboxes";
import { log } from "../env";
import { type AppEnv, requireRole, requireSession } from "../middleware/session";

const createMailboxSchema = z.object({
  email: z.string().trim().email("Valid email address is required").max(254),
  displayName: z.string().trim().min(1, "Display name is required").max(120),
  ownership: z.enum(["PERSONAL", "SHARED"]).default("PERSONAL"),
  ownerUserId: z.string().trim().min(1).nullable().optional(),
  visibility: z.enum(["TEAM", "PRIVATE"]).default("TEAM"),
  sharedAccessMode: z.enum(["ALL_MEMBERS", "SELECTED"]).default("ALL_MEMBERS"),
  sharedMemberIds: z.array(z.string().trim().min(1)).max(50).optional(),
  dailySendCap: z.number().int().min(1).max(1000).default(40),
  signatureText: z.string().trim().max(2000).nullable().optional(),
  isDefault: z.boolean().optional(),
});

const patchMailboxSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  status: z.enum(["ACTIVE", "PAUSED"]).optional(),
  dailySendCap: z.number().int().min(1).max(1000).optional(),
  signatureText: z.string().trim().max(2000).nullable().optional(),
  visibility: z.enum(["TEAM", "PRIVATE"]).optional(),
  isDefault: z.boolean().optional(),
  ownerUserId: z.string().trim().min(1).nullable().optional(),
  sharedAccessMode: z.enum(["ALL_MEMBERS", "SELECTED"]).optional(),
  sharedMemberIds: z.array(z.string().trim().min(1)).max(50).optional(),
});

interface ResendDomainApiItem {
  id?: string;
  name?: string;
  status?: string;
  capabilities?: {
    sending?: string;
    receiving?: string;
  };
}

export const mailboxRoutes = new Hono<AppEnv>();

mailboxRoutes.use("*", requireSession);

// GET /api/mailboxes
mailboxRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const workspaceId = session.workspaceId;

  const [workspace] = await db
    .select({
      timezone: workspaces.timezone,
      domain: workspaces.domain,
      inboundDomain: workspaces.inboundDomain,
      domainVerifiedAt: workspaces.domainVerifiedAt,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  const [ctx, domainRows, threadRows] = await Promise.all([
    loadWorkspaceMailboxContext(db, workspaceId),
    db
      .select()
      .from(workspaceDomains)
      .where(eq(workspaceDomains.workspaceId, workspaceId))
      .orderBy(asc(workspaceDomains.domain)),
    db
      .select({
        mailboxId: threads.mailboxId,
        unreadCount: threads.unreadCount,
      })
      .from(threads)
      .where(eq(threads.workspaceId, workspaceId)),
  ]);

  const startOfDayIso = getStartOfLocalDayIso(
    new Date(),
    workspace?.timezone ?? "UTC",
  );
  const sentTodayByMailbox = await getSentCountsByMailboxToday(
    db,
    workspaceId,
    startOfDayIso,
  );

  const unreadByMailbox = new Map<string, number>();
  for (const t of threadRows) {
    if (t.mailboxId && t.unreadCount > 0) {
      unreadByMailbox.set(
        t.mailboxId,
        (unreadByMailbox.get(t.mailboxId) ?? 0) + 1,
      );
    }
  }

  const actor = { userId: session.userId, role: session.role };
  const visibleMailboxes = ctx.mailboxes
    .filter((mb) =>
      canViewMailbox(
        mb,
        actor,
        ctx.sharedMemberIdsByMailbox.get(mb.id) ?? new Set(),
      ),
    )
    .sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return a.email.localeCompare(b.email);
    })
    .map((mb) => {
      const summary = toMailboxSummary(mb, ctx);
      const sendSet = ctx.sharedSendMemberIdsByMailbox.get(mb.id) ?? new Set();
      return {
        ...summary,
        sentToday: sentTodayByMailbox.get(mb.id) ?? 0,
        unreadThreadCount: unreadByMailbox.get(mb.id) ?? 0,
        canSend: canSendFromMailbox(mb, actor, sendSet),
        canManage: canManageMailbox(mb, actor),
      };
    });

  // Ensure workspace.domain appears as a fallback domain option if workspace_domains is empty
  const domains =
    domainRows.length > 0
      ? domainRows
      : workspace?.domain?.trim()
        ? [
            {
              id: "ws_primary",
              workspaceId,
              domain: workspace.domain.trim().toLowerCase(),
              resendDomainId: null,
              sendingEnabled: true,
              receivingEnabled: Boolean(workspace.inboundDomain?.trim()),
              inboundSubdomain: workspace.inboundDomain ?? null,
              verifiedAt: workspace.domainVerifiedAt ?? null,
              createdAt: new Date().toISOString(),
            },
          ]
        : [];

  return c.json({ mailboxes: visibleMailboxes, domains }, 200);
});

// POST /api/mailboxes/domains/sync
mailboxRoutes.post("/domains/sync", requireRole("OWNER", "ADMIN"), async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const workspaceId = session.workspaceId;

  const [workspace] = await db
    .select({
      domain: workspaces.domain,
      inboundDomain: workspaces.inboundDomain,
      domainVerifiedAt: workspaces.domainVerifiedAt,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  let fetchedDomains: Array<{
    resendDomainId: string | null;
    domain: string;
    sendingEnabled: boolean;
    receivingEnabled: boolean;
    verifiedAt: string | null;
  }> = [];

  if (c.env.MOCK_PROVIDERS === "true") {
    const primary = workspace?.domain?.trim().toLowerCase() || "agency.com";
    fetchedDomains = [
      {
        resendDomainId: "dom_mock_primary",
        domain: primary,
        sendingEnabled: true,
        receivingEnabled: true,
        verifiedAt: new Date().toISOString(),
      },
    ];
  } else {
    if (!c.env.APP_ENCRYPTION_KEY) {
      return c.json(
        { error: "Credential encryption key is not configured" },
        500,
      );
    }
    const resendKey = await getWorkspaceCredential(
      db,
      workspaceId,
      "RESEND_API_KEY",
      c.env.APP_ENCRYPTION_KEY,
    );
    if (!resendKey) {
      return c.json(
        { error: "Configure Email API key (Resend) in Settings → Integrations first." },
        400,
      );
    }

    const res = await fetch("https://api.resend.com/domains", {
      headers: { Authorization: `Bearer ${resendKey}` },
    });
    if (!res.ok) {
      log("warn", "mailboxes.domains.sync_failed", {
        workspaceId,
        status: res.status,
      });
      return c.json(
        { error: "Unable to fetch domains from Resend. Verify your Email API key." },
        502,
      );
    }

    const body = (await res.json()) as {
      data?: Array<ResendDomainApiItem & { created_at?: string }>;
    };
    const nowIso = new Date().toISOString();
    const parseResendIso = (raw?: string): string => {
      if (!raw) return nowIso;
      const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
      const withTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
        ? normalized
        : `${normalized}Z`;
      const ms = Date.parse(withTz);
      return Number.isNaN(ms) ? nowIso : new Date(ms).toISOString();
    };
    fetchedDomains = (body.data ?? [])
      .filter((d) => typeof d.name === "string" && d.name.trim().length > 0)
      .filter((d) => d.status === "verified")
      .map((d) => ({
        resendDomainId: d.id ?? null,
        domain: d.name!.trim().toLowerCase(),
        sendingEnabled: d.capabilities?.sending !== "disabled",
        receivingEnabled: d.capabilities?.receiving === "enabled",
        verifiedAt: parseResendIso(d.created_at),
      }));
  }

  for (const item of fetchedDomains) {
    const [existing] = await db
      .select({ id: workspaceDomains.id })
      .from(workspaceDomains)
      .where(
        and(
          eq(workspaceDomains.workspaceId, workspaceId),
          eq(workspaceDomains.domain, item.domain),
        ),
      );

    if (existing) {
      await db
        .update(workspaceDomains)
        .set({
          resendDomainId: item.resendDomainId,
          sendingEnabled: item.sendingEnabled,
          receivingEnabled: item.receivingEnabled,
          verifiedAt: item.verifiedAt,
        })
        .where(eq(workspaceDomains.id, existing.id));
    } else {
      await db.insert(workspaceDomains).values({
        id: `dom_${randomHex(12)}`,
        workspaceId,
        domain: item.domain,
        resendDomainId: item.resendDomainId,
        sendingEnabled: item.sendingEnabled,
        receivingEnabled: item.receivingEnabled,
        inboundSubdomain: null,
        verifiedAt: item.verifiedAt,
      });
    }
  }

  // Ensure workspaces.domain_verified_at (and primary domain if unset) is populated
  // so sending unlocks immediately once a verified Resend domain is synced.
  const firstVerified = fetchedDomains.find(
    (d) => d.sendingEnabled && d.verifiedAt,
  );
  if (firstVerified) {
    const wsUpdates: Partial<typeof workspaces.$inferInsert> = {};
    if (!workspace?.domain?.trim()) {
      wsUpdates.domain = firstVerified.domain;
    }
    if (!workspace?.domainVerifiedAt) {
      wsUpdates.domainVerifiedAt = firstVerified.verifiedAt;
    }
    if (Object.keys(wsUpdates).length > 0) {
      wsUpdates.updatedAt = new Date().toISOString();
      await db
        .update(workspaces)
        .set(wsUpdates)
        .where(eq(workspaces.id, workspaceId));
    }
  }

  const domains = await db
    .select()
    .from(workspaceDomains)
    .where(eq(workspaceDomains.workspaceId, workspaceId))
    .orderBy(asc(workspaceDomains.domain));

  return c.json({ domains, syncedCount: fetchedDomains.length }, 200);
});

// POST /api/mailboxes
mailboxRoutes.post("/", async (c) => {
  const session = c.get("session");
  const workspaceId = session.workspaceId;

  let rawJson: unknown;
  try {
    rawJson = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = createMailboxSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const data = parsed.data;
  const admin = isAdminOrOwner(session.role);

  if (data.ownership === "SHARED" && !admin) {
    return c.json(
      { error: "Only workspace owners or admins can create shared mailboxes." },
      403,
    );
  }

  const ownerUserId =
    data.ownership === "PERSONAL"
      ? admin && data.ownerUserId
        ? data.ownerUserId
        : session.userId
      : null;

  if (
    data.ownership === "PERSONAL" &&
    ownerUserId !== session.userId &&
    !admin
  ) {
    return c.json(
      { error: "You can only create personal addresses for your own seat." },
      403,
    );
  }

  const db = createDb(c.env.DB);

  // Verify target owner is an active workspace member
  if (ownerUserId) {
    const [member] = await db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, ownerUserId),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      );
    if (!member) {
      return c.json(
        { error: "Owner must be an active member of this workspace." },
        400,
      );
    }
  }

  const emailNormalized = normalizeEmail(data.email);
  const emailDomain = extractEmailDomain(emailNormalized);

  // Validate against verified workspace domains when domains are configured
  const [ws] = await db
    .select({ domain: workspaces.domain })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  const domainRows = await db
    .select()
    .from(workspaceDomains)
    .where(eq(workspaceDomains.workspaceId, workspaceId));

  const allowedDomains = new Set<string>(
    domainRows.map((d) => d.domain.trim().toLowerCase()),
  );
  if (ws?.domain?.trim()) {
    allowedDomains.add(ws.domain.trim().toLowerCase());
  }

  if (allowedDomains.size > 0 && !allowedDomains.has(emailDomain)) {
    return c.json(
      {
        error: `Domain "${emailDomain}" is not a verified sending domain for this workspace.`,
      },
      400,
    );
  }

  const [duplicate] = await db
    .select({ id: mailboxes.id })
    .from(mailboxes)
    .where(
      and(
        eq(mailboxes.workspaceId, workspaceId),
        eq(mailboxes.emailNormalized, emailNormalized),
      ),
    );
  if (duplicate) {
    return c.json(
      { error: `${emailNormalized} is already configured in this workspace.` },
      409,
    );
  }

  const matchedDomain = domainRows.find(
    (d) => d.domain.trim().toLowerCase() === emailDomain,
  );

  // Determine default flag for personal mailboxes
  let isDefault = false;
  if (data.ownership === "PERSONAL" && ownerUserId) {
    const existingOwned = await db
      .select({ id: mailboxes.id, isDefault: mailboxes.isDefault })
      .from(mailboxes)
      .where(
        and(
          eq(mailboxes.workspaceId, workspaceId),
          eq(mailboxes.ownership, "PERSONAL"),
          eq(mailboxes.ownerUserId, ownerUserId),
        ),
      );
    isDefault = data.isDefault ?? !existingOwned.some((m) => m.isDefault);
    if (isDefault) {
      await db
        .update(mailboxes)
        .set({ isDefault: false })
        .where(
          and(
            eq(mailboxes.workspaceId, workspaceId),
            eq(mailboxes.ownership, "PERSONAL"),
            eq(mailboxes.ownerUserId, ownerUserId),
          ),
        );
    }
  }

  const mailboxId = `mb_${randomHex(12)}`;
  const nowIso = new Date().toISOString();
  const visibility =
    data.ownership === "PERSONAL" ? data.visibility : ("TEAM" as const);
  const sharedAccessMode =
    data.ownership === "SHARED" ? data.sharedAccessMode : ("ALL_MEMBERS" as const);

  await db.insert(mailboxes).values({
    id: mailboxId,
    workspaceId,
    domainId: matchedDomain?.id ?? null,
    email: data.email.trim(),
    emailNormalized,
    displayName: data.displayName,
    ownership: data.ownership,
    ownerUserId,
    visibility,
    sharedAccessMode,
    isDefault,
    status: "ACTIVE",
    dailySendCap: data.dailySendCap,
    signatureText: data.signatureText ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  if (
    data.ownership === "SHARED" &&
    sharedAccessMode === "SELECTED" &&
    data.sharedMemberIds &&
    data.sharedMemberIds.length > 0
  ) {
    const activeMembers = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.status, "ACTIVE"),
          inArray(workspaceMembers.userId, data.sharedMemberIds),
        ),
      );
    for (const m of activeMembers) {
      await db
        .insert(mailboxMembers)
        .values({
          mailboxId,
          workspaceId,
          userId: m.userId,
          canSend: true,
        })
        .onConflictDoNothing();
    }
  }

  if (data.ownership === "PERSONAL" && ownerUserId && isDefault) {
    await syncMemberSeatFromDefaultMailbox(
      db,
      workspaceId,
      ownerUserId,
      data.displayName,
      data.email.trim(),
    );
  }

  const ctx = await loadWorkspaceMailboxContext(db, workspaceId);
  const created = ctx.mailboxById.get(mailboxId)!;
  const actor = { userId: session.userId, role: session.role };
  const sendSet = ctx.sharedSendMemberIdsByMailbox.get(mailboxId) ?? new Set();

  return c.json(
    {
      mailbox: {
        ...toMailboxSummary(created, ctx),
        sentToday: 0,
        unreadThreadCount: 0,
        canSend: canSendFromMailbox(created, actor, sendSet),
        canManage: canManageMailbox(created, actor),
      },
    },
    201,
  );
});

// PATCH /api/mailboxes/:mailboxId
mailboxRoutes.patch("/:mailboxId", async (c) => {
  const session = c.get("session");
  const workspaceId = session.workspaceId;
  const mailboxId = c.req.param("mailboxId");

  let rawJson: unknown;
  try {
    rawJson = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = patchMailboxSchema.safeParse(rawJson);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const [target] = await db
    .select()
    .from(mailboxes)
    .where(
      and(eq(mailboxes.id, mailboxId), eq(mailboxes.workspaceId, workspaceId)),
    );

  if (!target) {
    return c.json({ error: "Mailbox not found" }, 404);
  }

  const actor = { userId: session.userId, role: session.role };
  if (!canManageMailbox(target, actor)) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const data = parsed.data;
  const nowIso = new Date().toISOString();
  const updates: Partial<typeof mailboxes.$inferInsert> = {
    updatedAt: nowIso,
  };

  if (data.displayName !== undefined) updates.displayName = data.displayName;
  if (data.status !== undefined) updates.status = data.status;
  if (data.dailySendCap !== undefined) updates.dailySendCap = data.dailySendCap;
  if (data.signatureText !== undefined) {
    updates.signatureText = data.signatureText;
  }

  let effectiveOwnerId = target.ownerUserId;
  if (
    target.ownership === "PERSONAL" &&
    data.ownerUserId !== undefined &&
    data.ownerUserId !== target.ownerUserId
  ) {
    if (!isAdminOrOwner(session.role)) {
      return c.json({ error: "Only owners or admins can reassign mailbox owner" }, 403);
    }
    if (data.ownerUserId) {
      const [member] = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, data.ownerUserId),
            eq(workspaceMembers.status, "ACTIVE"),
          ),
        );
      if (!member) {
        return c.json({ error: "Target owner must be an active workspace member" }, 400);
      }
    }
    updates.ownerUserId = data.ownerUserId;
    effectiveOwnerId = data.ownerUserId;
  }

  if (target.ownership === "PERSONAL" && data.visibility !== undefined) {
    updates.visibility = data.visibility;
  }

  if (target.ownership === "PERSONAL" && data.isDefault === true && effectiveOwnerId) {
    await db
      .update(mailboxes)
      .set({ isDefault: false, updatedAt: nowIso })
      .where(
        and(
          eq(mailboxes.workspaceId, workspaceId),
          eq(mailboxes.ownership, "PERSONAL"),
          eq(mailboxes.ownerUserId, effectiveOwnerId),
        ),
      );
    updates.isDefault = true;
  }

  if (target.ownership === "SHARED" && data.sharedAccessMode !== undefined) {
    updates.sharedAccessMode = data.sharedAccessMode;
  }

  await db
    .update(mailboxes)
    .set(updates)
    .where(
      and(eq(mailboxes.id, mailboxId), eq(mailboxes.workspaceId, workspaceId)),
    );

  if (target.ownership === "SHARED" && data.sharedMemberIds !== undefined) {
    await db
      .delete(mailboxMembers)
      .where(
        and(
          eq(mailboxMembers.mailboxId, mailboxId),
          eq(mailboxMembers.workspaceId, workspaceId),
        ),
      );
    if (data.sharedMemberIds.length > 0) {
      const activeMembers = await db
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.status, "ACTIVE"),
            inArray(workspaceMembers.userId, data.sharedMemberIds),
          ),
        );
      for (const m of activeMembers) {
        await db
          .insert(mailboxMembers)
          .values({
            mailboxId,
            workspaceId,
            userId: m.userId,
            canSend: true,
          })
          .onConflictDoNothing();
      }
    }
  }

  const nextDefault = updates.isDefault ?? target.isDefault;
  const nextDisplayName = updates.displayName ?? target.displayName;
  if (target.ownership === "PERSONAL" && effectiveOwnerId && nextDefault) {
    await syncMemberSeatFromDefaultMailbox(
      db,
      workspaceId,
      effectiveOwnerId,
      nextDisplayName,
      target.email,
    );
  }

  const [ws] = await db
    .select({ timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const ctx = await loadWorkspaceMailboxContext(db, workspaceId);
  const updated = ctx.mailboxById.get(mailboxId)!;
  const sentMap = await getSentCountsByMailboxToday(
    db,
    workspaceId,
    getStartOfLocalDayIso(new Date(), ws?.timezone ?? "UTC"),
  );
  const sendSet = ctx.sharedSendMemberIdsByMailbox.get(mailboxId) ?? new Set();

  return c.json(
    {
      mailbox: {
        ...toMailboxSummary(updated, ctx),
        sentToday: sentMap.get(mailboxId) ?? 0,
        canSend: canSendFromMailbox(updated, actor, sendSet),
        canManage: canManageMailbox(updated, actor),
      },
    },
    200,
  );
});

// DELETE /api/mailboxes/:mailboxId
mailboxRoutes.delete("/:mailboxId", async (c) => {
  const session = c.get("session");
  const workspaceId = session.workspaceId;
  const mailboxId = c.req.param("mailboxId");
  const db = createDb(c.env.DB);

  const [target] = await db
    .select()
    .from(mailboxes)
    .where(
      and(eq(mailboxes.id, mailboxId), eq(mailboxes.workspaceId, workspaceId)),
    );

  if (!target) {
    return c.json({ error: "Mailbox not found" }, 404);
  }

  const actor = { userId: session.userId, role: session.role };
  if (!canManageMailbox(target, actor)) {
    return c.json({ error: "Forbidden" }, 403);
  }

  await db
    .delete(mailboxes)
    .where(
      and(eq(mailboxes.id, mailboxId), eq(mailboxes.workspaceId, workspaceId)),
    );

  if (
    target.ownership === "PERSONAL" &&
    target.isDefault &&
    target.ownerUserId
  ) {
    const [replacement] = await db
      .select()
      .from(mailboxes)
      .where(
        and(
          eq(mailboxes.workspaceId, workspaceId),
          eq(mailboxes.ownership, "PERSONAL"),
          eq(mailboxes.ownerUserId, target.ownerUserId),
        ),
      )
      .orderBy(asc(mailboxes.createdAt));

    if (replacement) {
      await db
        .update(mailboxes)
        .set({ isDefault: true, updatedAt: new Date().toISOString() })
        .where(eq(mailboxes.id, replacement.id));
      await syncMemberSeatFromDefaultMailbox(
        db,
        workspaceId,
        target.ownerUserId,
        replacement.displayName,
        replacement.email,
      );
    }
  }

  return c.json({ ok: true, id: mailboxId }, 200);
});
