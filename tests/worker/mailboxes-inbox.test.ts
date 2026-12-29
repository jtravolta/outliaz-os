import { env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  mailboxes,
  messages,
  sessions,
  threads,
  users,
  workspaceDomains,
  workspaceMembers,
  workspaces,
} from "../../src/db/schema";
import { sha256Hex } from "../../src/server/crypto/vault";
import {
  clearMockSentEmails,
  getMockSentEmails,
  registerMockReceivedEmail,
} from "../../src/server/email/resend";
import type { Env } from "../../src/server/env";
import { app } from "../../src/server/index";
import { processResendWebhookEvent } from "../../src/server/routes/webhooks";

const TEST_ENCRYPTION_KEY =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

function makeTestEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    APP_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    TRACKING_SECRET: "test-tracking-secret",
    MOCK_PROVIDERS: "true",
    ...overrides,
  };
}

async function resetDb() {
  await applyMigrations(env.DB);
  clearMockSentEmails();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM webhook_events"),
    env.DB.prepare("DELETE FROM suppressions"),
    env.DB.prepare("DELETE FROM messages"),
    env.DB.prepare("DELETE FROM threads"),
    env.DB.prepare("DELETE FROM enrollments"),
    env.DB.prepare("DELETE FROM mailbox_members"),
    env.DB.prepare("DELETE FROM mailboxes"),
    env.DB.prepare("DELETE FROM workspace_domains"),
    env.DB.prepare("DELETE FROM workspace_members"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM workspaces"),
    env.DB.prepare("DELETE FROM users"),
  ]);
}

async function seedTeamFixture() {
  const db = createDb(env.DB);
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 86400_000).toISOString();
  const verified30dAgo = new Date(Date.now() - 30 * 86400_000).toISOString();

  await db.insert(workspaces).values({
    id: "ws_team",
    name: "Studio Outliaz",
    slug: "studio-outliaz",
    domain: "outliaz.space",
    inboundDomain: "reply.outliaz.space",
    sendingEnabled: true,
    dailySendCap: 200,
    hourlySendCap: 100,
    timezone: "UTC",
    domainVerifiedAt: verified30dAgo,
  });

  await db.insert(workspaceDomains).values([
    {
      id: "dom_space",
      workspaceId: "ws_team",
      domain: "outliaz.space",
      sendingEnabled: true,
      receivingEnabled: true,
      verifiedAt: verified30dAgo,
    },
    {
      id: "dom_io",
      workspaceId: "ws_team",
      domain: "outliaz.io",
      sendingEnabled: true,
      receivingEnabled: true,
      verifiedAt: verified30dAgo,
    },
  ]);

  const membersToSeed = [
    {
      id: "usr_khalid",
      name: "Khalid Yasin",
      email: "khalid@agency.test",
      role: "OWNER" as const,
      token: "tok_khalid",
    },
    {
      id: "usr_maya",
      name: "Maya Chen",
      email: "maya@agency.test",
      role: "MEMBER" as const,
      token: "tok_maya",
    },
    {
      id: "usr_sam",
      name: "Sam Rivera",
      email: "sam@agency.test",
      role: "MEMBER" as const,
      token: "tok_sam",
    },
  ];

  const cookies: Record<string, string> = {};
  for (const m of membersToSeed) {
    await db.insert(users).values({
      id: m.id,
      name: m.name,
      email: m.email,
      emailVerified: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await db.insert(workspaceMembers).values({
      id: `wm_${m.id}`,
      workspaceId: "ws_team",
      userId: m.id,
      role: m.role,
      senderName: m.name,
      senderEmail: `${m.name.split(" ")[0].toLowerCase()}@outliaz.space`,
      status: "ACTIVE",
    });
    await db.insert(sessions).values({
      id: `ses_${m.id}`,
      userId: m.id,
      activeWorkspaceId: "ws_team",
      token: await sha256Hex(m.token),
      expiresAt: expiresIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    cookies[m.id] = `oos_session=${m.token}`;
  }

  return { db, cookies };
}

describe("Multi-Mailbox Team Inbox API, Permissions & Routing", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("supports multiple personal addresses per user, domain validation, default switching, and syncs legacy seat senderEmail", async () => {
    const { db, cookies } = await seedTeamFixture();
    const testEnv = makeTestEnv();

    // Reject unverified domain
    const badDomRes = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          email: "khalid@unverified.evil",
          displayName: "Khalid",
        }),
      }),
      testEnv,
    );
    expect(badDomRes.status).toBe(400);

    // Create first personal address on outliaz.space -> becomes default
    const firstRes = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          email: "khalid@outliaz.space",
          displayName: "Khalid Yasin",
          dailySendCap: 40,
          signatureText: "Best,\nKhalid",
        }),
      }),
      testEnv,
    );
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as {
      mailbox: { id: string; isDefault: boolean; email: string };
    };
    expect(firstJson.mailbox.isDefault).toBe(true);

    // Create second personal address on outliaz.io marked Private
    const secondRes = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          email: "khalid@outliaz.io",
          displayName: "Khalid Direct",
          visibility: "PRIVATE",
          dailySendCap: 25,
          signatureText: "— Khalid (Direct)",
        }),
      }),
      testEnv,
    );
    expect(secondRes.status).toBe(201);
    const secondJson = (await secondRes.json()) as {
      mailbox: { id: string; isDefault: boolean; visibility: string };
    };
    expect(secondJson.mailbox.isDefault).toBe(false);
    expect(secondJson.mailbox.visibility).toBe("PRIVATE");

    // Switch default to second mailbox -> atomically unsets first and syncs workspace_members
    const setDefaultRes = await app.fetch(
      new Request(`http://localhost/api/mailboxes/${secondJson.mailbox.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({ isDefault: true }),
      }),
      testEnv,
    );
    expect(setDefaultRes.status).toBe(200);

    const [firstAfter] = await db
      .select({ isDefault: mailboxes.isDefault })
      .from(mailboxes)
      .where(eq(mailboxes.id, firstJson.mailbox.id));
    expect(firstAfter.isDefault).toBe(false);

    const [memberAfter] = await db
      .select({ senderEmail: workspaceMembers.senderEmail })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, "ws_team"),
          eq(workspaceMembers.userId, "usr_khalid"),
        ),
      );
    expect(memberAfter.senderEmail).toBe("khalid@outliaz.io");
  });

  it("enforces Private mailbox isolation, Shared SELECTED permissions, and non-spoofing on replies", async () => {
    const { cookies } = await seedTeamFixture();
    const testEnv = makeTestEnv();

    // Khalid creates personal Private mailbox + Shared SELECTED mailbox (Khalid + Maya only)
    const privRes = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          email: "khalid-priv@outliaz.io",
          displayName: "Khalid Private",
          visibility: "PRIVATE",
        }),
      }),
      testEnv,
    );
    const privMb = ((await privRes.json()) as { mailbox: { id: string } }).mailbox;

    const sharedRes = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          email: "sales@outliaz.space",
          displayName: "Studio Sales",
          ownership: "SHARED",
          sharedAccessMode: "SELECTED",
          sharedMemberIds: ["usr_khalid", "usr_maya"],
          signatureText: "Studio Sales Team",
        }),
      }),
      testEnv,
    );
    expect(sharedRes.status).toBe(201);
    const sharedMb = ((await sharedRes.json()) as { mailbox: { id: string } }).mailbox;

    // Maya creates her own personal Team-visible mailbox (and cannot create a SHARED mailbox -> 403)
    const mayaSharedAttempt = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({
          email: "team@outliaz.space",
          displayName: "Team",
          ownership: "SHARED",
        }),
      }),
      testEnv,
    );
    expect(mayaSharedAttempt.status).toBe(403);

    const mayaPersonalRes = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({
          email: "maya@outliaz.space",
          displayName: "Maya Chen",
          visibility: "TEAM",
        }),
      }),
      testEnv,
    );
    expect(mayaPersonalRes.status).toBe(201);
    const mayaMb = ((await mayaPersonalRes.json()) as { mailbox: { id: string } }).mailbox;

    // Compose 1 thread on each mailbox
    const composePriv = await app.fetch(
      new Request("http://localhost/api/inbox/compose", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          mailboxId: privMb.id,
          toEmail: "exec@vanguard.test",
          subject: "Confidential deal",
          body: "Private terms attached.",
        }),
      }),
      testEnv,
    );
    expect(composePriv.status).toBe(201);
    const privThread = ((await composePriv.json()) as { thread: { id: string } }).thread;

    const composeSales = await app.fetch(
      new Request("http://localhost/api/inbox/compose", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({
          mailboxId: sharedMb.id,
          toEmail: "buyer@meridian.test",
          subject: "Sales quote",
          body: "Here is your quote.",
        }),
      }),
      testEnv,
    );
    expect(composeSales.status).toBe(201);
    const salesThread = ((await composeSales.json()) as { thread: { id: string; lastMessagePreview: string } }).thread;
    expect(salesThread.lastMessagePreview).toContain("Studio Sales Team");

    const composeMaya = await app.fetch(
      new Request("http://localhost/api/inbox/compose", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({
          mailboxId: mayaMb.id,
          toEmail: "nadia@harbor.test",
          subject: "Harbor follow-up",
          body: "Hi Nadia!",
        }),
      }),
      testEnv,
    );
    expect(composeMaya.status).toBe(201);
    const mayaThread = ((await composeMaya.json()) as { thread: { id: string } }).thread;

    // Maya lists inbox: sees sales@ and maya@, MUST NOT see khalid-priv@
    const mayaInbox = await app.fetch(
      new Request("http://localhost/api/inbox", {
        headers: { cookie: cookies.usr_maya },
      }),
      testEnv,
    );
    const mayaInboxJson = (await mayaInbox.json()) as {
      threads: Array<{ id: string }>;
    };
    const mayaIds = mayaInboxJson.threads.map((t) => t.id);
    expect(mayaIds).toContain(salesThread.id);
    expect(mayaIds).toContain(mayaThread.id);
    expect(mayaIds).not.toContain(privThread.id);

    // Maya attempting direct GET on Khalid's Private thread -> 404
    const mayaGetPriv = await app.fetch(
      new Request(`http://localhost/api/inbox/${privThread.id}`, {
        headers: { cookie: cookies.usr_maya },
      }),
      testEnv,
    );
    expect(mayaGetPriv.status).toBe(404);

    // Sam lists inbox: sees maya@ (Team-visible), MUST NOT see sales@ (SELECTED) or khalid-priv@
    const samInbox = await app.fetch(
      new Request("http://localhost/api/inbox", {
        headers: { cookie: cookies.usr_sam },
      }),
      testEnv,
    );
    const samIds = (
      (await samInbox.json()) as { threads: Array<{ id: string }> }
    ).threads.map((t) => t.id);
    expect(samIds).toContain(mayaThread.id);
    expect(samIds).not.toContain(salesThread.id);
    expect(samIds).not.toContain(privThread.id);

    // Non-spoofing: Khalid can view Maya's Team-visible thread, but gets 403 if trying to send FROM maya@outliaz.space
    const spoofAttempt = await app.fetch(
      new Request(`http://localhost/api/inbox/${mayaThread.id}/reply`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          body: "Trying to spoof Maya",
          mailboxId: mayaMb.id,
        }),
      }),
      testEnv,
    );
    expect(spoofAttempt.status).toBe(403);
  });

  it("enforces per-mailbox daily send cap and paused status, and routes inbound emails by recipient address", async () => {
    const { db, cookies } = await seedTeamFixture();
    const testEnv = makeTestEnv();

    const mbRes = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({
          email: "maya@outliaz.io",
          displayName: "Maya Outreach",
          dailySendCap: 1,
        }),
      }),
      testEnv,
    );
    const mb = ((await mbRes.json()) as { mailbox: { id: string } }).mailbox;

    // Inbound direct email sent to maya@outliaz.io should tag thread & auto-assign Maya
    registerMockReceivedEmail("re_in_direct_mb", {
      id: "re_in_direct_mb",
      from: "Devon Hart <devon@crestline.test>",
      to: ["maya@outliaz.io"],
      subject: "Solar warehouse audit",
      text: "Send over the sample list please.",
      html: null,
      messageId: "<devon-1@crestline.test>",
      inReplyTo: null,
      references: null,
      receivedAt: new Date().toISOString(),
    });

    await processResendWebhookEvent(
      testEnv,
      db,
      "ws_team",
      "svix_mb_direct_1",
      {
        type: "email.received",
        created_at: new Date().toISOString(),
        data: {
          email_id: "re_in_direct_mb",
          from: "devon@crestline.test",
          to: ["maya@outliaz.io"],
          subject: "Solar warehouse audit",
        },
      },
    );

    const [createdThread] = await db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.workspaceId, "ws_team"),
          eq(threads.mailboxId, mb.id),
        ),
      );
    expect(createdThread).toBeDefined();
    expect(createdThread.assignedUserId).toBe("usr_maya");

    const [createdMsg] = await db
      .select()
      .from(messages)
      .where(eq(messages.threadId, createdThread.id));
    expect(createdMsg.mailboxId).toBe(mb.id);

    // First reply consumes dailySendCap = 1
    const firstReply = await app.fetch(
      new Request(`http://localhost/api/inbox/${createdThread.id}/reply`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({ body: "Here is the sample!", mailboxId: mb.id }),
      }),
      testEnv,
    );
    expect(firstReply.status).toBe(201);

    // Second reply hits per-mailbox daily cap -> 409
    const cappedReply = await app.fetch(
      new Request(`http://localhost/api/inbox/${createdThread.id}/reply`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({ body: "One more note", mailboxId: mb.id }),
      }),
      testEnv,
    );
    expect(cappedReply.status).toBe(409);

    // Increase cap and pause mailbox -> paused mailbox returns 409
    await app.fetch(
      new Request(`http://localhost/api/mailboxes/${mb.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({ dailySendCap: 10, status: "PAUSED" }),
      }),
      testEnv,
    );

    const pausedReply = await app.fetch(
      new Request(`http://localhost/api/inbox/${createdThread.id}/reply`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_maya,
        },
        body: JSON.stringify({ body: "Paused check", mailboxId: mb.id }),
      }),
      testEnv,
    );
    expect(pausedReply.status).toBe(409);
  });

  it("unlocks sending via domains/sync, rejects email in inboundDomain, uses clean root-domain Reply-To, auto-promotes default on delete, and strips +tag on inbound match", async () => {
    const { db, cookies } = await seedTeamFixture();
    const testEnv = makeTestEnv();

    // Simulate freshly bootstrapped workspace: domainVerifiedAt = null, invalid legacy inboundDomain = "reply@outliaz.space"
    await db
      .update(workspaces)
      .set({ domainVerifiedAt: null, inboundDomain: "reply@outliaz.space" })
      .where(eq(workspaces.id, "ws_team"));
    await db
      .delete(workspaceDomains)
      .where(eq(workspaceDomains.workspaceId, "ws_team"));

    // PATCH /api/workspace rejects email address in inboundDomain -> 400
    const badPatch = await app.fetch(
      new Request("http://localhost/api/workspace", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({ inboundDomain: "reply@outliaz.space" }),
      }),
      testEnv,
    );
    expect(badPatch.status).toBe(400);

    // Sync from Resend populates workspace_domains AND workspaces.domain_verified_at
    const syncRes = await app.fetch(
      new Request("http://localhost/api/mailboxes/domains/sync", {
        method: "POST",
        headers: { cookie: cookies.usr_khalid },
      }),
      testEnv,
    );
    expect(syncRes.status).toBe(200);

    const [wsAfterSync] = await db
      .select({ domainVerifiedAt: workspaces.domainVerifiedAt })
      .from(workspaces)
      .where(eq(workspaces.id, "ws_team"));
    expect(wsAfterSync.domainVerifiedAt).toBeTruthy();

    // Create 2 personal addresses for Khalid
    const mb1Res = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          email: "first@outliaz.space",
          displayName: "First",
        }),
      }),
      testEnv,
    );
    const mb1 = ((await mb1Res.json()) as { mailbox: { id: string; isDefault: boolean } }).mailbox;
    expect(mb1.isDefault).toBe(true);

    const mb2Res = await app.fetch(
      new Request("http://localhost/api/mailboxes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          email: "judah@outliaz.space",
          displayName: "Xensei",
        }),
      }),
      testEnv,
    );
    const mb2 = ((await mb2Res.json()) as { mailbox: { id: string; isDefault: boolean } }).mailbox;
    expect(mb2.isDefault).toBe(false);

    // Delete default mailbox (mb1) -> mb2 auto-promotes to default
    const delRes = await app.fetch(
      new Request(`http://localhost/api/mailboxes/${mb1.id}`, {
        method: "DELETE",
        headers: { cookie: cookies.usr_khalid },
      }),
      testEnv,
    );
    expect(delRes.status).toBe(200);

    const [mb2After] = await db
      .select({ isDefault: mailboxes.isDefault })
      .from(mailboxes)
      .where(eq(mailboxes.id, mb2.id));
    expect(mb2After.isDefault).toBe(true);

    // Compose from judah@outliaz.space -> succeeds despite legacy invalid inboundDomain,
    // and sets clean Reply-To = "judah@outliaz.space" (NO double-@!)
    const composeRes = await app.fetch(
      new Request("http://localhost/api/inbox/compose", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookies.usr_khalid,
        },
        body: JSON.stringify({
          mailboxId: mb2.id,
          toEmail: "lead@prospect.test",
          subject: "Clean Reply-To check",
          body: "Hello from judah@outliaz.space",
        }),
      }),
      testEnv,
    );
    expect(composeRes.status).toBe(201);
    const sent = getMockSentEmails();
    expect(sent).toHaveLength(1);
    expect(sent[0].replyTo).toBe("judah@outliaz.space");

    // Inbound email to plus-tagged address judah+tag123@outliaz.space still matches judah@outliaz.space mailbox
    registerMockReceivedEmail("re_in_plus_tag", {
      id: "re_in_plus_tag",
      from: "New Lead <newlead@prospect.test>",
      to: ["judah+campaign1@outliaz.space"],
      subject: "Plus tag test",
      text: "Reaching out via tagged address.",
      html: null,
      messageId: "<newlead-1@prospect.test>",
      inReplyTo: null,
      references: null,
      receivedAt: new Date().toISOString(),
    });

    await processResendWebhookEvent(
      testEnv,
      db,
      "ws_team",
      "svix_plus_tag_1",
      {
        type: "email.received",
        created_at: new Date().toISOString(),
        data: {
          email_id: "re_in_plus_tag",
          from: "newlead@prospect.test",
          to: ["judah+campaign1@outliaz.space"],
          subject: "Plus tag test",
        },
      },
    );

    const [matchedThr] = await db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.workspaceId, "ws_team"),
          eq(threads.contactEmailNormalized, "newlead@prospect.test"),
        ),
      );
    expect(matchedThr).toBeDefined();
    expect(matchedThr.mailboxId).toBe(mb2.id);
    expect(matchedThr.assignedUserId).toBe("usr_khalid");
  });
});

