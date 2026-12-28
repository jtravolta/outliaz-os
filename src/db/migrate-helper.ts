import initialMigrationSql from "./migrations/0001_initial.sql?raw";

function splitSqlStatements(sqlText: string): string[] {
  const withoutComments = sqlText
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  return withoutComments
    .split(";")
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);
}

/**
 * Applies the D1 schema migrations idempotently to the given D1Database.
 * Intended for Worker integration tests and local dev bootstrap.
 */
export async function applyMigrations(d1: D1Database): Promise<void> {
  const existing = await d1
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workspaces'",
    )
    .first<{ name: string }>();

  if (existing) {
    return;
  }

  const statements = splitSqlStatements(initialMigrationSql);
  const prepared = statements.map((stmt) => d1.prepare(stmt));
  await d1.batch(prepared);
}
