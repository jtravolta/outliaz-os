import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../../db/client";
import {
  invitations,
  users,
  webhookEvents,
  workspaceCredentials,
  workspaceDomains,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import {
  type InvitationStatus,
  inviteCreateSchema,
  workspaceRoleSchema,
  workspaceSettingsUpdateSchema,
} from "../../shared/schemas";
import {
  normalizeEmail,
  sendWorkspaceInvitationEmail,
} from "../auth/service";
import {
  CREDENTIAL_KINDS,
  type CredentialKind,
  encryptSecret,
  getWorkspaceCredential,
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

function deriveInvitationStatus(
  inv: {
    acceptedAt: string | null;
    revokedAt: string | null;
    expiresAt: string;
  },
  nowIso: string,
): InvitationStatus {
  if (inv.acceptedAt) return "ACCEPTED";
  if (inv.revokedAt) return "REVOKED";
  if (inv.expiresAt <= nowIso) return "EXPIRED";
  return "PENDING";
}

function isUniqueConstraintError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth <= 5 && cur != null; depth++) {
    const msg =
      cur instanceof Error
        ? cur.message
        : typeof cur === "object" &&
            "message" in cur &&
            typeof (cur as { message?: unknown }).message === "string"
          ? (cur as { message: string }).message
          : String(cur);
    if (msg.includes("UNIQUE constraint failed")) {
      return true;
    }
    if (typeof cur === "object" && "cause" in cur) {
      cur = (cur as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return false;
}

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

  const invitationRows = await db
    .select({
      id: invitations.id,
      email: invitations.email,
      role: invitations.role,
      expiresAt: invitations.expiresAt,
      acceptedAt: invitations.acceptedAt,
      revokedAt: invitations.revokedAt,
      createdAt: invitations.createdAt,
    })
    .from(invitations)
    .where(eq(invitations.workspaceId, session.workspaceId))
    .orderBy(desc(invitations.createdAt), desc(invitations.id))
    .limit(100);

  const workspaceInvitations = invitationRows.map((row) => ({
    ...row,
    status: deriveInvitationStatus(row, nowIso),
  }));

  return c.json(
    {
      workspace,
      members,
      invitations: workspaceInvitations,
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

    const nowIso = new Date().toISOString();

    // Check for an existing open (unaccepted, unrevoked) invitation for this workspace + email
    const [existingOpen] = await db
      .select({
        id: invitations.id,
        expiresAt: invitations.expiresAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.workspaceId, session.workspaceId),
          eq(invitations.email, email),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );

    if (existingOpen) {
      if (existingOpen.expiresAt > nowIso) {
        return c.json(
          {
            error:
              "An invitation is already pending for this email. Revoke it first to send a new one.",
          },
          409,
        );
      }

      // Expired open row: delete it cleanly before inserting the fresh row so it
      // never collides with invitations_ws_email_open_uidx.
      await db
        .delete(invitations)
        .where(
          and(
            eq(invitations.id, existingOpen.id),
            eq(invitations.workspaceId, session.workspaceId),
          ),
        );
    }

    const id = `inv_${randomHex(12)}`;
    const token = `invtok_${randomHex(24)}`;
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

    try {
      await db.insert(invitations).values({
        id,
        workspaceId: session.workspaceId,
        email,
        role: parsed.data.role,
        token,
        invitedByUserId: session.userId,
        expiresAt,
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return c.json(
          {
            error:
              "An invitation is already pending for this email. Revoke it first to send a new one.",
          },
          409,
        );
      }
      throw err;
    }

    const [created] = await db
      .select({
        id: invitations.id,
        workspaceId: invitations.workspaceId,
        email: invitations.email,
        role: invitations.role,
        token: invitations.token,
        expiresAt: invitations.expiresAt,
        acceptedAt: invitations.acceptedAt,
        revokedAt: invitations.revokedAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(eq(invitations.id, id));

    const [ws] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, session.workspaceId));

    const origin = new URL(c.req.url).origin;
    const delivery = await sendWorkspaceInvitationEmail(db, c.env, {
      workspaceId: session.workspaceId,
      workspaceName: ws?.name || "Outliaz OS",
      inviterName: session.name || session.email,
      recipientEmail: email,
      role: parsed.data.role,
      origin,
    });

    return c.json(
      {
        invitation: created
          ? {
              ...created,
              status: deriveInvitationStatus(created, nowIso),
            }
          : null,
        emailSent: delivery.emailSent,
        emailError: delivery.emailError ?? null,
        ...(delivery.devToken ? { devToken: delivery.devToken } : {}),
      },
      201,
    );
  },
);

workspaceRoutes.post(
  "/invitations/:invitationId/resend",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const invitationId = c.req.param("invitationId");
    const session = c.get("session");
    const db = createDb(c.env.DB);

    const [existing] = await db
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.id, invitationId),
          eq(invitations.workspaceId, session.workspaceId),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );

    if (!existing) {
      return c.json({ error: "Pending invitation not found" }, 404);
    }

    const newExpiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    await db
      .update(invitations)
      .set({ expiresAt: newExpiresAt })
      .where(
        and(
          eq(invitations.id, existing.id),
          eq(invitations.workspaceId, session.workspaceId),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );

    const [ws] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, session.workspaceId));

    const origin = new URL(c.req.url).origin;
    const delivery = await sendWorkspaceInvitationEmail(db, c.env, {
      workspaceId: session.workspaceId,
      workspaceName: ws?.name || "Outliaz OS",
      inviterName: session.name || session.email,
      recipientEmail: existing.email,
      role: existing.role,
      origin,
    });

    return c.json(
      {
        invitation: {
          id: existing.id,
          email: existing.email,
          role: existing.role,
          expiresAt: newExpiresAt,
          acceptedAt: null,
          revokedAt: null,
          createdAt: existing.createdAt,
          status: "PENDING" as const,
        },
        emailSent: delivery.emailSent,
        emailError: delivery.emailError ?? null,
        ...(delivery.devToken ? { devToken: delivery.devToken } : {}),
      },
      200,
    );
  },
);

workspaceRoutes.post(
  "/invitations/:invitationId/revoke",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const invitationId = c.req.param("invitationId");
    const session = c.get("session");
    const db = createDb(c.env.DB);

    const [existing] = await db
      .select({
        id: invitations.id,
        email: invitations.email,
        role: invitations.role,
        expiresAt: invitations.expiresAt,
        acceptedAt: invitations.acceptedAt,
        revokedAt: invitations.revokedAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.id, invitationId),
          eq(invitations.workspaceId, session.workspaceId),
        ),
      );

    if (!existing) {
      return c.json({ error: "Invitation not found" }, 404);
    }

    const nowIso = new Date().toISOString();
    const currentStatus = deriveInvitationStatus(existing, nowIso);

    if (currentStatus === "ACCEPTED") {
      return c.json(
        {
          error:
            "Accepted invitations cannot be revoked. Disable the member instead.",
        },
        409,
      );
    }

    if (currentStatus === "EXPIRED") {
      return c.json({ error: "Invitation has already expired." }, 409);
    }

    if (currentStatus === "REVOKED") {
      return c.json(
        {
          invitation: {
            ...existing,
            status: "REVOKED" as const,
          },
        },
        200,
      );
    }

    await db
      .update(invitations)
      .set({ revokedAt: nowIso })
      .where(
        and(
          eq(invitations.id, invitationId),
          eq(invitations.workspaceId, session.workspaceId),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );

    const [updated] = await db
      .select({
        id: invitations.id,
        email: invitations.email,
        role: invitations.role,
        expiresAt: invitations.expiresAt,
        acceptedAt: invitations.acceptedAt,
        revokedAt: invitations.revokedAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.id, invitationId),
          eq(invitations.workspaceId, session.workspaceId),
        ),
      );

    if (!updated) {
      return c.json({ error: "Invitation not found" }, 404);
    }

    if (updated.acceptedAt) {
      return c.json(
        {
          error:
            "Accepted invitations cannot be revoked. Disable the member instead.",
        },
        409,
      );
    }

    return c.json(
      {
        invitation: {
          ...updated,
          status: deriveInvitationStatus(updated, nowIso),
        },
      },
      200,
    );
  },
);

workspaceRoutes.delete(
  "/invitations/:invitationId",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const invitationId = c.req.param("invitationId");
    const session = c.get("session");
    const db = createDb(c.env.DB);

    const [existing] = await db
      .select({ id: invitations.id })
      .from(invitations)
      .where(
        and(
          eq(invitations.id, invitationId),
          eq(invitations.workspaceId, session.workspaceId),
        ),
      );

    if (!existing) {
      return c.json({ error: "Invitation not found" }, 404);
    }

    await db
      .delete(invitations)
      .where(
        and(
          eq(invitations.id, invitationId),
          eq(invitations.workspaceId, session.workspaceId),
        ),
      );
    return c.json({ ok: true, id: existing.id }, 200);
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

type IntegrationCheckStatus = "ok" | "warn" | "error" | "not_configured";

interface IntegrationCheck {
  id: string;
  label: string;
  status: IntegrationCheckStatus;
  summary: string;
  detail?: string;
}

workspaceRoutes.post(
  "/integrations/test",
  requireRole("OWNER"),
  async (c) => {
    const session = c.get("session");
    const db = createDb(c.env.DB);
    const checks: IntegrationCheck[] = [];
    const mockMode = c.env.MOCK_PROVIDERS === "true";

    // 1. Database & Vault encryption
    const hasEncryptionKey = Boolean(c.env.APP_ENCRYPTION_KEY?.trim());
    const [wsRow] = await db
      .select({
        id: workspaces.id,
        domain: workspaces.domain,
        domainVerifiedAt: workspaces.domainVerifiedAt,
        sendingEnabled: workspaces.sendingEnabled,
      })
      .from(workspaces)
      .where(eq(workspaces.id, session.workspaceId));

    checks.push({
      id: "core_db",
      label: "Cloudflare D1 & Secret Vault",
      status: wsRow && hasEncryptionKey ? "ok" : "error",
      summary:
        wsRow && hasEncryptionKey
          ? "Database reachable and AES-256-GCM encryption key configured"
          : !hasEncryptionKey
            ? "APP_ENCRYPTION_KEY secret is missing on Worker"
            : "Workspace record not found",
    });

    const readKeySafe = async (
      kind: CredentialKind,
    ): Promise<{ value: string | null; decryptError?: string }> => {
      if (!c.env.APP_ENCRYPTION_KEY) {
        return { value: null, decryptError: "APP_ENCRYPTION_KEY missing" };
      }
      try {
        const value = await getWorkspaceCredential(
          db,
          session.workspaceId,
          kind,
          c.env.APP_ENCRYPTION_KEY,
        );
        return { value };
      } catch (err) {
        return {
          value: null,
          decryptError: err instanceof Error ? err.message : String(err),
        };
      }
    };

    // 2. Resend API (live domain + webhook check)
    const resendCred = await readKeySafe("RESEND_API_KEY");
    if (resendCred.decryptError) {
      checks.push({
        id: "RESEND_API_KEY",
        label: "Resend API (Email Sending & Domains)",
        status: "error",
        summary: "Stored Resend API key could not be decrypted",
        detail: resendCred.decryptError,
      });
    } else if (!resendCred.value) {
      checks.push({
        id: "RESEND_API_KEY",
        label: "Resend API (Email Sending & Domains)",
        status: "not_configured",
        summary: "Not configured — save a Resend API key to send emails & invites",
      });
    } else if (mockMode) {
      checks.push({
        id: "RESEND_API_KEY",
        label: "Resend API (Email Sending & Domains)",
        status: "ok",
        summary: "Configured (mock provider mode active)",
      });
    } else {
      try {
        const domRes = await fetch("https://api.resend.com/domains", {
          headers: { Authorization: `Bearer ${resendCred.value}` },
        });
        if (!domRes.ok) {
          checks.push({
            id: "RESEND_API_KEY",
            label: "Resend API (Email Sending & Domains)",
            status: "error",
            summary: `Resend rejected API key (HTTP ${domRes.status})`,
            detail:
              "Use a Resend Full Access key if you also sync domains and read inbound email bodies.",
          });
        } else {
          const domJson = (await domRes.json().catch(() => null)) as {
            data?: Array<{
              name?: string;
              status?: string;
              capabilities?: { sending?: string; receiving?: string };
            }>;
          } | null;
          const allDomains = Array.isArray(domJson?.data) ? domJson.data : [];
          const verified = allDomains.filter(
            (d) => (d.status || "").toLowerCase() === "verified",
          );
          const receiving = verified.filter(
            (d) => (d.capabilities?.receiving || "").toLowerCase() === "enabled",
          );
          checks.push({
            id: "RESEND_API_KEY",
            label: "Resend API (Email Sending & Domains)",
            status: verified.length > 0 ? "ok" : "warn",
            summary:
              verified.length > 0
                ? `Connected · ${verified.length} verified domain${verified.length === 1 ? "" : "s"} (${verified.map((d) => d.name).join(", ")})`
                : "Connected to Resend, but no verified domains yet",
            detail:
              receiving.length > 0
                ? `Inbound receiving enabled on ${receiving.map((d) => d.name).join(", ")}`
                : "Inbound receiving not enabled on any verified domain yet",
          });
        }
      } catch (err) {
        checks.push({
          id: "RESEND_API_KEY",
          label: "Resend API (Email Sending & Domains)",
          status: "error",
          summary: "Network error reaching api.resend.com",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 3. Resend Webhook Secret + recent webhook delivery history
    const whCred = await readKeySafe("RESEND_WEBHOOK_SECRET");
    const [latestWh] = await db
      .select({
        eventType: webhookEvents.eventType,
        status: webhookEvents.status,
        createdAt: webhookEvents.createdAt,
      })
      .from(webhookEvents)
      .where(
        and(
          eq(webhookEvents.workspaceId, session.workspaceId),
          eq(webhookEvents.provider, "RESEND"),
        ),
      )
      .orderBy(desc(webhookEvents.createdAt))
      .limit(1);

    if (whCred.decryptError) {
      checks.push({
        id: "RESEND_WEBHOOK_SECRET",
        label: "Resend Webhooks (Replies & Delivery Status)",
        status: "error",
        summary: "Stored webhook signing secret could not be decrypted",
        detail: whCred.decryptError,
      });
    } else if (!whCred.value) {
      checks.push({
        id: "RESEND_WEBHOOK_SECRET",
        label: "Resend Webhooks (Replies & Delivery Status)",
        status: "not_configured",
        summary: "Not configured — inbound replies and delivery events will be rejected",
      });
    } else if (!whCred.value.startsWith("whsec_")) {
      checks.push({
        id: "RESEND_WEBHOOK_SECRET",
        label: "Resend Webhooks (Replies & Delivery Status)",
        status: "warn",
        summary: "Saved secret does not start with whsec_ — double-check Resend signing secret",
      });
    } else {
      checks.push({
        id: "RESEND_WEBHOOK_SECRET",
        label: "Resend Webhooks (Replies & Delivery Status)",
        status: "ok",
        summary: latestWh
          ? `Verified · last event ${latestWh.eventType} (${latestWh.status})`
          : "Signing secret saved & valid format (waiting for first webhook event)",
        detail: latestWh ? `Last received ${latestWh.createdAt}` : undefined,
      });
    }

    // 4. Apify Token (optional)
    const apifyCred = await readKeySafe("APIFY_TOKEN");
    if (apifyCred.decryptError) {
      checks.push({
        id: "APIFY_TOKEN",
        label: "Apify API (Lead Sourcing)",
        status: "error",
        summary: "Stored Apify token could not be decrypted",
        detail: apifyCred.decryptError,
      });
    } else if (!apifyCred.value) {
      checks.push({
        id: "APIFY_TOKEN",
        label: "Apify API (Lead Sourcing)",
        status: "not_configured",
        summary: "Optional · not configured yet",
      });
    } else if (mockMode) {
      checks.push({
        id: "APIFY_TOKEN",
        label: "Apify API (Lead Sourcing)",
        status: "ok",
        summary: "Configured (mock provider mode active)",
      });
    } else {
      try {
        const apifyRes = await fetch("https://api.apify.com/v2/users/me", {
          headers: { Authorization: `Bearer ${apifyCred.value}` },
        });
        if (!apifyRes.ok) {
          checks.push({
            id: "APIFY_TOKEN",
            label: "Apify API (Lead Sourcing)",
            status: "error",
            summary: `Apify rejected token (HTTP ${apifyRes.status})`,
          });
        } else {
          const apifyJson = (await apifyRes.json().catch(() => null)) as {
            data?: { username?: string };
          } | null;
          checks.push({
            id: "APIFY_TOKEN",
            label: "Apify API (Lead Sourcing)",
            status: "ok",
            summary: apifyJson?.data?.username
              ? `Connected as @${apifyJson.data.username}`
              : "Connected to Apify API",
          });
        }
      } catch (err) {
        checks.push({
          id: "APIFY_TOKEN",
          label: "Apify API (Lead Sourcing)",
          status: "error",
          summary: "Network error reaching api.apify.com",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 5. Lead Ingest Webhook Secret (optional)
    const ingestCred = await readKeySafe("WEBHOOK_INGEST_SECRET");
    if (ingestCred.decryptError) {
      checks.push({
        id: "WEBHOOK_INGEST_SECRET",
        label: "Lead Ingest Webhook (Zapier / Make / n8n)",
        status: "error",
        summary: "Stored ingest secret could not be decrypted",
        detail: ingestCred.decryptError,
      });
    } else if (!ingestCred.value) {
      checks.push({
        id: "WEBHOOK_INGEST_SECRET",
        label: "Lead Ingest Webhook (Zapier / Make / n8n)",
        status: "not_configured",
        summary: "Optional · not configured yet",
      });
    } else {
      checks.push({
        id: "WEBHOOK_INGEST_SECRET",
        label: "Lead Ingest Webhook (Zapier / Make / n8n)",
        status: "ok",
        summary: "HMAC-SHA256 signing secret configured and ready",
      });
    }

    // 6. Cloudflare Sequence Workflows binding
    const hasWorkflow = Boolean(
      c.env.SEQUENCE_WORKFLOW &&
        typeof c.env.SEQUENCE_WORKFLOW.create === "function",
    );
    checks.push({
      id: "sequence_workflow",
      label: "Cloudflare Sequence Workflows",
      status: hasWorkflow ? "ok" : "warn",
      summary: hasWorkflow
        ? "SequenceWorkflow binding active"
        : "SequenceWorkflow binding unavailable in this environment",
    });

    return c.json(
      {
        checkedAt: new Date().toISOString(),
        checks,
      },
      200,
    );
  },
);
