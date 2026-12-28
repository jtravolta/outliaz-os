import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { createDb } from "../../db/client";
import { sessions, workspaceMembers, workspaces } from "../../db/schema";
import {
  handleGoogleOAuthCallback,
  requestMagicLink,
  revokeSessionByToken,
  startGoogleOAuth,
  verifyMagicLink,
} from "../auth/service";
import {
  type AppEnv,
  requireSession,
  resolveSessionFromToken,
  SESSION_COOKIE_NAME,
} from "../middleware/session";

const magicLinkRequestSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
});

const magicLinkVerifySchema = z.object({
  token: z.string().trim().min(1, "Verification token is required"),
});

const switchWorkspaceSchema = z.object({
  workspaceId: z.string().trim().min(1, "Workspace ID is required"),
});

function isHttpsRequest(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.post("/magic-link", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = magicLinkRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid request", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const origin = new URL(c.req.url).origin;
  const result = await requestMagicLink(db, c.env, parsed.data.email, origin);

  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }

  return c.json(result, 200);
});

authRoutes.post("/verify", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = magicLinkVerifySchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid request", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const result = await verifyMagicLink(db, c.env, parsed.data.token, {
    ipAddress: c.req.header("cf-connecting-ip") ?? null,
    userAgent: c.req.header("user-agent") ?? null,
  });

  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }

  setCookie(c, SESSION_COOKIE_NAME, result.token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttpsRequest(c.req.url),
    path: "/",
    expires: new Date(result.expiresAt),
  });

  return c.json({ ok: true, session: result.session }, 200);
});

const OAUTH_STATE_COOKIE_NAME = "oos_oauth_state";
const OAUTH_STATE_MAX_AGE_SECONDS = 600;

authRoutes.get("/google/start", async (c) => {
  const db = createDb(c.env.DB);
  const origin = new URL(c.req.url).origin;
  const redirectUri = `${origin}/api/auth/google/callback`;

  const result = await startGoogleOAuth(db, c.env, redirectUri);
  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }

  setCookie(c, OAUTH_STATE_COOKIE_NAME, result.state, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttpsRequest(c.req.url),
    path: "/",
    maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
  });

  return c.redirect(result.authUrl, 302);
});

authRoutes.get("/google/callback", async (c) => {
  const code = c.req.query("code");
  const state = c.req.query("state");
  const cookieState = getCookie(c, OAUTH_STATE_COOKIE_NAME);

  deleteCookie(c, OAUTH_STATE_COOKIE_NAME, { path: "/" });

  if (!code || !state) {
    return c.json({ error: "Missing OAuth code or state parameter." }, 400);
  }

  if (!cookieState || cookieState !== state) {
    return c.json({ error: "Invalid or mismatched OAuth state." }, 400);
  }

  const db = createDb(c.env.DB);
  const origin = new URL(c.req.url).origin;
  const redirectUri = `${origin}/api/auth/google/callback`;

  const result = await handleGoogleOAuthCallback(db, c.env, {
    code,
    state,
    redirectUri,
    ipAddress: c.req.header("cf-connecting-ip") ?? null,
    userAgent: c.req.header("user-agent") ?? null,
  });

  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }

  setCookie(c, SESSION_COOKIE_NAME, result.token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isHttpsRequest(c.req.url),
    path: "/",
    expires: new Date(result.expiresAt),
  });

  return c.redirect("/", 302);
});

authRoutes.get("/me", requireSession, async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const [workspace] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      sendingEnabled: workspaces.sendingEnabled,
      dailySendCap: workspaces.dailySendCap,
      hourlySendCap: workspaces.hourlySendCap,
      domain: workspaces.domain,
      inboundDomain: workspaces.inboundDomain,
      domainVerifiedAt: workspaces.domainVerifiedAt,
      timezone: workspaces.timezone,
      sendWindowStart: workspaces.sendWindowStart,
      sendWindowEnd: workspaces.sendWindowEnd,
    })
    .from(workspaces)
    .where(eq(workspaces.id, session.workspaceId));

  return c.json({ session, workspace: workspace ?? null }, 200);
});

authRoutes.post("/switch-workspace", requireSession, async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = switchWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid request", details: parsed.error.flatten() },
      400,
    );
  }

  const session = c.get("session");
  const targetWorkspaceId = parsed.data.workspaceId;
  const db = createDb(c.env.DB);

  const [membership] = await db
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, session.userId),
        eq(workspaceMembers.workspaceId, targetWorkspaceId),
        eq(workspaceMembers.status, "ACTIVE"),
      ),
    );

  if (!membership) {
    return c.json(
      { error: "You do not have an active membership in that workspace." },
      403,
    );
  }

  await db
    .update(sessions)
    .set({
      activeWorkspaceId: targetWorkspaceId,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(sessions.id, session.sessionId));

  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  const updatedSession = rawToken
    ? await resolveSessionFromToken(db, rawToken)
    : null;

  return c.json({ ok: true, session: updatedSession ?? session }, 200);
});

authRoutes.post("/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (token) {
    const db = createDb(c.env.DB);
    await revokeSessionByToken(db, token);
  }

  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
  return c.json({ ok: true }, 200);
});
