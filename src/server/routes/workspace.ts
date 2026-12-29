import { and, eq, gt, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../../db/client";
import {
  invitations,
  users,
  workspaceCredentials,
  workspaceDomains,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import {
  inviteCreateSchema,
  workspaceRoleSchema,
  workspaceSettingsUpdateSchema,
} from "../../shared/schemas";
import { normalizeEmail } from "../auth/service";
import {
  CREDENTIAL_KINDS,
  type CredentialKind,
  encryptSecret,
  randomHex,
} from "../crypto/vault";
import {
  isValidDomainHostname,
  syncDefaultMailboxFromMemberSeat,
} from "../email/mailboxes";
import {
  type AppEnv,
  requireRole,
  requireSession,
} from "../middleware/session";

const INVITE_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

const optionalDomainField = z
  .string()
  .trim()
  .max(255)
  .refine((val) => val === "" || isValidDomainHostname(val), {
    message:
      "Enter a domain name like outliaz.space (not an email address or URL).",
  })
  .optional()
  .nullable();

const workspacePatchSchema = workspaceSettingsUpdateSchema.extend({
  domain: optionalDomainField,
  inboundDomain: optionalDomainField,
  sendingEnabled: z.boolean().optional(),
  sendWindowStart: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:MM")
    .optional(),
  sendWindowEnd: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:MM")
    .optional(),
  domainVerifiedAt: z.string().trim().max(64).optional().nullable(),
});

const memberPatchSchema = z.object({
  senderName: z.string().trim().max(120).optional().nullable(),
  senderEmail: z.string().trim().email().optional().nullable(),
  role: workspaceRoleSchema.optional(),
  status: z.enum(["ACTIVE", "DISABLED"]).optional(),
});

const credentialKindSchema = z.enum(CREDENTIAL_KINDS);

const credentialPutSchema = z.object({
  kind: credentialKindSchema,
  value: z.string().trim().min(4, "Secret value is required").max(4096),
});

export const workspaceRoutes = new Hono<AppEnv>();

workspaceRoutes.use("*", requireSession);

workspaceRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const nowIso = new Date().toISOString();

  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, session.workspaceId));

  if (!workspace) {
    return c.json({ error: "Workspace not found" }, 404);
  }

  const members = await db
    .select({
      id: workspaceMembers.id,
      userId: workspaceMembers.userId,
      email: users.email,
      name: users.name,
      role: workspaceMembers.role,
      senderName: workspaceMembers.senderName,
      senderEmail: workspaceMembers.senderEmail,
      status: workspaceMembers.status,
      createdAt: workspaceMembers.createdAt,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(workspaceMembers.userId, users.id))
    .where(eq(workspaceMembers.workspaceId, session.workspaceId));

  const pendingInvitations = await db
    .select({
      id: invitations.id,
      email: invitations.email,
      role: invitations.role,
      expiresAt: invitations.expiresAt,
      createdAt: invitations.createdAt,
    })
    .from(invitations)
    .where(
      and(
        eq(invitations.workspaceId, session.workspaceId),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, nowIso),
      ),
    );

  return c.json(
    {
      workspace,
      members,
      invitations: pendingInvitations,
    },
    200,
  );
});

workspaceRoutes.patch("/", requireRole("OWNER", "ADMIN"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = workspacePatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid workspace settings", details: parsed.error.flatten() },
      400,
    );
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);
  const data = parsed.data;

  const updates: Partial<typeof workspaces.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };

  if (data.name !== undefined) updates.name = data.name;
  if (data.domain !== undefined) updates.domain = data.domain || null;
  else if (data.sendingDomain !== undefined) updates.domain = data.sendingDomain || null;
  if (data.inboundDomain !== undefined) updates.inboundDomain = data.inboundDomain || null;
  if (data.sendingEnabled !== undefined) updates.sendingEnabled = data.sendingEnabled;
  if (data.dailySendCap !== undefined) updates.dailySendCap = data.dailySendCap;
  if (data.hourlySendCap !== undefined) updates.hourlySendCap = data.hourlySendCap;
  if (data.timezone !== undefined) updates.timezone = data.timezone;
  if (data.sendWindowStart !== undefined) {
    updates.sendWindowStart = data.sendWindowStart;
  }
  if (data.sendWindowEnd !== undefined) {
    updates.sendWindowEnd = data.sendWindowEnd;
  }
  if (data.domainVerifiedAt !== undefined) {
    updates.domainVerifiedAt = data.domainVerifiedAt;
  }

  await db
    .update(workspaces)
    .set(updates)
    .where(eq(workspaces.id, session.workspaceId));

  if (typeof updates.domain === "string" && updates.domain.trim()) {
    const normalizedDom = updates.domain.trim().toLowerCase();
    await db
      .insert(workspaceDomains)
      .values({
        id: `dom_${randomHex(12)}`,
        workspaceId: session.workspaceId,
        domain: normalizedDom,
        sendingEnabled: true,
        receivingEnabled: Boolean(updates.inboundDomain?.trim()),
        inboundSubdomain: updates.inboundDomain ?? null,
        verifiedAt: updates.domainVerifiedAt ?? null,
      })
      .onConflictDoNothing();
  }

  const [updated] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, session.workspaceId));

  return c.json({ workspace: updated }, 200);
});

workspaceRoutes.post(
  "/invitations",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = inviteCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid invitation payload", details: parsed.error.flatten() },
        400,
      );
    }

    const session = c.get("session");
    const db = createDb(c.env.DB);
    const email = normalizeEmail(parsed.data.email);

    // Check if user is already an active member of this workspace
    const [existingUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));

    if (existingUser) {
      const [existingMember] = await db
        .select({ id: workspaceMembers.id, status: workspaceMembers.status })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, session.workspaceId),
            eq(workspaceMembers.userId, existingUser.id),
          ),
        );

      if (existingMember && existingMember.status === "ACTIVE") {
        return c.json(
          { error: "User is already an active member of this workspace." },
          409,
        );
      }
    }

    const id = `inv_${randomHex(12)}`;
    const token = `invtok_${randomHex(24)}`;
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

    await db.insert(invitations).values({
      id,
      workspaceId: session.workspaceId,
      email,
      role: parsed.data.role,
      token,
      invitedByUserId: session.userId,
      expiresAt,
    });

    const [created] = await db
      .select({
        id: invitations.id,
        workspaceId: invitations.workspaceId,
        email: invitations.email,
        role: invitations.role,
        token: invitations.token,
        expiresAt: invitations.expiresAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(eq(invitations.id, id));

    return c.json({ invitation: created }, 201);
  },
);

workspaceRoutes.patch(
  "/members/:memberId",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const memberId = c.req.param("memberId");
    const body = await c.req.json().catch(() => null);
    const parsed = memberPatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid member update", details: parsed.error.flatten() },
        400,
      );
    }

    const session = c.get("session");
    const db = createDb(c.env.DB);

    const [target] = await db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.id, memberId),
          eq(workspaceMembers.workspaceId, session.workspaceId),
        ),
      );

    if (!target) {
      return c.json({ error: "Member not found" }, 404);
    }

    const touchesOwner =
      target.role === "OWNER" || parsed.data.role === "OWNER";
    if (touchesOwner && session.role !== "OWNER") {
      return c.json(
        { error: "Only workspace owners can modify OWNER roles." },
        403,
      );
    }

    const demotingOrDisablingOwner =
      target.role === "OWNER" &&
      target.status === "ACTIVE" &&
      ((parsed.data.role !== undefined && parsed.data.role !== "OWNER") ||
        parsed.data.status === "DISABLED");

    if (demotingOrDisablingOwner) {
      const activeOwners = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, session.workspaceId),
            eq(workspaceMembers.role, "OWNER"),
            eq(workspaceMembers.status, "ACTIVE"),
          ),
        );

      if (activeOwners.length <= 1) {
        return c.json(
          { error: "Workspace must retain at least one active OWNER." },
          400,
        );
      }
    }

    const updates: Partial<typeof workspaceMembers.$inferInsert> = {};
    if (parsed.data.senderName !== undefined) {
      updates.senderName = parsed.data.senderName;
    }
    if (parsed.data.senderEmail !== undefined) {
      updates.senderEmail = parsed.data.senderEmail;
    }
    if (parsed.data.role !== undefined) {
      updates.role = parsed.data.role;
    }
    if (parsed.data.status !== undefined) {
      updates.status = parsed.data.status;
    }

    if (Object.keys(updates).length > 0) {
      await db
        .update(workspaceMembers)
        .set(updates)
        .where(
          and(
            eq(workspaceMembers.id, memberId),
            eq(workspaceMembers.workspaceId, session.workspaceId),
          ),
        );
    }

    const [updated] = await db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.id, memberId),
          eq(workspaceMembers.workspaceId, session.workspaceId),
        ),
      );

    if (
      updated &&
      (parsed.data.senderEmail !== undefined ||
        parsed.data.senderName !== undefined)
    ) {
      await syncDefaultMailboxFromMemberSeat(db, {
        workspaceId: session.workspaceId,
        userId: updated.userId,
        senderEmail: updated.senderEmail,
        senderName: updated.senderName,
      });
    }

    return c.json({ member: updated }, 200);
  },
);

workspaceRoutes.get("/credentials", requireRole("OWNER"), async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const credentials = await db
    .select({
      kind: workspaceCredentials.kind,
      maskedPreview: workspaceCredentials.maskedPreview,
      updatedAt: workspaceCredentials.updatedAt,
    })
    .from(workspaceCredentials)
    .where(eq(workspaceCredentials.workspaceId, session.workspaceId));

  return c.json({ credentials }, 200);
});

workspaceRoutes.put("/credentials", requireRole("OWNER"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = credentialPutSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid credential payload", details: parsed.error.flatten() },
      400,
    );
  }

  if (!c.env.APP_ENCRYPTION_KEY) {
    return c.json({ error: "Server encryption key is not configured." }, 500);
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);
  const { ciphertext, iv, maskedPreview } = await encryptSecret(
    parsed.data.value,
    c.env.APP_ENCRYPTION_KEY,
  );
  const nowIso = new Date().toISOString();

  await db
    .insert(workspaceCredentials)
    .values({
      id: `cred_${randomHex(12)}`,
      workspaceId: session.workspaceId,
      kind: parsed.data.kind,
      ciphertext,
      iv,
      maskedPreview,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: [workspaceCredentials.workspaceId, workspaceCredentials.kind],
      set: {
        ciphertext,
        iv,
        maskedPreview,
        updatedAt: nowIso,
      },
    });

  return c.json(
    {
      credential: {
        kind: parsed.data.kind,
        maskedPreview,
        updatedAt: nowIso,
      },
    },
    200,
  );
});

workspaceRoutes.delete(
  "/credentials/:kind",
  requireRole("OWNER"),
  async (c) => {
    const rawKind = c.req.param("kind");
    const parsedKind = credentialKindSchema.safeParse(rawKind);
    if (!parsedKind.success) {
      return c.json({ error: "Unsupported credential kind" }, 400);
    }

    const kind: CredentialKind = parsedKind.data;
    const session = c.get("session");
    const db = createDb(c.env.DB);

    await db
      .delete(workspaceCredentials)
      .where(
        and(
          eq(workspaceCredentials.workspaceId, session.workspaceId),
          eq(workspaceCredentials.kind, kind),
        ),
      );

    return c.json({ ok: true, kind }, 200);
  },
);
