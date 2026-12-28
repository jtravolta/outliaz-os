import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { Hono } from "hono";
import { type Env, log } from "./env";
import {
  handleImportQueueBatch,
  type ImportChunkMessage,
} from "./imports/consumer";
import { authRoutes } from "./routes/auth";
import { prospectsRoutes } from "./routes/prospects";
import { importsRoutes, ingestRoutes, sourcesRoutes } from "./routes/sourcing";
import { taxonomyRoutes } from "./routes/taxonomy";
import { workspaceRoutes } from "./routes/workspace";

export const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => {
  log("info", "health.check");
  return c.json({ ok: true, service: "outliaz-os" }, 200);
});

app.route("/api/auth", authRoutes);
app.route("/api/workspace", workspaceRoutes);
app.route("/api/prospects", prospectsRoutes);
app.route("/api/taxonomy", taxonomyRoutes);
app.route("/api/imports", importsRoutes);
app.route("/api/sources", sourcesRoutes);
app.route("/api/ingest", ingestRoutes);

export class SequenceWorkflow extends WorkflowEntrypoint<Env, unknown> {
  async run(
    event: WorkflowEvent<unknown>,
    _step: WorkflowStep,
  ): Promise<void> {
    log("info", "workflow.sequence.stub", { instanceId: event.instanceId });
  }
}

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
