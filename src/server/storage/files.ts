import type { Env } from "../env";

/**
 * Stores workspace-scoped text objects in R2 (`env.FILES`) when bound,
 * falling back transparently to D1 (`object_blobs`) on Cloudflare accounts
 * where R2 has not been enabled yet.
 */
export async function putWorkspaceObject(
  env: Env,
  key: string,
  content: string,
  options?: R2PutOptions,
): Promise<void> {
  if (env.FILES) {
    await env.FILES.put(key, content, options);
    return;
  }

  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS object_blobs (key TEXT PRIMARY KEY, content TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  ).run();
  await env.DB.prepare(
    "INSERT INTO object_blobs (key, content, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
  )
    .bind(key, content, new Date().toISOString())
    .run();
}

export async function getWorkspaceObjectText(
  env: Env,
  key: string,
): Promise<string | null> {
  if (env.FILES) {
    const obj = await env.FILES.get(key);
    return obj ? await obj.text() : null;
  }

  try {
    const row = await env.DB.prepare(
      "SELECT content FROM object_blobs WHERE key = ?1",
    )
      .bind(key)
      .first<{ content: string }>();
    return row?.content ?? null;
  } catch {
    return null;
  }
}
