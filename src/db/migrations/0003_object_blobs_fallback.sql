-- Fallback D1 blob storage when R2 (FILES binding) is not yet enabled on the Cloudflare account
CREATE TABLE IF NOT EXISTS object_blobs (
  key TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
