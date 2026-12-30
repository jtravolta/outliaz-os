-- 1. Add nullable revoked_at timestamp (derives PENDING / ACCEPTED / REVOKED / EXPIRED)
ALTER TABLE `invitations` ADD COLUMN `revoked_at` text;

-- 2. Remove older duplicate open invitations per (workspace_id, email), keeping newest
DELETE FROM `invitations`
WHERE `accepted_at` IS NULL
  AND `revoked_at` IS NULL
  AND `id` NOT IN (
    SELECT `id` FROM (
      SELECT
        `id`,
        ROW_NUMBER() OVER (
          PARTITION BY `workspace_id`, `email`
          ORDER BY `created_at` DESC, `id` DESC
        ) AS `rn`
      FROM `invitations`
      WHERE `accepted_at` IS NULL AND `revoked_at` IS NULL
    )
    WHERE `rn` = 1
  );

-- 3. Enforce at most one open (unaccepted, unrevoked) invitation per (workspace_id, email)
CREATE UNIQUE INDEX IF NOT EXISTS `invitations_ws_email_open_uidx`
  ON `invitations` (`workspace_id`, `email`)
  WHERE `accepted_at` IS NULL AND `revoked_at` IS NULL;
