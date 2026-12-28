import { and, eq } from "drizzle-orm";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { createDb, type DrizzleD1 } from "../../db/client";
import {
  sessions,
  users,
  workspaceMembers,
  workspaces,
} from "../../db/schema";
import type { WorkspaceRole } from "../../shared/schemas";
import { randomHex, sha256Hex } from "../crypto/vault";
import type { Env } from "../env";

export const SESSION_COOKIE_NAME = "oos_session";
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

export interface SessionMembership {
  workspaceId: string;
  workspaceName: string;
  role: WorkspaceRole;
}

export interface SessionContext {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  workspaceId: string;
  role: WorkspaceRole;
  senderName: string | null;
  senderEmail: string | null;
  memberships: SessionMembership[];
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    session: SessionContext;
  };
};

export async function createSessionForUser(
  db: DrizzleD1,
  userId: string,
  workspaceId: string,
  meta?: { ipAddress?: string | null; userAgent?: string | null },
): Promise<{ token: string; sessionId: string; expiresAt: number }> {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const sessionId = `ses_${randomHex(16)}`;
  const expiresAt = Date.now() + SESSION_TTL_MS;

  await db.insert(sessions).values({
    id: sessionId,
    userId,
    token: tokenHash,
    expiresAt: new Date(expiresAt).toISOString(),
    activeWorkspaceId: workspaceId,
    ipAddress: meta?.ipAddress ?? null,
    userAgent: meta?.userAgent ?? null,
  });

  return { token, sessionId, expiresAt };
}

export async function resolveSessionFromToken(
  db: DrizzleD1,
  rawToken: string,
): Promise<SessionContext | null> {
  const tokenHash = await sha256Hex(rawToken);

  const [sessionRow] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.token, tokenHash));

  if (!sessionRow) {
    return null;
  }

  const expiresMs = Date.parse(sessionRow.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
    await db.delete(sessions).where(eq(sessions.id, sessionRow.id));
    return null;
  }

  const [userRow] = await db
    .select()
    .from(users)
    .where(eq(users.id, sessionRow.userId));

  if (!userRow) {
    return null;
  }

  const activeMemberships = await db
    .select({
      workspaceId: workspaceMembers.workspaceId,
      workspaceName: workspaces.name,
      role: workspaceMembers.role,
      senderName: workspaceMembers.senderName,
      senderEmail: workspaceMembers.senderEmail,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(
      and(
        eq(workspaceMembers.userId, userRow.id),
        eq(workspaceMembers.status, "ACTIVE"),
      ),
    );

  if (activeMemberships.length === 0) {
    return null;
  }

  let current = activeMemberships.find(
    (m) => m.workspaceId === sessionRow.activeWorkspaceId,
  );

  if (!current) {
    current = activeMemberships[0];
    await db
      .update(sessions)
      .set({
        activeWorkspaceId: current.workspaceId,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(sessions.id, sessionRow.id));
  }

  return {
    sessionId: sessionRow.id,
    userId: userRow.id,
    email: userRow.email,
    name: userRow.name,
    workspaceId: current.workspaceId,
    role: current.role,
    senderName: current.senderName,
    senderEmail: current.senderEmail,
    memberships: activeMemberships.map((m) => ({
      workspaceId: m.workspaceId,
      workspaceName: m.workspaceName,
      role: m.role,
    })),
  };
}

export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const db = createDb(c.env.DB);
  const session = await resolveSessionFromToken(db, token);
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  c.set("session", session);
  await next();
});

export function requireRole(...roles: WorkspaceRole[]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const session = c.get("session");
    if (!session) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (!roles.includes(session.role)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    await next();
  });
}
