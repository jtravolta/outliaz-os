import { and, eq, gt, isNull, like } from "drizzle-orm";
import type { DrizzleD1 } from "../../db/client";
import {
  accounts,
  invitations,
  sessions,
  users,
  verifications,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import { seedWorkspaceTaxonomy } from "../../db/seed";
import {
  getWorkspaceCredential,
  randomBase64Url,
  randomHex,
  sha256Base64Url,
  sha256Hex,
} from "../crypto/vault";
import { type Env, log } from "../env";
import {
  renderMagicLinkEmail,
  renderWorkspaceInviteEmail,
} from "../email/templates";
import {
  createSessionForUser,
  resolveSessionFromToken,
  type SessionContext,
} from "../middleware/session";

const MAGIC_LINK_TTL_MS = 1000 * 60 * 15; // 15 minutes
const OAUTH_STATE_TTL_MS = 1000 * 60 * 10; // 10 minutes

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

type PendingInviteRow = typeof invitations.$inferSelect;
type UserRow = typeof users.$inferSelect;

type AccessGateResult =
  | { allowed: false; reason: string }
  | { allowed: true; mode: "BOOTSTRAP"; email: string }
  | {
      allowed: true;
      mode: "INVITED";
      email: string;
      pendingInvites: PendingInviteRow[];
    }
  | {
      allowed: true;
      mode: "EXISTING_USER";
      email: string;
      user: UserRow;
      activeWorkspaceIds: string[];
      pendingInvites: PendingInviteRow[];
    };

export async function checkAccessGate(
  db: DrizzleD1,
  env: Env,
  rawEmail: string,
): Promise<AccessGateResult> {
  const email = normalizeEmail(rawEmail);
  const nowIso = new Date().toISOString();

  const existingUsers = await db
    .select({ id: users.id })
    .from(users)
    .limit(1);

  if (existingUsers.length === 0) {
    const bootstrapEmail = env.BOOTSTRAP_OWNER_EMAIL
      ? normalizeEmail(env.BOOTSTRAP_OWNER_EMAIL)
      : null;

    if (!bootstrapEmail || email !== bootstrapEmail) {
      return {
        allowed: false,
        reason: "Registration is restricted to the bootstrap owner.",
      };
    }

    return { allowed: true, mode: "BOOTSTRAP", email };
  }

  const pendingInvites = await db
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.email, email),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, nowIso),
      ),
    );

  const [existingUser] = await db
    .select()
    .from(users)
    .where(eq(users.email, email));

  if (existingUser) {
    const activeMemberships = await db
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, existingUser.id),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      );

    if (activeMemberships.length === 0 && pendingInvites.length === 0) {
      return {
        allowed: false,
        reason: "Your account does not have an active workspace membership.",
      };
    }

    return {
      allowed: true,
      mode: "EXISTING_USER",
      email,
      user: existingUser,
      activeWorkspaceIds: activeMemberships.map((m) => m.workspaceId),
      pendingInvites,
    };
  }

  if (pendingInvites.length > 0) {
    return {
      allowed: true,
      mode: "INVITED",
      email,
      pendingInvites,
    };
  }

  return {
    allowed: false,
    reason: "Invitation required to access this workspace.",
  };
}

async function resolveMagicLinkResendKey(
  db: DrizzleD1,
  env: Env,
  gate: Exclude<AccessGateResult, { allowed: false }>,
): Promise<string | null> {
  if (env.APP_ENCRYPTION_KEY) {
    const candidateWorkspaceId =
      gate.mode === "EXISTING_USER"
        ? gate.activeWorkspaceIds[0] ?? gate.pendingInvites[0]?.workspaceId
        : gate.mode === "INVITED"
          ? gate.pendingInvites[0]?.workspaceId
          : undefined;

    if (candidateWorkspaceId) {
      try {
        const wsKey = await getWorkspaceCredential(
          db,
          candidateWorkspaceId,
          "RESEND_API_KEY",
          env.APP_ENCRYPTION_KEY,
        );
        if (wsKey) {
          return wsKey;
        }
      } catch (err) {
        log("warn", "auth.magic_link.workspace_key_decrypt_failed", {
          workspaceId: candidateWorkspaceId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return env.SYSTEM_RESEND_API_KEY ?? null;
}

export async function requestMagicLink(
  db: DrizzleD1,
  env: Env,
  rawEmail: string,
  origin: string,
): Promise<
  | { ok: false; status: 403 | 502; error: string }
  | { ok: true; devToken?: string }
> {
  const gate = await checkAccessGate(db, env, rawEmail);
  if (!gate.allowed) {
    return { ok: false, status: 403, error: gate.reason };
  }

  const rawToken = randomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS).toISOString();

  await db.insert(verifications).values({
    id: `ver_${randomHex(12)}`,
    identifier: `magic:${gate.email}`,
    value: tokenHash,
    expiresAt,
  });

  if (env.MOCK_PROVIDERS === "true") {
    return { ok: true, devToken: rawToken };
  }

  const resendKey = await resolveMagicLinkResendKey(db, env, gate);
  if (!resendKey) {
    return {
      ok: false,
      status: 502,
      error: "Email provider is not configured for magic-link delivery.",
    };
  }

  const candidateWorkspaceId =
    gate.mode === "EXISTING_USER"
      ? gate.activeWorkspaceIds[0] ?? gate.pendingInvites[0]?.workspaceId
      : gate.mode === "INVITED"
        ? gate.pendingInvites[0]?.workspaceId
        : undefined;

  let workspaceName = "Outliaz OS";
  if (candidateWorkspaceId) {
    const [ws] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, candidateWorkspaceId));
    if (ws?.name) {
      workspaceName = ws.name;
    }
  }

  const appUrl = origin.replace(/\/$/, "");
  const verifyUrl = `${appUrl}/auth/verify?token=${encodeURIComponent(rawToken)}`;
  const emailContent = renderMagicLinkEmail({
    verifyUrl,
    recipientEmail: gate.email,
    workspaceName,
    expiresIn: "15 minutes",
    appUrl,
  });

  const fromAddress =
    env.SYSTEM_FROM_EMAIL?.trim() || "Outliaz OS <auth@outliaz.space>";

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromAddress,
      to: [gate.email],
      subject: emailContent.subject,
      html: emailContent.html,
      text: emailContent.text,
    }),
  });

  if (!res.ok) {
    log("error", "auth.magic_link.send_failed", {
      status: res.status,
      email: gate.email,
    });
    return {
      ok: false,
      status: 502,
      error: "Failed to send magic-link email.",
    };
  }

  return { ok: true };
}

const INVITE_VERIFY_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export interface SendWorkspaceInviteParams {
  workspaceId: string;
  workspaceName: string;
  inviterName: string;
  recipientEmail: string;
  role: "ADMIN" | "MEMBER" | "OWNER";
  origin: string;
}

export async function sendWorkspaceInvitationEmail(
  db: DrizzleD1,
  env: Env,
  params: SendWorkspaceInviteParams,
): Promise<{
  emailSent: boolean;
  emailError?: string;
  providerMessageId?: string;
  devToken?: string;
}> {
  const email = normalizeEmail(params.recipientEmail);
  const rawToken = randomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_VERIFY_TTL_MS).toISOString();

  await db.insert(verifications).values({
    id: `ver_${randomHex(12)}`,
    identifier: `magic:${email}`,
    value: tokenHash,
    expiresAt,
  });

  if (env.MOCK_PROVIDERS === "true") {
    log("info", "workspace.invitation.mock_sent", {
      workspaceId: params.workspaceId,
      email,
      role: params.role,
    });
    return { emailSent: true, devToken: rawToken };
  }

  let resendKey: string | null = null;
  if (env.APP_ENCRYPTION_KEY) {
    try {
      resendKey = await getWorkspaceCredential(
        db,
        params.workspaceId,
        "RESEND_API_KEY",
        env.APP_ENCRYPTION_KEY,
      );
    } catch (err) {
      log("warn", "workspace.invitation.key_decrypt_failed", {
        workspaceId: params.workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (!resendKey) {
    resendKey = env.SYSTEM_RESEND_API_KEY ?? null;
  }

  if (!resendKey) {
    return {
      emailSent: false,
      emailError:
        "RESEND_API_KEY is not configured. Save your Resend API key in Settings -> Integrations, then click Resend.",
    };
  }

  const appUrl = params.origin.replace(/\/$/, "");
  const acceptUrl = `${appUrl}/auth/verify?token=${encodeURIComponent(rawToken)}`;
  const emailContent = renderWorkspaceInviteEmail({
    acceptUrl,
    recipientEmail: email,
    workspaceName: params.workspaceName,
    inviterName: params.inviterName,
    role: params.role,
    expiresIn: "7 days",
    appUrl,
  });

  const fromAddress =
    env.SYSTEM_FROM_EMAIL?.trim() || "Outliaz OS <auth@outliaz.space>";

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromAddress,
        to: [email],
        subject: emailContent.subject,
        html: emailContent.html,
        text: emailContent.text,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      let detail = `Resend returned HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(errBody) as { message?: string };
        if (parsed.message) detail = parsed.message;
      } catch {
        // ignore JSON parse errors
      }
      log("error", "workspace.invitation.send_failed", {
        workspaceId: params.workspaceId,
        email,
        status: res.status,
        detail,
      });
      return { emailSent: false, emailError: detail };
    }

    const data = (await res.json().catch(() => null)) as { id?: string } | null;
    log("info", "workspace.invitation.sent", {
      workspaceId: params.workspaceId,
      email,
      role: params.role,
      providerMessageId: data?.id ?? null,
    });
    return { emailSent: true, providerMessageId: data?.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log("error", "workspace.invitation.send_error", {
      workspaceId: params.workspaceId,
      email,
      error: message,
    });
    return { emailSent: false, emailError: message };
  }
}

export interface ActivateUserParams {
  email: string;
  name?: string | null;
  image?: string | null;
  oauth?: {
    providerId: string;
    accountId: string;
    accessToken?: string | null;
    refreshToken?: string | null;
    idToken?: string | null;
    scope?: string | null;
  };
  ipAddress?: string | null;
  userAgent?: string | null;
}

export async function activateAndCreateSession(
  db: DrizzleD1,
  env: Env,
  params: ActivateUserParams,
): Promise<
  | { ok: false; status: 403; error: string }
  | {
      ok: true;
      token: string;
      sessionId: string;
      expiresAt: number;
      session: SessionContext;
    }
> {
  const gate = await checkAccessGate(db, env, params.email);
  if (!gate.allowed) {
    return { ok: false, status: 403, error: gate.reason };
  }

  const nowIso = new Date().toISOString();
  const displayName =
    params.name?.trim() || gate.email.split("@")[0] || "Workspace User";

  let userId: string;
  let targetWorkspaceId: string;

  if (gate.mode === "BOOTSTRAP") {
    userId = `usr_${randomHex(12)}`;
    const workspaceId = `ws_${randomHex(12)}`;
    const slug = `workspace-${randomHex(4)}`;

    await db.insert(users).values({
      id: userId,
      name: displayName,
      email: gate.email,
      emailVerified: true,
      image: params.image ?? null,
    });

    await db.insert(workspaces).values({
      id: workspaceId,
      name: "Default Workspace",
      slug,
      sendingEnabled: false,
    });

    await db.insert(workspaceMembers).values({
      id: `wm_${randomHex(12)}`,
      workspaceId,
      userId,
      role: "OWNER",
      senderName: displayName,
      senderEmail: gate.email,
      status: "ACTIVE",
    });

    await seedWorkspaceTaxonomy(db, workspaceId);
    targetWorkspaceId = workspaceId;

    log("info", "auth.workspace.bootstrapped", {
      userId,
      workspaceId,
      email: gate.email,
    });
  } else if (gate.mode === "INVITED") {
    userId = `usr_${randomHex(12)}`;

    await db.insert(users).values({
      id: userId,
      name: displayName,
      email: gate.email,
      emailVerified: true,
      image: params.image ?? null,
    });

    for (const inv of gate.pendingInvites) {
      await db
        .insert(workspaceMembers)
        .values({
          id: `wm_${randomHex(12)}`,
          workspaceId: inv.workspaceId,
          userId,
          role: inv.role,
          senderName: displayName,
          senderEmail: gate.email,
          status: "ACTIVE",
        })
        .onConflictDoNothing();

      await db
        .update(invitations)
        .set({ acceptedAt: nowIso })
        .where(eq(invitations.id, inv.id));
    }

    targetWorkspaceId = gate.pendingInvites[0].workspaceId;
  } else {
    userId = gate.user.id;

    if (!gate.user.emailVerified || (params.image && !gate.user.image)) {
      await db
        .update(users)
        .set({
          emailVerified: true,
          image: gate.user.image ?? params.image ?? null,
          updatedAt: nowIso,
        })
        .where(eq(users.id, userId));
    }

    for (const inv of gate.pendingInvites) {
      await db
        .insert(workspaceMembers)
        .values({
          id: `wm_${randomHex(12)}`,
          workspaceId: inv.workspaceId,
          userId,
          role: inv.role,
          senderName: gate.user.name,
          senderEmail: gate.email,
          status: "ACTIVE",
        })
        .onConflictDoUpdate({
          target: [workspaceMembers.workspaceId, workspaceMembers.userId],
          set: { status: "ACTIVE", role: inv.role },
        });

      await db
        .update(invitations)
        .set({ acceptedAt: nowIso })
        .where(eq(invitations.id, inv.id));
    }

    targetWorkspaceId =
      gate.activeWorkspaceIds[0] ?? gate.pendingInvites[0].workspaceId;
  }

  if (params.oauth) {
    await db
      .insert(accounts)
      .values({
        id: `acc_${randomHex(12)}`,
        userId,
        providerId: params.oauth.providerId,
        accountId: params.oauth.accountId,
        accessToken: params.oauth.accessToken ?? null,
        refreshToken: params.oauth.refreshToken ?? null,
        idToken: params.oauth.idToken ?? null,
        scope: params.oauth.scope ?? null,
      })
      .onConflictDoUpdate({
        target: [accounts.providerId, accounts.accountId],
        set: {
          accessToken: params.oauth.accessToken ?? null,
          refreshToken: params.oauth.refreshToken ?? null,
          idToken: params.oauth.idToken ?? null,
          scope: params.oauth.scope ?? null,
          updatedAt: nowIso,
        },
      });
  }

  const created = await createSessionForUser(db, userId, targetWorkspaceId, {
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  const session = await resolveSessionFromToken(db, created.token);
  if (!session) {
    return {
      ok: false,
      status: 403,
      error: "Unable to establish active workspace session.",
    };
  }

  return {
    ok: true,
    token: created.token,
    sessionId: created.sessionId,
    expiresAt: created.expiresAt,
    session,
  };
}

export async function verifyMagicLink(
  db: DrizzleD1,
  env: Env,
  rawToken: string,
  meta?: { ipAddress?: string | null; userAgent?: string | null },
): Promise<
  | { ok: false; status: 400 | 403; error: string }
  | {
      ok: true;
      token: string;
      sessionId: string;
      expiresAt: number;
      session: SessionContext;
    }
> {
  const tokenHash = await sha256Hex(rawToken);

  const [row] = await db
    .select()
    .from(verifications)
    .where(
      and(
        eq(verifications.value, tokenHash),
        like(verifications.identifier, "magic:%"),
      ),
    );

  if (!row) {
    return { ok: false, status: 400, error: "Invalid or expired magic link." };
  }

  // Single-use token: consume immediately
  await db.delete(verifications).where(eq(verifications.id, row.id));

  const expiresMs = Date.parse(row.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
    return { ok: false, status: 400, error: "Magic link has expired." };
  }

  const email = row.identifier.slice("magic:".length);
  return activateAndCreateSession(db, env, {
    email,
    ipAddress: meta?.ipAddress,
    userAgent: meta?.userAgent,
  });
}

export async function startGoogleOAuth(
  db: DrizzleD1,
  env: Env,
  redirectUri: string,
): Promise<
  | { ok: false; status: 503; error: string }
  | { ok: true; authUrl: string; state: string }
> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return {
      ok: false,
      status: 503,
      error: "Google OAuth is not configured.",
    };
  }

  const state = randomHex(24);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();

  await db.insert(verifications).values({
    id: `ver_${randomHex(12)}`,
    identifier: `oauth_google:${state}`,
    value: codeVerifier,
    expiresAt,
  });

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");

  return { ok: true, authUrl: url.toString(), state };
}

export async function handleGoogleOAuthCallback(
  db: DrizzleD1,
  env: Env,
  params: {
    code: string;
    state: string;
    redirectUri: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<
  | { ok: false; status: 400 | 403 | 502 | 503; error: string }
  | {
      ok: true;
      token: string;
      sessionId: string;
      expiresAt: number;
      session: SessionContext;
    }
> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return {
      ok: false,
      status: 503,
      error: "Google OAuth is not configured.",
    };
  }

  const [stateRow] = await db
    .select()
    .from(verifications)
    .where(eq(verifications.identifier, `oauth_google:${params.state}`));

  if (!stateRow) {
    return { ok: false, status: 400, error: "Invalid or expired OAuth state." };
  }

  await db.delete(verifications).where(eq(verifications.id, stateRow.id));

  const expiresMs = Date.parse(stateRow.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
    return { ok: false, status: 400, error: "OAuth state has expired." };
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: params.code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: params.redirectUri,
      grant_type: "authorization_code",
      code_verifier: stateRow.value,
    }),
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      status: 502,
      error: "Failed to exchange Google OAuth code.",
    };
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    scope?: string;
  };

  if (!tokenData.access_token) {
    return {
      ok: false,
      status: 502,
      error: "Google OAuth response did not include an access token.",
    };
  }

  const userInfoRes = await fetch(
    "https://openidconnect.googleapis.com/v1/userinfo",
    {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    },
  );

  if (!userInfoRes.ok) {
    return {
      ok: false,
      status: 502,
      error: "Failed to fetch Google profile.",
    };
  }

  const userInfo = (await userInfoRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };

  if (!userInfo.sub || !userInfo.email || userInfo.email_verified !== true) {
    return {
      ok: false,
      status: 403,
      error: "A verified Google email address is required.",
    };
  }

  return activateAndCreateSession(db, env, {
    email: userInfo.email,
    name: userInfo.name,
    image: userInfo.picture,
    oauth: {
      providerId: "google",
      accountId: userInfo.sub,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token ?? null,
      idToken: tokenData.id_token ?? null,
      scope: tokenData.scope ?? null,
    },
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });
}

export async function revokeSessionByToken(
  db: DrizzleD1,
  rawToken: string,
): Promise<void> {
  const tokenHash = await sha256Hex(rawToken);
  await db.delete(sessions).where(eq(sessions.token, tokenHash));
}
