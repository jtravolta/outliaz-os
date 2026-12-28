import { INDUSTRIES, SEEDED_BUSINESS_TYPES } from "../shared/taxonomy";
import type { DrizzleD1 } from "./client";
import {
  businessTypes,
  industries,
  users,
  workspaceMembers,
  workspaces,
} from "./schema";

const D1_INSERT_CHUNK_SIZE = 10;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Idempotently seeds all 17 canonical industries and 62 system business types
 * for a given workspace. Chunked to stay well under D1's 100-variable limit.
 */
export async function seedWorkspaceTaxonomy(
  db: DrizzleD1,
  workspaceId: string,
): Promise<void> {
  const industryRows = INDUSTRIES.map((ind) => ({
    workspaceId,
    slug: ind.slug,
    label: ind.label,
  }));

  for (const batch of chunk(industryRows, D1_INSERT_CHUNK_SIZE)) {
    await db.insert(industries).values(batch).onConflictDoNothing();
  }

  const businessTypeRows = SEEDED_BUSINESS_TYPES.map((bt) => ({
    id: `bt_${workspaceId}_${bt.industrySlug.toLowerCase()}_${bt.slug}`,
    workspaceId,
    industrySlug: bt.industrySlug,
    slug: bt.slug,
    label: bt.label,
    isSystem: true,
  }));

  for (const batch of chunk(businessTypeRows, D1_INSERT_CHUNK_SIZE)) {
    await db.insert(businessTypes).values(batch).onConflictDoNothing();
  }
}

export const DEMO_WORKSPACE_ID = "ws_local_demo";
export const DEMO_OWNER_ID = "usr_local_demo_owner";

/**
 * Idempotently seeds a deterministic local demo workspace, owner user,
 * OWNER membership, and canonical taxonomy for local dev and E2E tests.
 */
export async function seedLocalDemoWorkspace(
  db: DrizzleD1,
): Promise<{ workspaceId: string; ownerId: string }> {
  await db
    .insert(users)
    .values({
      id: DEMO_OWNER_ID,
      name: "Demo Owner",
      email: "owner@outliaz.local",
      emailVerified: true,
    })
    .onConflictDoNothing();

  await db
    .insert(workspaces)
    .values({
      id: DEMO_WORKSPACE_ID,
      name: "Outliaz Demo Studio",
      slug: "outliaz-demo",
      sendingEnabled: false,
      dailySendCap: 50,
      hourlySendCap: 15,
      timezone: "UTC",
      sendWindowStart: "08:30",
      sendWindowEnd: "17:30",
    })
    .onConflictDoNothing();

  await db
    .insert(workspaceMembers)
    .values({
      id: `wm_${DEMO_WORKSPACE_ID}_${DEMO_OWNER_ID}`,
      workspaceId: DEMO_WORKSPACE_ID,
      userId: DEMO_OWNER_ID,
      role: "OWNER",
      senderName: "Demo Owner",
      senderEmail: "owner@outliaz.local",
      status: "ACTIVE",
    })
    .onConflictDoNothing();

  await seedWorkspaceTaxonomy(db, DEMO_WORKSPACE_ID);

  return {
    workspaceId: DEMO_WORKSPACE_ID,
    ownerId: DEMO_OWNER_ID,
  };
}
