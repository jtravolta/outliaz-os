export interface Env {
  DB: D1Database;
  FILES?: R2Bucket;
  IMPORT_QUEUE?: Queue;
  SEQUENCE_WORKFLOW: Workflow;
  ASSETS: Fetcher;
  BETTER_AUTH_SECRET?: string;
  APP_ENCRYPTION_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TRACKING_SECRET?: string;
  BOOTSTRAP_OWNER_EMAIL?: string;
  SYSTEM_RESEND_API_KEY?: string;
  SYSTEM_FROM_EMAIL?: string;
  MOCK_PROVIDERS?: string;
}

export type LogLevel = "info" | "warn" | "error";

export function log(
  level: LogLevel,
  event: string,
  meta?: Record<string, unknown>,
): void {
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...(meta ?? {}),
  });

  if (level === "error") {
    console.error(payload);
  } else if (level === "warn") {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}
