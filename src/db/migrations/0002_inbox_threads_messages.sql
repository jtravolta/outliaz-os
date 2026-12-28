ALTER TABLE `threads` ADD COLUMN `assigned_user_id` text REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null;
ALTER TABLE `threads` ADD COLUMN `last_message_preview` text;
CREATE INDEX `threads_ws_assigned_idx` ON `threads` (`workspace_id`,`assigned_user_id`);

ALTER TABLE `messages` ADD COLUMN `sent_by_user_id` text REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null;
ALTER TABLE `messages` ADD COLUMN `message_id_header` text;
ALTER TABLE `messages` ADD COLUMN `references_header` text;
ALTER TABLE `messages` ADD COLUMN `clicked_at` text;
