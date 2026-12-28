import { and, eq, inArray } from "drizzle-orm";
import type { DrizzleD1 } from "../../db/client";
import { enrollments, prospectEvents } from "../../db/schema";
import { randomHex } from "../crypto/vault";
import { type Env, log } from "../env";

/**
 * Stops all ACTIVE and PAUSED enrollments for a prospect within a workspace,
 * best-effort terminates any associated Cloudflare Workflow instances,
 * and logs both a prospect_events record and structured Worker log.
 */
export async function stopActiveEnrollmentsForProspect(
  db: DrizzleD1,
  env: Env,
  workspaceId: string,
  prospectId: string,
  reason: string,
): Promise<number> {
  const activeEnrollments = await db
    .select({
      id: enrollments.id,
      workflowInstanceId: enrollments.workflowInstanceId,
      status: enrollments.status,
    })
    .from(enrollments)
    .where(
      and(
        eq(enrollments.workspaceId, workspaceId),
        eq(enrollments.prospectId, prospectId),
        inArray(enrollments.status, ["ACTIVE", "PAUSED"]),
      ),
    );

  if (activeEnrollments.length === 0) {
    return 0;
  }

  const nowIso = new Date().toISOString();
  const ids = activeEnrollments.map((e) => e.id);

  await db
    .update(enrollments)
    .set({
      status: "STOPPED",
      stoppedReason: reason,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(enrollments.workspaceId, workspaceId),
        eq(enrollments.prospectId, prospectId),
        inArray(enrollments.id, ids),
      ),
    );

  for (const enrollment of activeEnrollments) {
    if (enrollment.workflowInstanceId && env.SEQUENCE_WORKFLOW) {
      try {
        const instance = await env.SEQUENCE_WORKFLOW.get(
          enrollment.workflowInstanceId,
        );
        await instance.terminate();
      } catch (err) {
        log("warn", "enrollment.workflow_terminate_failed", {
          workspaceId,
          prospectId,
          enrollmentId: enrollment.id,
          workflowInstanceId: enrollment.workflowInstanceId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  await db.insert(prospectEvents).values({
    id: `pe_${randomHex(12)}`,
    workspaceId,
    prospectId,
    actorUserId: null,
    kind: "ENROLLMENTS_STOPPED",
    reason,
    payloadJson: JSON.stringify({
      count: activeEnrollments.length,
      enrollmentIds: ids,
    }),
  });

  log("info", "enrollment.stopped", {
    workspaceId,
    prospectId,
    count: activeEnrollments.length,
    reason,
  });

  return activeEnrollments.length;
}
