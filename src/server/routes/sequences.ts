import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../../db/client";
import {
  auditLogs,
  enrollments,
  offers,
  prospectEvents,
  prospects,
  sequences,
  sequenceSteps,
  suppressions,
  workspaces,
} from "../../db/schema";
import { evaluateEnrollmentGate } from "../../shared/gates";
import {
  sequenceCreateSchema,
  sequenceStepCreateSchema,
  sequenceStepUpdateSchema,
  sequenceUpdateSchema,
} from "../../shared/schemas";
import type {
  Contactability,
  FitLevel,
  PipelineStage,
  PriorityLevel,
} from "../../shared/taxonomy";
import { randomHex } from "../crypto/vault";
import { log } from "../env";
import {
  type AppEnv,
  requireRole,
  requireSession,
} from "../middleware/session";
import { computeNextEligibleSendTime } from "../workflows/sequence";

const enrollBodySchema = z.object({
  prospectId: z.string().trim().min(1, "prospectId is required"),
});

const stopBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .optional();

export const sequencesRoutes = new Hono<AppEnv>();

sequencesRoutes.use("*", requireSession);

sequencesRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const seqRows = await db
    .select()
    .from(sequences)
    .where(eq(sequences.workspaceId, session.workspaceId))
    .orderBy(desc(sequences.createdAt));

  const stepRows = await db
    .select({
      sequenceId: sequenceSteps.sequenceId,
      id: sequenceSteps.id,
    })
    .from(sequenceSteps)
    .where(eq(sequenceSteps.workspaceId, session.workspaceId));

  const activeEnrollmentRows = await db
    .select({
      sequenceId: enrollments.sequenceId,
      id: enrollments.id,
    })
    .from(enrollments)
    .where(
      and(
        eq(enrollments.workspaceId, session.workspaceId),
        eq(enrollments.status, "ACTIVE"),
      ),
    );

  const stepCountBySeq = new Map<string, number>();
  for (const s of stepRows) {
    stepCountBySeq.set(s.sequenceId, (stepCountBySeq.get(s.sequenceId) ?? 0) + 1);
  }

  const activeCountBySeq = new Map<string, number>();
  for (const e of activeEnrollmentRows) {
    activeCountBySeq.set(
      e.sequenceId,
      (activeCountBySeq.get(e.sequenceId) ?? 0) + 1,
    );
  }

  return c.json(
    {
      sequences: seqRows.map((seq) => ({
        ...seq,
        stepCount: stepCountBySeq.get(seq.id) ?? 0,
        activeEnrollmentCount: activeCountBySeq.get(seq.id) ?? 0,
      })),
    },
    200,
  );
});

sequencesRoutes.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = sequenceCreateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid sequence payload", details: parsed.error.flatten() },
      400,
    );
  }

  const data = parsed.data;
  if (data.status === "ACTIVE") {
    return c.json(
      {
        error:
          "Sequences cannot be created directly as ACTIVE. Add at least one step and call POST /api/sequences/:id/activate.",
      },
      400,
    );
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);

  if (data.offerId) {
    const [offerRow] = await db
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.id, data.offerId),
          eq(offers.workspaceId, session.workspaceId),
        ),
      );
    if (!offerRow) {
      return c.json({ error: "Offer not found" }, 404);
    }
  }

  const nowIso = new Date().toISOString();
  const id = `seq_${randomHex(12)}`;

  await db.insert(sequences).values({
    id,
    workspaceId: session.workspaceId,
    offerId: data.offerId ?? null,
    name: data.name,
    description: data.description ?? null,
    status: data.status ?? "DRAFT",
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  const [created] = await db
    .select()
    .from(sequences)
    .where(
      and(eq(sequences.id, id), eq(sequences.workspaceId, session.workspaceId)),
    );

  return c.json({ sequence: created }, 201);
});

sequencesRoutes.get("/:id", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [sequence] = await db
    .select()
    .from(sequences)
    .where(
      and(eq(sequences.id, id), eq(sequences.workspaceId, session.workspaceId)),
    );

  if (!sequence) {
    return c.json({ error: "Sequence not found" }, 404);
  }

  const steps = await db
    .select()
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.workspaceId, session.workspaceId),
        eq(sequenceSteps.sequenceId, id),
      ),
    )
    .orderBy(asc(sequenceSteps.stepOrder));

  const seqEnrollments = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.workspaceId, session.workspaceId),
        eq(enrollments.sequenceId, id),
      ),
    )
    .orderBy(desc(enrollments.createdAt));

  return c.json({ sequence, steps, enrollments: seqEnrollments }, 200);
});

sequencesRoutes.patch("/:id", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = sequenceUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid sequence update", details: parsed.error.flatten() },
      400,
    );
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [existing] = await db
    .select()
    .from(sequences)
    .where(
      and(eq(sequences.id, id), eq(sequences.workspaceId, session.workspaceId)),
    );

  if (!existing) {
    return c.json({ error: "Sequence not found" }, 404);
  }

  const data = parsed.data;
  if (data.status !== undefined && data.status !== existing.status) {
    if (session.role !== "OWNER" && session.role !== "ADMIN") {
      return c.json({ error: "Forbidden" }, 403);
    }
  }

  if (data.status === "ACTIVE") {
    const steps = await db
      .select({ id: sequenceSteps.id })
      .from(sequenceSteps)
      .where(
        and(
          eq(sequenceSteps.workspaceId, session.workspaceId),
          eq(sequenceSteps.sequenceId, id),
        ),
      );
    if (steps.length === 0) {
      return c.json(
        { error: "Sequence must have at least one step before activation" },
        400,
      );
    }
  }

  if (data.offerId !== undefined && data.offerId !== null) {
    const [offerRow] = await db
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.id, data.offerId),
          eq(offers.workspaceId, session.workspaceId),
        ),
      );
    if (!offerRow) {
      return c.json({ error: "Offer not found" }, 404);
    }
  }

  const updates: Partial<typeof sequences.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (data.name !== undefined) updates.name = data.name;
  if (data.description !== undefined) updates.description = data.description;
  if (data.offerId !== undefined) updates.offerId = data.offerId;
  if (data.status !== undefined) updates.status = data.status;

  await db
    .update(sequences)
    .set(updates)
    .where(
      and(eq(sequences.id, id), eq(sequences.workspaceId, session.workspaceId)),
    );

  const [updated] = await db
    .select()
    .from(sequences)
    .where(
      and(eq(sequences.id, id), eq(sequences.workspaceId, session.workspaceId)),
    );

  return c.json({ sequence: updated }, 200);
});

sequencesRoutes.post("/:id/steps", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const sequenceId = c.req.param("id");

  const [sequence] = await db
    .select({ id: sequences.id })
    .from(sequences)
    .where(
      and(
        eq(sequences.id, sequenceId),
        eq(sequences.workspaceId, session.workspaceId),
      ),
    );

  if (!sequence) {
    return c.json({ error: "Sequence not found" }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = sequenceStepCreateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid step payload", details: parsed.error.flatten() },
      400,
    );
  }

  const data = parsed.data;
  const [duplicate] = await db
    .select({ id: sequenceSteps.id })
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.workspaceId, session.workspaceId),
        eq(sequenceSteps.sequenceId, sequenceId),
        eq(sequenceSteps.stepOrder, data.stepOrder),
      ),
    );

  if (duplicate) {
    return c.json(
      { error: `Step order ${data.stepOrder} already exists in this sequence` },
      409,
    );
  }

  const nowIso = new Date().toISOString();
  const stepId = `stp_${randomHex(12)}`;

  await db.insert(sequenceSteps).values({
    id: stepId,
    workspaceId: session.workspaceId,
    sequenceId,
    stepOrder: data.stepOrder,
    delayDays: data.delayDays,
    channel: data.channel,
    subjectTemplate: data.subjectTemplate,
    bodyTemplate: data.bodyTemplate,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  const [created] = await db
    .select()
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.id, stepId),
        eq(sequenceSteps.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ step: created }, 201);
});

sequencesRoutes.patch("/:id/steps/:stepId", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const sequenceId = c.req.param("id");
  const stepId = c.req.param("stepId");

  const [existing] = await db
    .select()
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.id, stepId),
        eq(sequenceSteps.sequenceId, sequenceId),
        eq(sequenceSteps.workspaceId, session.workspaceId),
      ),
    );

  if (!existing) {
    return c.json({ error: "Sequence step not found" }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = sequenceStepUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid step update", details: parsed.error.flatten() },
      400,
    );
  }

  const data = parsed.data;
  if (data.stepOrder !== undefined && data.stepOrder !== existing.stepOrder) {
    const [conflict] = await db
      .select({ id: sequenceSteps.id })
      .from(sequenceSteps)
      .where(
        and(
          eq(sequenceSteps.workspaceId, session.workspaceId),
          eq(sequenceSteps.sequenceId, sequenceId),
          eq(sequenceSteps.stepOrder, data.stepOrder),
          ne(sequenceSteps.id, stepId),
        ),
      );
    if (conflict) {
      return c.json(
        { error: `Step order ${data.stepOrder} already exists in this sequence` },
        409,
      );
    }
  }

  const updates: Partial<typeof sequenceSteps.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (data.stepOrder !== undefined) updates.stepOrder = data.stepOrder;
  if (data.delayDays !== undefined) updates.delayDays = data.delayDays;
  if (data.channel !== undefined) updates.channel = data.channel;
  if (data.subjectTemplate !== undefined) {
    updates.subjectTemplate = data.subjectTemplate;
  }
  if (data.bodyTemplate !== undefined) updates.bodyTemplate = data.bodyTemplate;

  await db
    .update(sequenceSteps)
    .set(updates)
    .where(
      and(
        eq(sequenceSteps.id, stepId),
        eq(sequenceSteps.sequenceId, sequenceId),
        eq(sequenceSteps.workspaceId, session.workspaceId),
      ),
    );

  const [updated] = await db
    .select()
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.id, stepId),
        eq(sequenceSteps.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ step: updated }, 200);
});

sequencesRoutes.delete("/:id/steps/:stepId", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const sequenceId = c.req.param("id");
  const stepId = c.req.param("stepId");

  const [sequence] = await db
    .select()
    .from(sequences)
    .where(
      and(
        eq(sequences.id, sequenceId),
        eq(sequences.workspaceId, session.workspaceId),
      ),
    );

  if (!sequence) {
    return c.json({ error: "Sequence not found" }, 404);
  }

  const allSteps = await db
    .select({ id: sequenceSteps.id })
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.workspaceId, session.workspaceId),
        eq(sequenceSteps.sequenceId, sequenceId),
      ),
    );

  if (!allSteps.some((s) => s.id === stepId)) {
    return c.json({ error: "Sequence step not found" }, 404);
  }

  if (sequence.status === "ACTIVE" && allSteps.length <= 1) {
    return c.json(
      { error: "Cannot delete the last remaining step of an active sequence" },
      409,
    );
  }

  await db
    .delete(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.id, stepId),
        eq(sequenceSteps.sequenceId, sequenceId),
        eq(sequenceSteps.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ ok: true, id: stepId }, 200);
});

sequencesRoutes.post(
  "/:id/activate",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const session = c.get("session");
    const db = createDb(c.env.DB);
    const id = c.req.param("id");

    const [sequence] = await db
      .select()
      .from(sequences)
      .where(
        and(
          eq(sequences.id, id),
          eq(sequences.workspaceId, session.workspaceId),
        ),
      );

    if (!sequence) {
      return c.json({ error: "Sequence not found" }, 404);
    }

    const steps = await db
      .select({ id: sequenceSteps.id })
      .from(sequenceSteps)
      .where(
        and(
          eq(sequenceSteps.workspaceId, session.workspaceId),
          eq(sequenceSteps.sequenceId, id),
        ),
      );

    if (steps.length === 0) {
      return c.json(
        { error: "Sequence must have at least one step before activation" },
        400,
      );
    }

    const nowIso = new Date().toISOString();
    await db
      .update(sequences)
      .set({ status: "ACTIVE", updatedAt: nowIso })
      .where(
        and(
          eq(sequences.id, id),
          eq(sequences.workspaceId, session.workspaceId),
        ),
      );

    await db.insert(auditLogs).values({
      id: `aud_${randomHex(12)}`,
      workspaceId: session.workspaceId,
      actorUserId: session.userId,
      action: "SEQUENCE_ACTIVATED",
      entityType: "sequence",
      entityId: id,
      detailsJson: JSON.stringify({ stepCount: steps.length }),
      createdAt: nowIso,
    });

    const [updated] = await db
      .select()
      .from(sequences)
      .where(
        and(
          eq(sequences.id, id),
          eq(sequences.workspaceId, session.workspaceId),
        ),
      );

    return c.json({ sequence: updated }, 200);
  },
);

sequencesRoutes.post(
  "/:id/pause",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const session = c.get("session");
    const db = createDb(c.env.DB);
    const id = c.req.param("id");

    const [sequence] = await db
      .select()
      .from(sequences)
      .where(
        and(
          eq(sequences.id, id),
          eq(sequences.workspaceId, session.workspaceId),
        ),
      );

    if (!sequence) {
      return c.json({ error: "Sequence not found" }, 404);
    }

    const nowIso = new Date().toISOString();
    await db
      .update(sequences)
      .set({ status: "PAUSED", updatedAt: nowIso })
      .where(
        and(
          eq(sequences.id, id),
          eq(sequences.workspaceId, session.workspaceId),
        ),
      );

    const [updated] = await db
      .select()
      .from(sequences)
      .where(
        and(
          eq(sequences.id, id),
          eq(sequences.workspaceId, session.workspaceId),
        ),
      );

    return c.json({ sequence: updated }, 200);
  },
);

sequencesRoutes.post("/:id/enroll", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const sequenceId = c.req.param("id");

  const body = await c.req.json().catch(() => null);
  const parsed = enrollBodySchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid enroll payload", details: parsed.error.flatten() },
      400,
    );
  }

  const [sequence] = await db
    .select()
    .from(sequences)
    .where(
      and(
        eq(sequences.id, sequenceId),
        eq(sequences.workspaceId, session.workspaceId),
      ),
    );

  if (!sequence) {
    return c.json({ error: "Sequence not found" }, 404);
  }

  if (sequence.status !== "ACTIVE") {
    return c.json(
      { error: "Sequence must be ACTIVE to enroll prospects" },
      422,
    );
  }

  const steps = await db
    .select()
    .from(sequenceSteps)
    .where(
      and(
        eq(sequenceSteps.workspaceId, session.workspaceId),
        eq(sequenceSteps.sequenceId, sequenceId),
      ),
    )
    .orderBy(asc(sequenceSteps.stepOrder));

  if (steps.length === 0) {
    return c.json({ error: "Sequence has no configured steps" }, 422);
  }

  const [prospect] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.id, parsed.data.prospectId),
        eq(prospects.workspaceId, session.workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!prospect) {
    return c.json({ error: "Prospect not found" }, 404);
  }

  let isSuppressed = false;
  if (prospect.contactEmailNormalized) {
    const [sup] = await db
      .select({ id: suppressions.id })
      .from(suppressions)
      .where(
        and(
          eq(suppressions.workspaceId, session.workspaceId),
          eq(suppressions.emailNormalized, prospect.contactEmailNormalized),
        ),
      );
    isSuppressed = Boolean(sup);
  }

  const [activeEnr] = await db
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(
      and(
        eq(enrollments.workspaceId, session.workspaceId),
        eq(enrollments.prospectId, prospect.id),
        eq(enrollments.status, "ACTIVE"),
      ),
    );

  const gate = evaluateEnrollmentGate({
    stage: prospect.stage as PipelineStage,
    priority: prospect.priority as PriorityLevel,
    fit: prospect.fit as FitLevel,
    contactEmail: prospect.contactEmail,
    contactability: prospect.contactability as Contactability,
    suppressed: isSuppressed,
    hasActiveEnrollment: Boolean(activeEnr),
  });

  if (!gate.passed) {
    return c.json(
      {
        error: "Prospect failed enrollment gate",
        missing: gate.missing,
      },
      422,
    );
  }

  const [ws] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, session.workspaceId));

  const now = new Date();
  const nowIso = now.toISOString();
  const firstStep = steps[0];
  const nextSendAt = computeNextEligibleSendTime({
    now,
    timezone: ws?.timezone ?? "UTC",
    sendWindowStart: ws?.sendWindowStart ?? "08:30",
    sendWindowEnd: ws?.sendWindowEnd ?? "17:30",
    addBusinessDays: firstStep.delayDays,
  });

  const enrollmentId = `enr_${randomHex(12)}`;

  try {
    await db.insert(enrollments).values({
      id: enrollmentId,
      workspaceId: session.workspaceId,
      sequenceId: sequence.id,
      prospectId: prospect.id,
      status: "ACTIVE",
      currentStepOrder: firstStep.stepOrder,
      nextSendAt: nextSendAt.toISOString(),
      enrolledByUserId: session.userId,
      enrolledAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  } catch (err) {
    log("warn", "sequence.enroll.conflict", {
      workspaceId: session.workspaceId,
      prospectId: prospect.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return c.json(
      {
        error: "Prospect already has an active enrollment",
        missing: ["Prospect already has an active enrollment"],
      },
      422,
    );
  }

  if (
    c.env.SEQUENCE_WORKFLOW &&
    typeof c.env.SEQUENCE_WORKFLOW.create === "function"
  ) {
    try {
      const origin = new URL(c.req.url).origin;
      const instance = await c.env.SEQUENCE_WORKFLOW.create({
        id: enrollmentId,
        params: {
          workspaceId: session.workspaceId,
          enrollmentId,
          appOrigin: origin,
        },
      });
      await db
        .update(enrollments)
        .set({
          workflowInstanceId: instance.id,
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(
            eq(enrollments.id, enrollmentId),
            eq(enrollments.workspaceId, session.workspaceId),
          ),
        );
    } catch (err) {
      log("warn", "sequence.workflow_create_failed", {
        workspaceId: session.workspaceId,
        enrollmentId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  await db.insert(prospectEvents).values({
    id: `pe_${randomHex(12)}`,
    workspaceId: session.workspaceId,
    prospectId: prospect.id,
    actorUserId: session.userId,
    kind: "ENROLLED",
    payloadJson: JSON.stringify({
      enrollmentId,
      sequenceId: sequence.id,
      firstStepOrder: firstStep.stepOrder,
    }),
    createdAt: nowIso,
  });

  const [created] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, enrollmentId),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ enrollment: created }, 201);
});

export const enrollmentsRoutes = new Hono<AppEnv>();

enrollmentsRoutes.use("*", requireSession);

enrollmentsRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const sequenceId = c.req.query("sequenceId");
  const prospectId = c.req.query("prospectId");
  const status = c.req.query("status");

  const conditions = [eq(enrollments.workspaceId, session.workspaceId)];
  if (sequenceId) conditions.push(eq(enrollments.sequenceId, sequenceId));
  if (prospectId) conditions.push(eq(enrollments.prospectId, prospectId));
  if (
    status === "ACTIVE" ||
    status === "PAUSED" ||
    status === "COMPLETED" ||
    status === "STOPPED" ||
    status === "BOUNCED" ||
    status === "REPLIED" ||
    status === "UNSUBSCRIBED"
  ) {
    conditions.push(eq(enrollments.status, status));
  }

  const rows = await db
    .select()
    .from(enrollments)
    .where(and(...conditions))
    .orderBy(desc(enrollments.createdAt));

  return c.json({ enrollments: rows }, 200);
});

enrollmentsRoutes.get("/:id", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [row] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  if (!row) {
    return c.json({ error: "Enrollment not found" }, 404);
  }

  return c.json({ enrollment: row }, 200);
});

enrollmentsRoutes.post("/:id/pause", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [existing] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  if (!existing) {
    return c.json({ error: "Enrollment not found" }, 404);
  }

  if (existing.status !== "ACTIVE") {
    return c.json({ error: "Only ACTIVE enrollments can be paused" }, 409);
  }

  const nowIso = new Date().toISOString();
  await db
    .update(enrollments)
    .set({
      status: "PAUSED",
      pausedAt: nowIso,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  if (existing.workflowInstanceId && c.env.SEQUENCE_WORKFLOW) {
    try {
      const instance = await c.env.SEQUENCE_WORKFLOW.get(
        existing.workflowInstanceId,
      );
      await instance.pause();
    } catch (err) {
      log("warn", "enrollment.workflow_pause_failed", {
        workspaceId: session.workspaceId,
        enrollmentId: id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const [updated] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ enrollment: updated }, 200);
});

enrollmentsRoutes.post("/:id/resume", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [existing] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  if (!existing) {
    return c.json({ error: "Enrollment not found" }, 404);
  }

  if (existing.status !== "PAUSED") {
    return c.json({ error: "Only PAUSED enrollments can be resumed" }, 409);
  }

  const [prospect] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.id, existing.prospectId),
        eq(prospects.workspaceId, session.workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!prospect) {
    return c.json({ error: "Prospect not found" }, 404);
  }

  let isSuppressed = false;
  if (prospect.contactEmailNormalized) {
    const [sup] = await db
      .select({ id: suppressions.id })
      .from(suppressions)
      .where(
        and(
          eq(suppressions.workspaceId, session.workspaceId),
          eq(suppressions.emailNormalized, prospect.contactEmailNormalized),
        ),
      );
    isSuppressed = Boolean(sup);
  }

  const [otherActive] = await db
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(
      and(
        eq(enrollments.workspaceId, session.workspaceId),
        eq(enrollments.prospectId, existing.prospectId),
        eq(enrollments.status, "ACTIVE"),
        ne(enrollments.id, id),
      ),
    );

  const gate = evaluateEnrollmentGate({
    stage: prospect.stage as PipelineStage,
    priority: prospect.priority as PriorityLevel,
    fit: prospect.fit as FitLevel,
    contactEmail: prospect.contactEmail,
    contactability: prospect.contactability as Contactability,
    suppressed: isSuppressed,
    hasActiveEnrollment: Boolean(otherActive),
  });

  if (!gate.passed) {
    return c.json(
      { error: "Prospect is no longer eligible to resume", missing: gate.missing },
      422,
    );
  }

  const nowIso = new Date().toISOString();
  try {
    await db
      .update(enrollments)
      .set({
        status: "ACTIVE",
        pausedAt: null,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(enrollments.id, id),
          eq(enrollments.workspaceId, session.workspaceId),
        ),
      );
  } catch (err) {
    log("warn", "enrollment.resume.conflict", {
      workspaceId: session.workspaceId,
      enrollmentId: id,
      error: err instanceof Error ? err.message : String(err),
    });
    return c.json(
      {
        error: "Prospect already has an active enrollment",
        missing: ["Prospect already has an active enrollment"],
      },
      422,
    );
  }

  if (c.env.SEQUENCE_WORKFLOW) {
    let activeInstanceExists = false;
    if (existing.workflowInstanceId) {
      try {
        const instance = await c.env.SEQUENCE_WORKFLOW.get(
          existing.workflowInstanceId,
        );
        const statusInfo = await instance.status();
        if (
          statusInfo.status === "paused" ||
          statusInfo.status === "waitingForPause"
        ) {
          await instance.resume();
          activeInstanceExists = true;
        } else if (
          statusInfo.status === "running" ||
          statusInfo.status === "waiting" ||
          statusInfo.status === "queued"
        ) {
          activeInstanceExists = true;
        }
      } catch (err) {
        log("warn", "enrollment.workflow_resume_failed", {
          workspaceId: session.workspaceId,
          enrollmentId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (
      !activeInstanceExists &&
      typeof c.env.SEQUENCE_WORKFLOW.create === "function"
    ) {
      try {
        const origin = new URL(c.req.url).origin;
        const newInstanceId = `${id}_r_${randomHex(4)}`;
        const instance = await c.env.SEQUENCE_WORKFLOW.create({
          id: newInstanceId,
          params: {
            workspaceId: session.workspaceId,
            enrollmentId: id,
            appOrigin: origin,
          },
        });
        await db
          .update(enrollments)
          .set({
            workflowInstanceId: instance.id,
            updatedAt: new Date().toISOString(),
          })
          .where(
            and(
              eq(enrollments.id, id),
              eq(enrollments.workspaceId, session.workspaceId),
            ),
          );
      } catch (err) {
        log("warn", "enrollment.workflow_respawn_failed", {
          workspaceId: session.workspaceId,
          enrollmentId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const [updated] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ enrollment: updated }, 200);
});

enrollmentsRoutes.post("/:id/stop", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [existing] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  if (!existing) {
    return c.json({ error: "Enrollment not found" }, 404);
  }

  const rawBody = await c.req.json().catch(() => undefined);
  const parsed = stopBodySchema.safeParse(rawBody);
  const reason =
    (parsed.success ? parsed.data?.reason : undefined) || "Stopped manually";

  if (existing.status === "ACTIVE" || existing.status === "PAUSED") {
    const nowIso = new Date().toISOString();
    await db
      .update(enrollments)
      .set({
        status: "STOPPED",
        stoppedReason: reason,
        nextSendAt: null,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(enrollments.id, id),
          eq(enrollments.workspaceId, session.workspaceId),
        ),
      );

    if (existing.workflowInstanceId && c.env.SEQUENCE_WORKFLOW) {
      try {
        const instance = await c.env.SEQUENCE_WORKFLOW.get(
          existing.workflowInstanceId,
        );
        await instance.terminate();
      } catch (err) {
        log("warn", "enrollment.workflow_terminate_failed", {
          workspaceId: session.workspaceId,
          enrollmentId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await db.insert(prospectEvents).values({
      id: `pe_${randomHex(12)}`,
      workspaceId: session.workspaceId,
      prospectId: existing.prospectId,
      actorUserId: session.userId,
      kind: "ENROLLMENT_STOPPED",
      reason,
      payloadJson: JSON.stringify({
        enrollmentId: id,
        sequenceId: existing.sequenceId,
      }),
      createdAt: nowIso,
    });
  }

  const [updated] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.id, id),
        eq(enrollments.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ enrollment: updated }, 200);
});
