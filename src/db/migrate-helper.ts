import initialMigrationSql from "./migrations/0001_initial.sql?raw";
import inboxMigrationSql from "./migrations/0002_inbox_threads_messages.sql?raw";
import objectBlobsMigrationSql from "./migrations/0003_object_blobs_fallback.sql?raw";
import mailboxesMigrationSql from "./migrations/0004_mailboxes_and_domains.sql?raw";
import invitationRevocationMigrationSql from "./migrations/0005_invitation_revocation_and_dedupe.sql?raw";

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

  if (!existing) {
    const statements = splitSqlStatements(initialMigrationSql);
    await d1.batch(statements.map((stmt) => d1.prepare(stmt)));
  }

  const threadCols = await d1
    .prepare("PRAGMA table_info(threads)")
    .all<{ name: string }>();
  const threadColNames = new Set(
    (threadCols.results ?? []).map((col) => col.name),
  );

  if (!threadColNames.has("assigned_user_id")) {
    const statements = splitSqlStatements(inboxMigrationSql);
    await d1.batch(statements.map((stmt) => d1.prepare(stmt)));
  }

  const blobStmts = splitSqlStatements(objectBlobsMigrationSql);
  if (blobStmts.length > 0) {
    await d1.batch(blobStmts.map((stmt) => d1.prepare(stmt)));
  }

  if (!threadColNames.has("mailbox_id")) {
    const mailboxStmts = splitSqlStatements(mailboxesMigrationSql);
    if (mailboxStmts.length > 0) {
      await d1.batch(mailboxStmts.map((stmt) => d1.prepare(stmt)));
    }
  }

  const invCols = await d1
    .prepare("PRAGMA table_info(invitations)")
    .all<{ name: string }>();
  const invColNames = new Set(
    (invCols.results ?? []).map((col) => col.name),
  );

  if (!invColNames.has("revoked_at")) {
    const invStmts = splitSqlStatements(invitationRevocationMigrationSql);
    if (invStmts.length > 0) {
      await d1.batch(invStmts.map((stmt) => d1.prepare(stmt)));
    }
  }
}
