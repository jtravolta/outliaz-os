import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { createDb } from "../../db/client";
import { offers, sequences } from "../../db/schema";
import { offerCreateSchema, offerUpdateSchema } from "../../shared/schemas";
import { randomHex } from "../crypto/vault";
import { type AppEnv, requireSession } from "../middleware/session";

type OfferRow = typeof offers.$inferSelect;

interface HydratedOffer extends Omit<
  OfferRow,
  "targetIndustriesJson" | "targetServicesJson"
> {
  targetIndustries: string[];
  targetServices: string[];
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

function hydrateOffer(row: OfferRow): HydratedOffer {
  const { targetIndustriesJson, targetServicesJson, ...rest } = row;
  return {
    ...rest,
    targetIndustries: parseJsonStringArray(targetIndustriesJson),
    targetServices: parseJsonStringArray(targetServicesJson),
  };
}

export const offersRoutes = new Hono<AppEnv>();

offersRoutes.use("*", requireSession);

offersRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const activeParam = c.req.query("active");

  const conditions = [eq(offers.workspaceId, session.workspaceId)];
  if (activeParam === "true") {
    conditions.push(eq(offers.active, true));
  } else if (activeParam === "false") {
    conditions.push(eq(offers.active, false));
  }

  const rows = await db
    .select()
    .from(offers)
    .where(and(...conditions))
    .orderBy(desc(offers.createdAt));

  return c.json({ offers: rows.map(hydrateOffer) }, 200);
});

offersRoutes.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = offerCreateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid offer payload", details: parsed.error.flatten() },
      400,
    );
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);
  const data = parsed.data;
  const nowIso = new Date().toISOString();
  const id = `off_${randomHex(12)}`;

  await db.insert(offers).values({
    id,
    workspaceId: session.workspaceId,
    name: data.name,
    summary: data.summary,
    targetIndustriesJson: JSON.stringify(data.targetIndustries),
    targetServicesJson: JSON.stringify(data.targetServices),
    valueProp: data.valueProp ?? null,
    proofPoints: data.proofPoints ?? null,
    ctaText: data.ctaText ?? null,
    active: data.active,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  const [created] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.id, id), eq(offers.workspaceId, session.workspaceId)));

  return c.json({ offer: hydrateOffer(created) }, 201);
});

offersRoutes.get("/:id", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [row] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.id, id), eq(offers.workspaceId, session.workspaceId)));

  if (!row) {
    return c.json({ error: "Offer not found" }, 404);
  }

  return c.json({ offer: hydrateOffer(row) }, 200);
});

offersRoutes.patch("/:id", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = offerUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid offer update", details: parsed.error.flatten() },
      400,
    );
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [existing] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.id, id), eq(offers.workspaceId, session.workspaceId)));

  if (!existing) {
    return c.json({ error: "Offer not found" }, 404);
  }

  const data = parsed.data;
  const updates: Partial<typeof offers.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };

  if (data.name !== undefined) updates.name = data.name;
  if (data.summary !== undefined) updates.summary = data.summary;
  if (data.targetIndustries !== undefined) {
    updates.targetIndustriesJson = JSON.stringify(data.targetIndustries);
  }
  if (data.targetServices !== undefined) {
    updates.targetServicesJson = JSON.stringify(data.targetServices);
  }
  if (data.valueProp !== undefined) updates.valueProp = data.valueProp;
  if (data.proofPoints !== undefined) updates.proofPoints = data.proofPoints;
  if (data.ctaText !== undefined) updates.ctaText = data.ctaText;
  if (data.active !== undefined) updates.active = data.active;

  await db
    .update(offers)
    .set(updates)
    .where(and(eq(offers.id, id), eq(offers.workspaceId, session.workspaceId)));

  const [updated] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.id, id), eq(offers.workspaceId, session.workspaceId)));

  return c.json({ offer: hydrateOffer(updated) }, 200);
});

offersRoutes.delete("/:id", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);
  const id = c.req.param("id");

  const [existing] = await db
    .select({ id: offers.id })
    .from(offers)
    .where(and(eq(offers.id, id), eq(offers.workspaceId, session.workspaceId)));

  if (!existing) {
    return c.json({ error: "Offer not found" }, 404);
  }

  const [activeRef] = await db
    .select({ id: sequences.id, name: sequences.name })
    .from(sequences)
    .where(
      and(
        eq(sequences.workspaceId, session.workspaceId),
        eq(sequences.offerId, id),
        eq(sequences.status, "ACTIVE"),
      ),
    );

  if (activeRef) {
    return c.json(
      {
        error:
          "Cannot delete an offer referenced by an active sequence. Pause or archive the sequence first.",
        sequenceId: activeRef.id,
      },
      409,
    );
  }

  await db
    .delete(offers)
    .where(and(eq(offers.id, id), eq(offers.workspaceId, session.workspaceId)));

  return c.json({ ok: true, id }, 200);
});
