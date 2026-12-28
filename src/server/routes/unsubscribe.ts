import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../../db/client";
import {
  prospectEvents,
  prospects,
  suppressions,
  workspaces,
} from "../../db/schema";
import { normalizeEmail } from "../auth/service";
import { randomHex } from "../crypto/vault";
import {
  escapeHtml,
  resolveTrackingSecret,
  verifyUnsubscribeToken,
} from "../email/resend";
import { type Env, log } from "../env";
import { stopActiveEnrollmentsForProspect } from "../services/enrollments-stop";

function renderDarkPage(opts: {
  title: string;
  heading: string;
  bodyHtml: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.title)}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: #08090B;
      color: #F2F4F8;
      font-family: -apple-system, BlinkMacSystemFont, "IBM Plex Sans", "Segoe UI", sans-serif;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #101216;
      border: 1px solid #1D2129;
      border-radius: 10px;
      padding: 28px;
    }
    h1 {
      margin: 0 0 12px;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    p {
      margin: 0 0 20px;
      font-size: 14px;
      line-height: 1.55;
      color: #8E96A4;
    }
    .email {
      color: #F2F4F8;
      font-family: ui-monospace, "IBM Plex Mono", monospace;
      font-size: 13px;
    }
    button {
      width: 100%;
      padding: 10px 16px;
      border-radius: 6px;
      border: 1px solid #22D3EE;
      background: #22D3EE;
      color: #08090B;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { opacity: 0.92; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(opts.heading)}</h1>
    ${opts.bodyHtml}
  </main>
</body>
</html>`;
}

export const unsubscribeRoutes = new Hono<{ Bindings: Env }>();

unsubscribeRoutes.get("/:token", async (c) => {
  const token = c.req.param("token");
  const secret = resolveTrackingSecret(c.env);
  const payload = await verifyUnsubscribeToken(token, secret);

  if (!payload) {
    return c.html(
      renderDarkPage({
        title: "Invalid Unsubscribe Link",
        heading: "Invalid unsubscribe link",
        bodyHtml:
          "<p>This unsubscribe link is invalid or has been tampered with.</p>",
      }),
      400,
    );
  }

  const actionUrl = `/u/${encodeURIComponent(token)}`;
  return c.html(
    renderDarkPage({
      title: "Unsubscribe",
      heading: "Confirm unsubscribe",
      bodyHtml: `<p>Stop receiving outreach emails at <span class="email">${escapeHtml(payload.email)}</span>?</p>
      <form method="POST" action="${escapeHtml(actionUrl)}">
        <input type="hidden" name="List-Unsubscribe" value="One-Click" />
        <button type="submit">Unsubscribe</button>
      </form>`,
    }),
    200,
  );
});

unsubscribeRoutes.post("/:token", async (c) => {
  const token = c.req.param("token");
  const secret = resolveTrackingSecret(c.env);
  const payload = await verifyUnsubscribeToken(token, secret);

  if (!payload) {
    return c.json({ error: "Invalid or expired unsubscribe token" }, 400);
  }

  const db = createDb(c.env.DB);
  const nowIso = new Date().toISOString();
  const emailNormalized = normalizeEmail(payload.email);

  const [ws] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, payload.workspaceId));

  if (!ws) {
    return c.json({ error: "Invalid or expired unsubscribe token" }, 400);
  }

  // Update contactability only — leave prospect.stage unchanged
  const [prospect] = await db
    .select({ id: prospects.id })
    .from(prospects)
    .where(
      and(
        eq(prospects.id, payload.prospectId),
        eq(prospects.workspaceId, payload.workspaceId),
      ),
    );

  if (prospect) {
    await db
      .update(prospects)
      .set({
        contactability: "UNSUBSCRIBED",
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(prospects.id, payload.prospectId),
          eq(prospects.workspaceId, payload.workspaceId),
        ),
      );
  }

  await db
    .insert(suppressions)
    .values({
      id: `sup_${randomHex(12)}`,
      workspaceId: payload.workspaceId,
      email: payload.email,
      emailNormalized,
      reason: "UNSUBSCRIBED",
      source: "one_click_unsubscribe",
      createdAt: nowIso,
    })
    .onConflictDoNothing();

  const stoppedCount = await stopActiveEnrollmentsForProspect(
    db,
    c.env,
    payload.workspaceId,
    payload.prospectId,
    "Unsubscribed via one-click link",
  );

  if (prospect) {
    await db.insert(prospectEvents).values({
      id: `pe_${randomHex(12)}`,
      workspaceId: payload.workspaceId,
      prospectId: payload.prospectId,
      actorUserId: null,
      kind: "UNSUBSCRIBED",
      reason: "Unsubscribed via one-click link",
      payloadJson: JSON.stringify({
        email: emailNormalized,
        stoppedEnrollments: stoppedCount,
      }),
      createdAt: nowIso,
    });
  }

  log("info", "unsubscribe.completed", {
    workspaceId: payload.workspaceId,
    prospectId: payload.prospectId,
    email: emailNormalized,
    stoppedEnrollments: stoppedCount,
  });

  const accept = c.req.header("accept") ?? "";
  if (accept.includes("text/html")) {
    return c.html(
      renderDarkPage({
        title: "Unsubscribed",
        heading: "You have been unsubscribed",
        bodyHtml: `<p><span class="email">${escapeHtml(emailNormalized)}</span> has been removed from future outreach.</p>`,
      }),
      200,
    );
  }

  return c.json(
    {
      ok: true,
      unsubscribed: true,
      email: emailNormalized,
      stoppedEnrollments: stoppedCount,
    },
    200,
  );
});
