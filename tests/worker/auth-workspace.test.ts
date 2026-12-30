import { env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  businessTypes,
  industries,
  users,
  workspaceCredentials,
  workspaceMembers,
  workspaces,
} from "../../src/db/schema";
import type { Env } from "../../src/server/env";
import { app } from "../../src/server/index";

const TEST_ENCRYPTION_KEY =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const BOOTSTRAP_EMAIL = "founder@outliaz.test";

function makeTestEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    BOOTSTRAP_OWNER_EMAIL: BOOTSTRAP_EMAIL,
    APP_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    MOCK_PROVIDERS: "true",
    ...overrides,
  };
}

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Expected Set-Cookie header");
  }
  const match = setCookie.match(/oos_session=([^;]+)/);
  if (!match) {
    throw new Error(`Expected oos_session cookie in: ${setCookie}`);
  }
  return `oos_session=${match[1]}`;
}

async function resetAuthTables() {
  await applyMigrations(env.DB);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM workspace_credentials"),
    env.DB.prepare("DELETE FROM invitations"),
    env.DB.prepare("DELETE FROM workspace_members"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM accounts"),
    env.DB.prepare("DELETE FROM verifications"),
    env.DB.prepare("DELETE FROM business_types"),
    env.DB.prepare("DELETE FROM industries"),
    env.DB.prepare("DELETE FROM workspaces"),
    env.DB.prepare("DELETE FROM users"),
  ]);
}

async function signInViaMagicLink(
  email: string,
  testEnv: Env,
): Promise<{ cookie: string; verifyRes: Response; verifyJson: any }> {
  const reqRes = await app.fetch(
    new Request("http://localhost/api/auth/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
    testEnv,
  );
  expect(reqRes.status).toBe(200);
  const reqJson = (await reqRes.json()) as { ok: boolean; devToken?: string };
  expect(reqJson.ok).toBe(true);
  expect(reqJson.devToken).toBeTruthy();

  const verifyRes = await app.fetch(
    new Request("http://localhost/api/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: reqJson.devToken }),
    }),
    testEnv,
  );
  const verifyJson = await verifyRes.json();
  const cookie =
    verifyRes.status === 200 ? extractSessionCookie(verifyRes) : "";
  return { cookie, verifyRes, verifyJson };
}

describe("Multi-workspace auth, RBAC, and encrypted credential vault", () => {
  beforeEach(async () => {
    await resetAuthTables();
  });

  it("blocks non-bootstrap emails on empty DB with 403 and creates zero rows", async () => {
    const testEnv = makeTestEnv();
    const res = await app.fetch(
      new Request("http://localhost/api/auth/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "intruder@example.com" }),
      }),
      testEnv,
    );

    expect(res.status).toBe(403);

    const db = createDb(env.DB);
    expect(await db.select().from(users)).toHaveLength(0);
    expect(await db.select().from(workspaces)).toHaveLength(0);
  });

  it("bootstraps owner workspace, seeds 17 industries and 62 business types, and sets HttpOnly cookie", async () => {
    const testEnv = makeTestEnv();
    const { cookie, verifyRes, verifyJson } = await signInViaMagicLink(
      "FOUNDER@outliaz.test",
      testEnv,
    );

    expect(verifyRes.status).toBe(200);
    const setCookieHeader = verifyRes.headers.get("set-cookie") ?? "";
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    expect(cookie).toContain("oos_session=");
    expect(verifyJson.session.role).toBe("OWNER");
    expect(verifyJson.session.email).toBe(BOOTSTRAP_EMAIL);

    const workspaceId = verifyJson.session.workspaceId as string;
    const db = createDb(env.DB);

    const seededIndustries = await db
      .select()
      .from(industries)
      .where(eq(industries.workspaceId, workspaceId));
    const seededTypes = await db
      .select()
      .from(businessTypes)
      .where(eq(businessTypes.workspaceId, workspaceId));

    expect(seededIndustries).toHaveLength(17);
    expect(seededTypes).toHaveLength(62);

    // Uninvited email after bootstrap must return 403
    const uninvitedRes = await app.fetch(
      new Request("http://localhost/api/auth/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "stranger@example.com" }),
      }),
      testEnv,
    );
    expect(uninvitedRes.status).toBe(403);
  });

  it("allows OWNER to invite MEMBER, enforces RBAC on credentials and kill-switch, and encrypts secrets at rest", async () => {
    const testEnv = makeTestEnv();
    const owner = await signInViaMagicLink(BOOTSTRAP_EMAIL, testEnv);
    const workspaceId = owner.verifyJson.session.workspaceId as string;

    // OWNER invites a MEMBER
    const inviteRes = await app.fetch(
      new Request("http://localhost/api/workspace/invitations", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: owner.cookie,
        },
        body: JSON.stringify({
          email: "rep@outliaz.test",
          role: "MEMBER",
        }),
      }),
      testEnv,
    );
    expect(inviteRes.status).toBe(201);

    // Invited MEMBER signs in via magic link
    const member = await signInViaMagicLink("rep@outliaz.test", testEnv);
    expect(member.verifyRes.status).toBe(200);
    expect(member.verifyJson.session.role).toBe("MEMBER");
    expect(member.verifyJson.session.workspaceId).toBe(workspaceId);

    // MEMBER cannot read or write credentials
    const memberPutCred = await app.fetch(
      new Request("http://localhost/api/workspace/credentials", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          cookie: member.cookie,
        },
        body: JSON.stringify({
          kind: "RESEND_API_KEY",
          value: "re_secret_member_attempt_9999",
        }),
      }),
      testEnv,
    );
    expect(memberPutCred.status).toBe(403);

    const memberGetCred = await app.fetch(
      new Request("http://localhost/api/workspace/credentials", {
        headers: { cookie: member.cookie },
      }),
      testEnv,
    );
    expect(memberGetCred.status).toBe(403);

    // OWNER stores encrypted credential
    const secretPlaintext = "re_live_1234567890abcd";
    const ownerPutCred = await app.fetch(
      new Request("http://localhost/api/workspace/credentials", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          cookie: owner.cookie,
        },
        body: JSON.stringify({
          kind: "RESEND_API_KEY",
          value: secretPlaintext,
        }),
      }),
      testEnv,
    );
    expect(ownerPutCred.status).toBe(200);
    const putJson = (await ownerPutCred.json()) as {
      credential: { kind: string; maskedPreview: string; updatedAt: string };
    };
    expect(putJson.credential.kind).toBe("RESEND_API_KEY");
    expect(putJson.credential.maskedPreview).toBe("re_••••••••abcd");
    expect(JSON.stringify(putJson)).not.toContain(secretPlaintext);

    // Raw DB row ciphertext must not contain plaintext
    const db = createDb(env.DB);
    const [rawCred] = await db
      .select()
      .from(workspaceCredentials)
      .where(
        and(
          eq(workspaceCredentials.workspaceId, workspaceId),
          eq(workspaceCredentials.kind, "RESEND_API_KEY"),
        ),
      );
    expect(rawCred).toBeDefined();
    expect(rawCred.ciphertext).not.toContain(secretPlaintext);
    expect(rawCred.maskedPreview).toBe("re_••••••••abcd");

    // OWNER GET /api/workspace/credentials returns only maskedPreview
    const ownerGetCred = await app.fetch(
      new Request("http://localhost/api/workspace/credentials", {
        headers: { cookie: owner.cookie },
      }),
      testEnv,
    );
    expect(ownerGetCred.status).toBe(200);
    const getCredJson = (await ownerGetCred.json()) as {
      credentials: Array<{
        kind: string;
        maskedPreview: string;
        updatedAt: string;
      }>;
    };
    expect(getCredJson.credentials).toHaveLength(1);
    expect(getCredJson.credentials[0].maskedPreview).toBe("re_••••••••abcd");
    expect(JSON.stringify(getCredJson)).not.toContain(secretPlaintext);
    expect(JSON.stringify(getCredJson)).not.toContain(rawCred.ciphertext);

    // MEMBER cannot toggle sendingEnabled kill-switch; OWNER succeeds
    const memberPatchWs = await app.fetch(
      new Request("http://localhost/api/workspace", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: member.cookie,
        },
        body: JSON.stringify({ sendingEnabled: true }),
      }),
      testEnv,
    );
    expect(memberPatchWs.status).toBe(403);

    const ownerPatchWs = await app.fetch(
      new Request("http://localhost/api/workspace", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: owner.cookie,
        },
        body: JSON.stringify({ sendingEnabled: true, dailySendCap: 75 }),
      }),
      testEnv,
    );
    expect(ownerPatchWs.status).toBe(200);
    const wsPatchJson = (await ownerPatchWs.json()) as {
      workspace: { sendingEnabled: boolean; dailySendCap: number };
    };
    expect(wsPatchJson.workspace.sendingEnabled).toBe(true);
    expect(wsPatchJson.workspace.dailySendCap).toBe(75);
  });

  it("enforces workspace membership when switching activeWorkspaceId", async () => {
    const testEnv = makeTestEnv();
    const owner = await signInViaMagicLink(BOOTSTRAP_EMAIL, testEnv);
    const ownerUserId = owner.verifyJson.session.userId as string;

    const db = createDb(env.DB);
    // Create a second workspace the owner belongs to, and a third workspace they do NOT belong to
    await db.insert(workspaces).values([
      { id: "ws_second", name: "Second Agency", slug: "second-agency" },
      { id: "ws_foreign", name: "Foreign Agency", slug: "foreign-agency" },
    ]);
    await db.insert(workspaceMembers).values({
      id: "wm_owner_second",
      workspaceId: "ws_second",
      userId: ownerUserId,
      role: "ADMIN",
      status: "ACTIVE",
    });

    // Switching to foreign workspace must fail with 403
    const forbiddenSwitch = await app.fetch(
      new Request("http://localhost/api/auth/switch-workspace", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: owner.cookie,
        },
        body: JSON.stringify({ workspaceId: "ws_foreign" }),
      }),
      testEnv,
    );
    expect(forbiddenSwitch.status).toBe(403);

    // Switching to ws_second must succeed and update GET /api/auth/me
    const okSwitch = await app.fetch(
      new Request("http://localhost/api/auth/switch-workspace", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: owner.cookie,
        },
        body: JSON.stringify({ workspaceId: "ws_second" }),
      }),
      testEnv,
    );
    expect(okSwitch.status).toBe(200);

    const meRes = await app.fetch(
      new Request("http://localhost/api/auth/me", {
        headers: { cookie: owner.cookie },
      }),
      testEnv,
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      session: { workspaceId: string; role: string };
      workspace: { id: string; name: string };
    };
    expect(meJson.session.workspaceId).toBe("ws_second");
    expect(meJson.session.role).toBe("ADMIN");
    expect(meJson.workspace.id).toBe("ws_second");
    expect(meJson.workspace.name).toBe("Second Agency");
  });

  it("supports credential decryption/deletion, member RBAC guards, logout, single-use tokens, and Google OAuth PKCE start", async () => {
    const testEnv = makeTestEnv({
      GOOGLE_CLIENT_ID: "test-google-client-id",
      GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    });

    const owner = await signInViaMagicLink(BOOTSTRAP_EMAIL, testEnv);
    const workspaceId = owner.verifyJson.session.workspaceId as string;

    // Invite an ADMIN and sign them in
    const inviteRes = await app.fetch(
      new Request("http://localhost/api/workspace/invitations", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({ email: "admin@outliaz.test", role: "ADMIN" }),
      }),
      testEnv,
    );
    expect(inviteRes.status).toBe(201);

    const admin = await signInViaMagicLink("admin@outliaz.test", testEnv);
    expect(admin.verifyRes.status).toBe(200);
    expect(admin.verifyJson.session.role).toBe("ADMIN");

    // GET /api/workspace returns workspace, 2 members, 0 pending invitations
    const wsRes = await app.fetch(
      new Request("http://localhost/api/workspace", {
        headers: { cookie: owner.cookie },
      }),
      testEnv,
    );
    expect(wsRes.status).toBe(200);
    const wsJson = (await wsRes.json()) as {
      workspace: { id: string };
      members: Array<{ id: string; role: string; email: string }>;
      invitations: Array<{ status: string; email: string }>;
    };
    expect(wsJson.workspace.id).toBe(workspaceId);
    expect(wsJson.members).toHaveLength(2);
    expect(wsJson.invitations).toHaveLength(1);
    expect(wsJson.invitations[0].status).toBe("ACCEPTED");

    const ownerMember = wsJson.members.find((m) => m.role === "OWNER")!;
    const adminMember = wsJson.members.find((m) => m.role === "ADMIN")!;

    // ADMIN cannot modify OWNER or promote themselves to OWNER
    const adminTouchOwner = await app.fetch(
      new Request(
        `http://localhost/api/workspace/members/${ownerMember.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: admin.cookie },
          body: JSON.stringify({ role: "MEMBER" }),
        },
      ),
      testEnv,
    );
    expect(adminTouchOwner.status).toBe(403);

    const adminSelfPromote = await app.fetch(
      new Request(
        `http://localhost/api/workspace/members/${adminMember.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: admin.cookie },
          body: JSON.stringify({ role: "OWNER" }),
        },
      ),
      testEnv,
    );
    expect(adminSelfPromote.status).toBe(403);

    // OWNER can update member sender identity
    const updateSender = await app.fetch(
      new Request(
        `http://localhost/api/workspace/members/${adminMember.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: owner.cookie },
          body: JSON.stringify({
            senderName: "Alex Admin",
            senderEmail: "alex@outliaz.test",
          }),
        },
      ),
      testEnv,
    );
    expect(updateSender.status).toBe(200);

    // OWNER stores and deletes credential, and getWorkspaceCredential decrypts it
    const secretVal = "apify_api_secret_value_9988";
    await app.fetch(
      new Request("http://localhost/api/workspace/credentials", {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({ kind: "APIFY_TOKEN", value: secretVal }),
      }),
      testEnv,
    );

    const { getWorkspaceCredential } = await import(
      "../../src/server/crypto/vault"
    );
    const db = createDb(env.DB);
    expect(
      await getWorkspaceCredential(
        db,
        workspaceId,
        "APIFY_TOKEN",
        TEST_ENCRYPTION_KEY,
      ),
    ).toBe(secretVal);

    const delRes = await app.fetch(
      new Request("http://localhost/api/workspace/credentials/APIFY_TOKEN", {
        method: "DELETE",
        headers: { cookie: owner.cookie },
      }),
      testEnv,
    );
    expect(delRes.status).toBe(200);
    expect(
      await getWorkspaceCredential(
        db,
        workspaceId,
        "APIFY_TOKEN",
        TEST_ENCRYPTION_KEY,
      ),
    ).toBeNull();

    // Google OAuth start redirects to Google with PKCE S256 and sets HttpOnly oos_oauth_state cookie
    const googleStart = await app.fetch(
      new Request("http://localhost/api/auth/google/start"),
      testEnv,
    );
    expect(googleStart.status).toBe(302);
    const location = googleStart.headers.get("location") ?? "";
    expect(location).toContain("https://accounts.google.com/o/oauth2/v2/auth");
    expect(location).toContain("code_challenge_method=S256");
    expect(location).not.toContain("access_type=offline");

    const stateParam = new URL(location).searchParams.get("state");
    expect(stateParam).toBeTruthy();
    const startSetCookie = googleStart.headers.get("set-cookie") ?? "";
    expect(startSetCookie).toContain(`oos_oauth_state=${stateParam}`);
    expect(startSetCookie.toLowerCase()).toContain("httponly");

    // /google/callback rejects missing oos_oauth_state cookie with 400
    const missingCookieCb = await app.fetch(
      new Request(
        `http://localhost/api/auth/google/callback?code=fake_code&state=${stateParam}`,
      ),
      testEnv,
    );
    expect(missingCookieCb.status).toBe(400);

    // /google/callback rejects mismatched oos_oauth_state cookie with 400 and clears cookie
    const mismatchedCookieCb = await app.fetch(
      new Request(
        `http://localhost/api/auth/google/callback?code=fake_code&state=${stateParam}`,
        {
          headers: { cookie: "oos_oauth_state=wrong_state_value" },
        },
      ),
      testEnv,
    );
    expect(mismatchedCookieCb.status).toBe(400);
    expect(mismatchedCookieCb.headers.get("set-cookie") ?? "").toContain(
      "oos_oauth_state=;",
    );

    // Magic-link tokens are single-use: re-verifying a consumed token returns 400
    const mlReq = await app.fetch(
      new Request("http://localhost/api/auth/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: BOOTSTRAP_EMAIL }),
      }),
      testEnv,
    );
    const { devToken } = (await mlReq.json()) as { devToken: string };
    const firstVerify = await app.fetch(
      new Request("http://localhost/api/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: devToken }),
      }),
      testEnv,
    );
    expect(firstVerify.status).toBe(200);

    const replayVerify = await app.fetch(
      new Request("http://localhost/api/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: devToken }),
      }),
      testEnv,
    );
    expect(replayVerify.status).toBe(400);

    // Logout revokes session
    const logoutRes = await app.fetch(
      new Request("http://localhost/api/auth/logout", {
        method: "POST",
        headers: { cookie: owner.cookie },
      }),
      testEnv,
    );
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await app.fetch(
      new Request("http://localhost/api/auth/me", {
        headers: { cookie: owner.cookie },
      }),
      testEnv,
    );
    expect(meAfterLogout.status).toBe(401);
  });

  it("sends custom pure-dark HTML and plain-text magic-link email via Resend with configurable sender", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_123" }), { status: 200 }));

    try {
      const testEnv = makeTestEnv({
        MOCK_PROVIDERS: "false",
        SYSTEM_RESEND_API_KEY: "re_test_key_123",
        SYSTEM_FROM_EMAIL: "Outliaz OS <onboarding@resend.dev>",
      });

      const res = await app.fetch(
        new Request("https://outliaz-os.oshomapraiz.workers.dev/api/auth/magic-link", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: BOOTSTRAP_EMAIL }),
        }),
        testEnv,
      );

      expect(res.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe("https://api.resend.com/emails");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer re_test_key_123");

      const payload = JSON.parse(String(init?.body)) as {
        from: string;
        to: string[];
        subject: string;
        html: string;
        text: string;
      };
      expect(payload.from).toBe("Outliaz OS <onboarding@resend.dev>");
      expect(payload.to).toEqual([BOOTSTRAP_EMAIL]);
      expect(payload.subject).toBe("Sign in to Outliaz OS");
      expect(payload.html).toContain("#08080a");
      expect(payload.html).toContain("#111115");
      expect(payload.html).toContain("#ff5028");
      expect(payload.html).toContain(BOOTSTRAP_EMAIL);
      expect(payload.html).toContain("/auth/verify?token=");
      expect(payload.html).not.toContain("{{VERIFY_URL}}");
      expect(payload.text).toContain("/auth/verify?token=");
      expect(payload.text).toContain(BOOTSTRAP_EMAIL);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("escapes HTML special characters in renderMagicLinkEmail", async () => {
    const { renderMagicLinkEmail } = await import("../../src/server/email/templates");
    const rendered = renderMagicLinkEmail({
      verifyUrl: "https://outliaz-os.test/auth/verify?token=abc&foo=bar",
      recipientEmail: "user@example.com",
      workspaceName: "<script>alert('xss')</script> & Co",
      expiresIn: "15 minutes",
      requestedAt: "Dec 29, 2026 · 12:00 UTC",
      appUrl: "https://outliaz-os.test",
    });

    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt; &amp; Co");
    expect(rendered.html).toContain("token=abc&amp;foo=bar");
    expect(rendered.text).toContain("token=abc&foo=bar");
  });

  it("sends invitation emails via Resend, deduplicates pending invites, supports resend/revoke, and tests all integrations", async () => {
    const testEnv = makeTestEnv();
    const owner = await signInViaMagicLink(BOOTSTRAP_EMAIL, testEnv);

    // 1. Save RESEND_API_KEY and RESEND_WEBHOOK_SECRET in workspace vault
    await app.fetch(
      new Request("http://localhost/api/workspace/credentials", {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({
          kind: "RESEND_API_KEY",
          value: "re_live_invite_key_9999",
        }),
      }),
      testEnv,
    );
    await app.fetch(
      new Request("http://localhost/api/workspace/credentials", {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({
          kind: "RESEND_WEBHOOK_SECRET",
          value: "whsec_valid_secret_8888",
        }),
      }),
      testEnv,
    );

    const liveEnv = makeTestEnv({
      MOCK_PROVIDERS: "false",
      SYSTEM_FROM_EMAIL: "Outliaz OS <auth@outliaz.space>",
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url === "https://api.resend.com/emails") {
          return new Response(JSON.stringify({ id: "re_inv_msg_1" }), {
            status: 200,
          });
        }
        if (url === "https://api.resend.com/domains") {
          return new Response(
            JSON.stringify({
              data: [
                {
                  name: "outliaz.space",
                  status: "verified",
                  capabilities: { sending: "enabled", receiving: "enabled" },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      });

    try {
      // 2. Invite teammate -> sends dark HTML email via Resend
      const inv1Res = await app.fetch(
        new Request(
          "https://outliaz-os.oshomapraiz.workers.dev/api/workspace/invitations",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: owner.cookie,
            },
            body: JSON.stringify({
              email: "teammate@outliaz.test",
              role: "ADMIN",
            }),
          },
        ),
        liveEnv,
      );
      expect(inv1Res.status).toBe(201);
      const inv1Json = (await inv1Res.json()) as {
        invitation: { id: string; email: string; role: string };
        emailSent: boolean;
        emailError: string | null;
      };
      expect(inv1Json.emailSent).toBe(true);
      expect(inv1Json.emailError).toBeNull();

      const resendCall = fetchSpy.mock.calls.find(
        ([u]) => String(u) === "https://api.resend.com/emails",
      );
      expect(resendCall).toBeTruthy();
      const emailPayload = JSON.parse(String(resendCall?.[1]?.body)) as {
        from: string;
        to: string[];
        subject: string;
        html: string;
        text: string;
      };
      expect(emailPayload.from).toBe("Outliaz OS <auth@outliaz.space>");
      expect(emailPayload.to).toEqual(["teammate@outliaz.test"]);
      expect(emailPayload.subject).toContain("invited to join");
      expect(emailPayload.html).toContain("Accept invitation");
      expect(emailPayload.html).toContain("/auth/verify?token=");

      // 3. Re-inviting same email while PENDING returns 409 Conflict
      const dupRes = await app.fetch(
        new Request(
          "https://outliaz-os.oshomapraiz.workers.dev/api/workspace/invitations",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: owner.cookie,
            },
            body: JSON.stringify({
              email: "teammate@outliaz.test",
              role: "MEMBER",
            }),
          },
        ),
        liveEnv,
      );
      expect(dupRes.status).toBe(409);

      const wsRes = await app.fetch(
        new Request("http://localhost/api/workspace", {
          headers: { cookie: owner.cookie },
        }),
        liveEnv,
      );
      const wsJson = (await wsRes.json()) as {
        invitations: Array<{
          id: string;
          email: string;
          role: string;
          status: string;
        }>;
      };
      const matching = wsJson.invitations.filter(
        (i) => i.email === "teammate@outliaz.test",
      );
      expect(matching).toHaveLength(1);
      expect(matching[0].role).toBe("ADMIN");
      expect(matching[0].status).toBe("PENDING");

      // 4. Resend pending invitation
      const resendRes = await app.fetch(
        new Request(
          `https://outliaz-os.oshomapraiz.workers.dev/api/workspace/invitations/${inv1Json.invitation.id}/resend`,
          {
            method: "POST",
            headers: { cookie: owner.cookie },
          },
        ),
        liveEnv,
      );
      expect(resendRes.status).toBe(200);
      const resendJson = (await resendRes.json()) as { emailSent: boolean };
      expect(resendJson.emailSent).toBe(true);

      // 5. Revoke pending invitation -> stays in history as REVOKED, cannot be resent, allows re-invite & DELETE
      const revokeRes = await app.fetch(
        new Request(
          `http://localhost/api/workspace/invitations/${inv1Json.invitation.id}/revoke`,
          {
            method: "POST",
            headers: { cookie: owner.cookie },
          },
        ),
        liveEnv,
      );
      expect(revokeRes.status).toBe(200);
      const revokeJson = (await revokeRes.json()) as {
        invitation: { status: string; revokedAt: string | null };
      };
      expect(revokeJson.invitation.status).toBe("REVOKED");
      expect(revokeJson.invitation.revokedAt).toBeTruthy();

      const resendRevoked = await app.fetch(
        new Request(
          `https://outliaz-os.oshomapraiz.workers.dev/api/workspace/invitations/${inv1Json.invitation.id}/resend`,
          {
            method: "POST",
            headers: { cookie: owner.cookie },
          },
        ),
        liveEnv,
      );
      expect(resendRevoked.status).toBe(404);

      const deleteRes = await app.fetch(
        new Request(
          `http://localhost/api/workspace/invitations/${inv1Json.invitation.id}`,
          {
            method: "DELETE",
            headers: { cookie: owner.cookie },
          },
        ),
        liveEnv,
      );
      expect(deleteRes.status).toBe(200);

      // 6. Test all integrations endpoint (OWNER only, no secrets leaked)
      const diagRes = await app.fetch(
        new Request("http://localhost/api/workspace/integrations/test", {
          method: "POST",
          headers: { cookie: owner.cookie },
        }),
        liveEnv,
      );
      expect(diagRes.status).toBe(200);
      const diagText = await diagRes.text();
      expect(diagText).not.toContain("re_live_invite_key_9999");
      expect(diagText).not.toContain("whsec_valid_secret_8888");
      const diagJson = JSON.parse(diagText) as {
        checks: Array<{ id: string; status: string; summary: string }>;
      };
      const byId = Object.fromEntries(diagJson.checks.map((c) => [c.id, c]));
      expect(byId.core_db.status).toBe("ok");
      expect(byId.RESEND_API_KEY.status).toBe("ok");
      expect(byId.RESEND_API_KEY.summary).toContain("outliaz.space");
      expect(byId.RESEND_WEBHOOK_SECRET.status).toBe("ok");
      expect(byId.APIFY_TOKEN.status).toBe("not_configured");
      expect(byId.WEBHOOK_INGEST_SECRET.status).toBe("not_configured");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

