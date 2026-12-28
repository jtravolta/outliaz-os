CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` text,
	`refresh_token_expires_at` text,
	`scope` text,
	`password` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `accounts_user_id_idx` ON `accounts` (`user_id`);
CREATE UNIQUE INDEX `accounts_provider_account_uidx` ON `accounts` (`provider_id`,`account_id`);
CREATE TABLE `audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`actor_user_id` text,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text,
	`details_json` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE INDEX `audit_logs_ws_created_idx` ON `audit_logs` (`workspace_id`,`created_at`);
CREATE INDEX `audit_logs_ws_entity_idx` ON `audit_logs` (`workspace_id`,`entity_type`,`entity_id`);
CREATE TABLE `business_types` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`industry_slug` text NOT NULL,
	`slug` text NOT NULL,
	`label` text NOT NULL,
	`is_system` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `business_types_ws_ind_slug_uidx` ON `business_types` (`workspace_id`,`industry_slug`,`slug`);
CREATE INDEX `business_types_ws_ind_idx` ON `business_types` (`workspace_id`,`industry_slug`);
CREATE TABLE `enrollments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`sequence_id` text NOT NULL,
	`prospect_id` text NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`current_step_order` integer DEFAULT 1 NOT NULL,
	`workflow_instance_id` text,
	`next_send_at` text,
	`enrolled_by_user_id` text,
	`enrolled_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`paused_at` text,
	`completed_at` text,
	`stopped_reason` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sequence_id`) REFERENCES `sequences`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prospect_id`) REFERENCES `prospects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`enrolled_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE UNIQUE INDEX `enrollments_ws_prospect_active_uidx` ON `enrollments` (`workspace_id`,`prospect_id`) WHERE status = 'ACTIVE';
CREATE INDEX `enrollments_ws_seq_status_idx` ON `enrollments` (`workspace_id`,`sequence_id`,`status`);
CREATE TABLE `import_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`uploaded_by_user_id` text,
	`file_name` text NOT NULL,
	`r2_key` text NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`total_rows` integer DEFAULT 0 NOT NULL,
	`processed_rows` integer DEFAULT 0 NOT NULL,
	`created_count` integer DEFAULT 0 NOT NULL,
	`updated_count` integer DEFAULT 0 NOT NULL,
	`duplicate_count` integer DEFAULT 0 NOT NULL,
	`error_count` integer DEFAULT 0 NOT NULL,
	`column_mapping_json` text,
	`error_message` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`completed_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE INDEX `import_batches_ws_idx` ON `import_batches` (`workspace_id`);
CREATE TABLE `import_row_errors` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`batch_id` text NOT NULL,
	`row_number` integer NOT NULL,
	`raw_row_json` text,
	`error_message` text NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `import_row_errors_ws_batch_idx` ON `import_row_errors` (`workspace_id`,`batch_id`);
CREATE TABLE `industries` (
	`workspace_id` text NOT NULL,
	`slug` text NOT NULL,
	`label` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `slug`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text DEFAULT 'MEMBER' NOT NULL,
	`token` text NOT NULL,
	`invited_by_user_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`accepted_at` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `invitations_token_unique` ON `invitations` (`token`);
CREATE INDEX `invitations_ws_email_idx` ON `invitations` (`workspace_id`,`email`);
CREATE TABLE `lead_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`config_json` text,
	`enabled` integer DEFAULT 1 NOT NULL,
	`last_run_at` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `lead_sources_ws_idx` ON `lead_sources` (`workspace_id`);
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`prospect_id` text,
	`enrollment_id` text,
	`sequence_step_id` text,
	`direction` text NOT NULL,
	`channel` text DEFAULT 'EMAIL' NOT NULL,
	`from_email` text NOT NULL,
	`to_email` text NOT NULL,
	`subject` text,
	`body_text` text,
	`body_html` text,
	`provider_message_id` text,
	`in_reply_to` text,
	`status` text DEFAULT 'QUEUED' NOT NULL,
	`error_message` text,
	`sent_at` text,
	`received_at` text,
	`opened_at` text,
	`bounced_at` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prospect_id`) REFERENCES `prospects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`enrollment_id`) REFERENCES `enrollments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`sequence_step_id`) REFERENCES `sequence_steps`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE INDEX `messages_ws_thread_idx` ON `messages` (`workspace_id`,`thread_id`);
CREATE INDEX `messages_ws_provider_msg_idx` ON `messages` (`workspace_id`,`provider_message_id`);
CREATE TABLE `offers` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`summary` text NOT NULL,
	`target_industries_json` text DEFAULT '[]' NOT NULL,
	`target_services_json` text DEFAULT '[]' NOT NULL,
	`value_prop` text,
	`proof_points` text,
	`cta_text` text,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `offers_ws_idx` ON `offers` (`workspace_id`);
CREATE TABLE `prospect_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`prospect_id` text NOT NULL,
	`actor_user_id` text,
	`kind` text NOT NULL,
	`from_stage` text,
	`to_stage` text,
	`reason` text,
	`payload_json` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prospect_id`) REFERENCES `prospects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE INDEX `prospect_events_ws_prospect_idx` ON `prospect_events` (`workspace_id`,`prospect_id`);
CREATE TABLE `prospect_opportunities` (
	`workspace_id` text NOT NULL,
	`prospect_id` text NOT NULL,
	`opportunity_slug` text NOT NULL,
	PRIMARY KEY(`prospect_id`, `opportunity_slug`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prospect_id`) REFERENCES `prospects`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `prospect_opportunities_ws_slug_idx` ON `prospect_opportunities` (`workspace_id`,`opportunity_slug`);
CREATE TABLE `prospect_services` (
	`workspace_id` text NOT NULL,
	`prospect_id` text NOT NULL,
	`service_slug` text NOT NULL,
	PRIMARY KEY(`prospect_id`, `service_slug`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prospect_id`) REFERENCES `prospects`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `prospect_services_ws_slug_idx` ON `prospect_services` (`workspace_id`,`service_slug`);
CREATE TABLE `prospects` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`business_name` text NOT NULL,
	`website` text,
	`domain_normalized` text,
	`industry_slug` text,
	`business_type_id` text,
	`company_size` text DEFAULT 'UNKNOWN' NOT NULL,
	`employee_count` integer,
	`city` text,
	`region` text,
	`country_code` text,
	`market` text,
	`fit` text DEFAULT 'UNKNOWN' NOT NULL,
	`priority` text DEFAULT 'MEDIUM' NOT NULL,
	`stage` text DEFAULT 'NEW' NOT NULL,
	`contactability` text DEFAULT 'OK' NOT NULL,
	`contact_name` text,
	`contact_email` text,
	`contact_email_normalized` text,
	`contact_phone` text,
	`contact_role` text,
	`contact_quality` text DEFAULT 'UNKNOWN' NOT NULL,
	`owner_user_id` text,
	`source_id` text,
	`source_run_id` text,
	`external_place_id` text,
	`research_note` text,
	`gate_override_reason` text,
	`closed_reason` text,
	`follow_up_date` text,
	`source_metadata_json` text,
	`draft_json` text,
	`deleted_at` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`business_type_id`) REFERENCES `business_types`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_id`) REFERENCES `lead_sources`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_run_id`) REFERENCES `source_runs`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE UNIQUE INDEX `prospects_ws_email_active_uidx` ON `prospects` (`workspace_id`,`contact_email_normalized`) WHERE contact_email_normalized IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX `prospects_ws_place_active_uidx` ON `prospects` (`workspace_id`,`external_place_id`) WHERE external_place_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX `prospects_ws_stage_idx` ON `prospects` (`workspace_id`,`stage`);
CREATE INDEX `prospects_ws_deleted_idx` ON `prospects` (`workspace_id`,`deleted_at`);
CREATE INDEX `prospects_ws_domain_idx` ON `prospects` (`workspace_id`,`domain_normalized`);
CREATE TABLE `sequence_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`sequence_id` text NOT NULL,
	`step_order` integer NOT NULL,
	`delay_days` integer DEFAULT 0 NOT NULL,
	`channel` text DEFAULT 'EMAIL' NOT NULL,
	`subject_template` text NOT NULL,
	`body_template` text NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sequence_id`) REFERENCES `sequences`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `sequence_steps_ws_seq_order_uidx` ON `sequence_steps` (`workspace_id`,`sequence_id`,`step_order`);
CREATE TABLE `sequences` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`offer_id` text,
	`name` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'DRAFT' NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`offer_id`) REFERENCES `offers`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE INDEX `sequences_ws_status_idx` ON `sequences` (`workspace_id`,`status`);
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` text NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`active_workspace_id` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`active_workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE UNIQUE INDEX `sessions_token_unique` ON `sessions` (`token`);
CREATE INDEX `sessions_user_id_idx` ON `sessions` (`user_id`);
CREATE TABLE `source_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_id` text NOT NULL,
	`status` text DEFAULT 'QUEUED' NOT NULL,
	`query` text,
	`params_json` text,
	`discovered_count` integer DEFAULT 0 NOT NULL,
	`created_count` integer DEFAULT 0 NOT NULL,
	`duplicate_count` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`started_at` text,
	`completed_at` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_id`) REFERENCES `lead_sources`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `source_runs_ws_source_idx` ON `source_runs` (`workspace_id`,`source_id`);
CREATE TABLE `suppressions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`email` text NOT NULL,
	`email_normalized` text NOT NULL,
	`reason` text NOT NULL,
	`source` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `suppressions_ws_email_uidx` ON `suppressions` (`workspace_id`,`email_normalized`);
CREATE TABLE `threads` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`prospect_id` text,
	`enrollment_id` text,
	`subject` text,
	`contact_email` text,
	`contact_email_normalized` text,
	`status` text DEFAULT 'OPEN' NOT NULL,
	`last_message_at` text,
	`unread_count` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`prospect_id`) REFERENCES `prospects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`enrollment_id`) REFERENCES `enrollments`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE INDEX `threads_ws_status_last_msg_idx` ON `threads` (`workspace_id`,`status`,`last_message_at`);
CREATE INDEX `threads_ws_prospect_idx` ON `threads` (`workspace_id`,`prospect_id`);
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT 0 NOT NULL,
	`image` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL
);

CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);
CREATE TABLE `verifications` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL
);

CREATE INDEX `verifications_identifier_idx` ON `verifications` (`identifier`);
CREATE TABLE `webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_event_id` text NOT NULL,
	`event_type` text NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'PROCESSED' NOT NULL,
	`processed_at` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `webhook_events_ws_provider_event_uidx` ON `webhook_events` (`workspace_id`,`provider_event_id`);
CREATE TABLE `workspace_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`ciphertext` text NOT NULL,
	`iv` text NOT NULL,
	`masked_preview` text NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `workspace_credentials_ws_kind_uidx` ON `workspace_credentials` (`workspace_id`,`kind`);
CREATE TABLE `workspace_members` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'MEMBER' NOT NULL,
	`sender_name` text,
	`sender_email` text,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `workspace_members_ws_user_uidx` ON `workspace_members` (`workspace_id`,`user_id`);
CREATE INDEX `workspace_members_user_id_idx` ON `workspace_members` (`user_id`);
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`sending_enabled` integer DEFAULT 0 NOT NULL,
	`daily_send_cap` integer DEFAULT 50 NOT NULL,
	`hourly_send_cap` integer DEFAULT 15 NOT NULL,
	`domain` text,
	`inbound_domain` text,
	`domain_verified_at` text,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`send_window_start` text DEFAULT '08:30' NOT NULL,
	`send_window_end` text DEFAULT '17:30' NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL
);

CREATE UNIQUE INDEX `workspaces_slug_unique` ON `workspaces` (`slug`);