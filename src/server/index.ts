import { Hono } from "hono";
import { type Env, log } from "./env";
import {
  handleImportQueueBatch,
  type ImportChunkMessage,
} from "./imports/consumer";
import { authRoutes } from "./routes/auth";
import { inboxRoutes } from "./routes/inbox";
import { mailboxRoutes } from "./routes/mailboxes";
import { offersRoutes } from "./routes/offers";
import { prospectsRoutes } from "./routes/prospects";
import { reportsRoutes } from "./routes/reports";
import { enrollmentsRoutes, sequencesRoutes } from "./routes/sequences";
import { importsRoutes, ingestRoutes, sourcesRoutes } from "./routes/sourcing";
import { taxonomyRoutes } from "./routes/taxonomy";
import { unsubscribeRoutes } from "./routes/unsubscribe";
import { devWebhookRoutes, resendWebhookRoutes } from "./routes/webhooks";
import { workspaceRoutes } from "./routes/workspace";
export { SequenceWorkflow } from "./workflows/sequence";

export const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => {
  log("info", "health.check");
  return c.json({ ok: true, service: "outliaz-os" }, 200);
});

app.route("/api/auth", authRoutes);
app.route("/api/workspace", workspaceRoutes);
app.route("/api/mailboxes", mailboxRoutes);
app.route("/api/prospects", prospectsRoutes);
app.route("/api/taxonomy", taxonomyRoutes);
app.route("/api/imports", importsRoutes);
app.route("/api/sources", sourcesRoutes);
app.route("/api/ingest", ingestRoutes);
app.route("/api/offers", offersRoutes);
app.route("/api/sequences", sequencesRoutes);
app.route("/api/enrollments", enrollmentsRoutes);
app.route("/api/inbox", inboxRoutes);
app.route("/api/reports", reportsRoutes);
app.route("/api/dev", devWebhookRoutes);
app.route("/webhooks", resendWebhookRoutes);
app.route("/u", unsubscribeRoutes);

export default {
  fetch: app.fetch,
  async queue(
    batch: MessageBatch<ImportChunkMessage>,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    await handleImportQueueBatch(batch, env);
  },
} satisfies ExportedHandler<Env, ImportChunkMessage>;
