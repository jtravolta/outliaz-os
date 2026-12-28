import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../../db/client";
import { businessTypes, industries } from "../../db/schema";
import { INDUSTRIES } from "../../shared/taxonomy";
import { randomHex } from "../crypto/vault";
import {
  type AppEnv,
  requireRole,
  requireSession,
} from "../middleware/session";

const CANONICAL_INDUSTRY_ORDER = new Map<string, number>(
  INDUSTRIES.map((ind, idx) => [ind.slug, idx]),
);

const renameIndustrySchema = z.object({
  label: z.string().trim().min(1, "Label is required").max(120),
});

const createBusinessTypeSchema = z.object({
  industrySlug: z.string().trim().min(1, "Industry slug is required").max(80),
  label: z.string().trim().min(1, "Label is required").max(120),
  slug: z.string().trim().min(1).max(120).optional(),
});

const updateBusinessTypeSchema = z.object({
  label: z.string().trim().min(1, "Label is required").max(120).optional(),
  archived: z.boolean().optional(),
});

function slugifyLabel(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export const taxonomyRoutes = new Hono<AppEnv>();

taxonomyRoutes.use("*", requireSession);

taxonomyRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const includeArchived = c.req.query("includeArchived") === "true";

  const industryRows = await db
    .select({
      slug: industries.slug,
      label: industries.label,
    })
    .from(industries)
    .where(eq(industries.workspaceId, session.workspaceId));

  industryRows.sort((a, b) => {
    const idxA = CANONICAL_INDUSTRY_ORDER.get(a.slug) ?? 999;
    const idxB = CANONICAL_INDUSTRY_ORDER.get(b.slug) ?? 999;
    return idxA - idxB || a.label.localeCompare(b.label);
  });

  const btConditions = [eq(businessTypes.workspaceId, session.workspaceId)];
  if (!includeArchived) {
    btConditions.push(isNull(businessTypes.archivedAt));
  }

  const btRows = await db
    .select()
    .from(businessTypes)
    .where(and(...btConditions));

  btRows.sort((a, b) => a.label.localeCompare(b.label));

  const grouped: Record<string, typeof btRows> = {};
  for (const ind of industryRows) {
    grouped[ind.slug] = [];
  }
  for (const bt of btRows) {
    if (!grouped[bt.industrySlug]) {
      grouped[bt.industrySlug] = [];
    }
    grouped[bt.industrySlug].push(bt);
  }

  return c.json(
    {
      industries: industryRows,
      businessTypes: btRows,
      grouped,
    },
    200,
  );
});

taxonomyRoutes.patch(
  "/industries/:slug",
  requireRole("OWNER", "ADMIN"),
  async (c) => {
    const slug = c.req.param("slug");
    const body = await c.req.json().catch(() => null);
    const parsed = renameIndustrySchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid industry update", details: parsed.error.flatten() },
        400,
      );
    }

    const session = c.get("session");
    const db = createDb(c.env.DB);

    const [existing] = await db
      .select()
      .from(industries)
      .where(
        and(
          eq(industries.workspaceId, session.workspaceId),
          eq(industries.slug, slug),
        ),
      );

    if (!existing) {
      return c.json({ error: "Industry not found" }, 404);
    }

    await db
      .update(industries)
      .set({ label: parsed.data.label })
      .where(
        and(
          eq(industries.workspaceId, session.workspaceId),
          eq(industries.slug, slug),
        ),
      );

    const [updated] = await db
      .select({
        slug: industries.slug,
        label: industries.label,
      })
      .from(industries)
      .where(
        and(
          eq(industries.workspaceId, session.workspaceId),
          eq(industries.slug, slug),
        ),
      );

    return c.json({ industry: updated }, 200);
  },
);

taxonomyRoutes.post("/business-types", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createBusinessTypeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid business type payload", details: parsed.error.flatten() },
      400,
    );
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);

  // Verify industry exists in this workspace; never create new industries
  const [industry] = await db
    .select()
    .from(industries)
    .where(
      and(
        eq(industries.workspaceId, session.workspaceId),
        eq(industries.slug, parsed.data.industrySlug),
      ),
    );

  if (!industry) {
    return c.json(
      {
        error:
          "Unknown industry slug. Business types must belong to an existing industry.",
      },
      400,
    );
  }

  const slug = slugifyLabel(parsed.data.slug ?? parsed.data.label);
  if (!slug) {
    return c.json(
      { error: "Business type label must contain alphanumeric characters." },
      400,
    );
  }

  const [duplicate] = await db
    .select({ id: businessTypes.id })
    .from(businessTypes)
    .where(
      and(
        eq(businessTypes.workspaceId, session.workspaceId),
        eq(businessTypes.industrySlug, industry.slug),
        eq(businessTypes.slug, slug),
      ),
    );

  if (duplicate) {
    return c.json(
      { error: "A business type with this slug already exists in this industry." },
      409,
    );
  }

  const id = `bt_${randomHex(12)}`;
  await db.insert(businessTypes).values({
    id,
    workspaceId: session.workspaceId,
    industrySlug: industry.slug,
    slug,
    label: parsed.data.label,
    isSystem: false,
    archivedAt: null,
  });

  const [created] = await db
    .select()
    .from(businessTypes)
    .where(
      and(
        eq(businessTypes.id, id),
        eq(businessTypes.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ businessType: created }, 201);
});

taxonomyRoutes.patch("/business-types/:id", async (c) => {
  const id = c.req.param("id");
  const rawBody = await c.req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);

  const [existing] = await db
    .select()
    .from(businessTypes)
    .where(
      and(
        eq(businessTypes.id, id),
        eq(businessTypes.workspaceId, session.workspaceId),
      ),
    );

  if (!existing) {
    return c.json({ error: "Business type not found" }, 404);
  }

  // Reject any attempt to mutate industrySlug after creation
  if (
    "industrySlug" in rawBody &&
    (rawBody as Record<string, unknown>).industrySlug !== undefined
  ) {
    return c.json(
      { error: "Business type industrySlug is immutable and cannot be changed." },
      400,
    );
  }

  const parsed = updateBusinessTypeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid business type update", details: parsed.error.flatten() },
      400,
    );
  }

  const updates: Partial<typeof businessTypes.$inferInsert> = {};
  if (parsed.data.label !== undefined) {
    updates.label = parsed.data.label;
  }
  if (parsed.data.archived === true) {
    updates.archivedAt = new Date().toISOString();
  } else if (parsed.data.archived === false) {
    updates.archivedAt = null;
  }

  if (Object.keys(updates).length > 0) {
    await db
      .update(businessTypes)
      .set(updates)
      .where(
        and(
          eq(businessTypes.id, id),
          eq(businessTypes.workspaceId, session.workspaceId),
        ),
      );
  }

  const [updated] = await db
    .select()
    .from(businessTypes)
    .where(
      and(
        eq(businessTypes.id, id),
        eq(businessTypes.workspaceId, session.workspaceId),
      ),
    );

  return c.json({ businessType: updated }, 200);
});
