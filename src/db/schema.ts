import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// ============================================================================
// 1. Auth & Workspaces
// ============================================================================

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  image: text("image"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  sendingEnabled: integer("sending_enabled", { mode: "boolean" })
    .notNull()
    .default(false),
  dailySendCap: integer("daily_send_cap").notNull().default(50),
  hourlySendCap: integer("hourly_send_cap").notNull().default(15),
  domain: text("domain"),
  inboundDomain: text("inbound_domain"),
  domainVerifiedAt: text("domain_verified_at"),
  timezone: text("timezone").notNull().default("UTC"),
  sendWindowStart: text("send_window_start").notNull().default("08:30"),
  sendWindowEnd: text("send_window_end").notNull().default("17:30"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: text("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    activeWorkspaceId: text("active_workspace_id").references(
      () => workspaces.id,
      { onDelete: "set null" },
    ),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: text("access_token_expires_at"),
    refreshTokenExpiresAt: text("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("accounts_user_id_idx").on(table.userId),
    uniqueIndex("accounts_provider_account_uidx").on(
      table.providerId,
      table.accountId,
    ),
  ],
);

export const verifications = sqliteTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)],
);

export const workspaceMembers = sqliteTable(
  "workspace_members",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["OWNER", "ADMIN", "MEMBER"] })
      .notNull()
      .default("MEMBER"),
    senderName: text("sender_name"),
    senderEmail: text("sender_email"),
    status: text("status", { enum: ["ACTIVE", "DISABLED"] })
      .notNull()
      .default("ACTIVE"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("workspace_members_ws_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
    index("workspace_members_user_id_idx").on(table.userId),
  ],
);

export const workspaceCredentials = sqliteTable(
  "workspace_credentials",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    maskedPreview: text("masked_preview").notNull(),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("workspace_credentials_ws_kind_uidx").on(
      table.workspaceId,
      table.kind,
    ),
  ],
);

export const invitations = sqliteTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role", { enum: ["OWNER", "ADMIN", "MEMBER"] })
      .notNull()
      .default("MEMBER"),
    token: text("token").notNull().unique(),
    invitedByUserId: text("invited_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: text("expires_at").notNull(),
    acceptedAt: text("accepted_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("invitations_ws_email_idx").on(table.workspaceId, table.email),
    uniqueIndex("invitations_ws_email_open_uidx")
      .on(table.workspaceId, table.email)
      .where(sql`${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL`),
  ],
);

export const workspaceDomains = sqliteTable(
  "workspace_domains",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    resendDomainId: text("resend_domain_id"),
    sendingEnabled: integer("sending_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    receivingEnabled: integer("receiving_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    inboundSubdomain: text("inbound_subdomain"),
    verifiedAt: text("verified_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("workspace_domains_ws_domain_uidx").on(
      table.workspaceId,
      table.domain,
    ),
  ],
);

export const mailboxes = sqliteTable(
  "mailboxes",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    domainId: text("domain_id").references(() => workspaceDomains.id, {
      onDelete: "set null",
    }),
    email: text("email").notNull(),
    emailNormalized: text("email_normalized").notNull(),
    displayName: text("display_name").notNull(),
    ownership: text("ownership", { enum: ["PERSONAL", "SHARED"] })
      .notNull()
      .default("PERSONAL"),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    visibility: text("visibility", { enum: ["TEAM", "PRIVATE"] })
      .notNull()
      .default("TEAM"),
    sharedAccessMode: text("shared_access_mode", {
      enum: ["ALL_MEMBERS", "SELECTED"],
    })
      .notNull()
      .default("ALL_MEMBERS"),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    status: text("status", { enum: ["ACTIVE", "PAUSED"] })
      .notNull()
      .default("ACTIVE"),
    dailySendCap: integer("daily_send_cap").notNull().default(40),
    signatureText: text("signature_text"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("mailboxes_ws_email_uidx").on(
      table.workspaceId,
      table.emailNormalized,
    ),
    index("mailboxes_ws_owner_idx").on(
      table.workspaceId,
      table.ownerUserId,
      table.status,
    ),
  ],
);

export const mailboxMembers = sqliteTable(
  "mailbox_members",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailboxes.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    canSend: integer("can_send", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    primaryKey({ columns: [table.mailboxId, table.userId] }),
    index("mailbox_members_ws_user_idx").on(table.workspaceId, table.userId),
  ],
);

// ============================================================================
// 2. Taxonomy
// ============================================================================

export const industries = sqliteTable(
  "industries",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.slug] })],
);

export const businessTypes = sqliteTable(
  "business_types",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    industrySlug: text("industry_slug").notNull(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
    isSystem: integer("is_system", { mode: "boolean" })
      .notNull()
      .default(false),
    archivedAt: text("archived_at"),
  },
  (table) => [
    uniqueIndex("business_types_ws_ind_slug_uidx").on(
      table.workspaceId,
      table.industrySlug,
      table.slug,
    ),
    index("business_types_ws_ind_idx").on(
      table.workspaceId,
      table.industrySlug,
    ),
  ],
);

// ============================================================================
// 4. Sourcing & Imports (declared before Prospects for FK references)
// ============================================================================

export const leadSources = sqliteTable(
  "lead_sources",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    configJson: text("config_json"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastRunAt: text("last_run_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [index("lead_sources_ws_idx").on(table.workspaceId)],
);

export const sourceRuns = sqliteTable(
  "source_runs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sourceId: text("source_id")
      .notNull()
      .references(() => leadSources.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("QUEUED"),
    query: text("query"),
    paramsJson: text("params_json"),
    discoveredCount: integer("discovered_count").notNull().default(0),
    createdCount: integer("created_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    errorMessage: text("error_message"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("source_runs_ws_source_idx").on(table.workspaceId, table.sourceId),
  ],
);

export const importBatches = sqliteTable(
  "import_batches",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    uploadedByUserId: text("uploaded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    fileName: text("file_name").notNull(),
    r2Key: text("r2_key").notNull(),
    status: text("status").notNull().default("PENDING"),
    totalRows: integer("total_rows").notNull().default(0),
    processedRows: integer("processed_rows").notNull().default(0),
    createdCount: integer("created_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    columnMappingJson: text("column_mapping_json"),
    errorMessage: text("error_message"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    completedAt: text("completed_at"),
  },
  (table) => [index("import_batches_ws_idx").on(table.workspaceId)],
);

export const importRowErrors = sqliteTable(
  "import_row_errors",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    batchId: text("batch_id")
      .notNull()
      .references(() => importBatches.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    rawRowJson: text("raw_row_json"),
    errorMessage: text("error_message").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("import_row_errors_ws_batch_idx").on(
      table.workspaceId,
      table.batchId,
    ),
  ],
);

// ============================================================================
// 3. Prospects
// ============================================================================

export const prospects = sqliteTable(
  "prospects",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    businessName: text("business_name").notNull(),
    website: text("website"),
    domainNormalized: text("domain_normalized"),
    industrySlug: text("industry_slug"),
    businessTypeId: text("business_type_id").references(
      () => businessTypes.id,
      { onDelete: "set null" },
    ),
    companySize: text("company_size").notNull().default("UNKNOWN"),
    employeeCount: integer("employee_count"),
    city: text("city"),
    region: text("region"),
    countryCode: text("country_code"),
    market: text("market"),
    fit: text("fit").notNull().default("UNKNOWN"),
    priority: text("priority").notNull().default("MEDIUM"),
    stage: text("stage").notNull().default("NEW"),
    contactability: text("contactability").notNull().default("OK"),
    contactName: text("contact_name"),
    contactEmail: text("contact_email"),
    contactEmailNormalized: text("contact_email_normalized"),
    contactPhone: text("contact_phone"),
    contactRole: text("contact_role"),
    contactQuality: text("contact_quality").notNull().default("UNKNOWN"),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    sourceId: text("source_id").references(() => leadSources.id, {
      onDelete: "set null",
    }),
    sourceRunId: text("source_run_id").references(() => sourceRuns.id, {
      onDelete: "set null",
    }),
    externalPlaceId: text("external_place_id"),
    researchNote: text("research_note"),
    gateOverrideReason: text("gate_override_reason"),
    closedReason: text("closed_reason"),
    followUpDate: text("follow_up_date"),
    sourceMetadataJson: text("source_metadata_json"),
    draftJson: text("draft_json"),
    deletedAt: text("deleted_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("prospects_ws_email_active_uidx")
      .on(table.workspaceId, table.contactEmailNormalized)
      .where(sql`contact_email_normalized IS NOT NULL AND deleted_at IS NULL`),
    uniqueIndex("prospects_ws_place_active_uidx")
      .on(table.workspaceId, table.externalPlaceId)
      .where(sql`external_place_id IS NOT NULL AND deleted_at IS NULL`),
    index("prospects_ws_stage_idx").on(table.workspaceId, table.stage),
    index("prospects_ws_deleted_idx").on(table.workspaceId, table.deletedAt),
    index("prospects_ws_domain_idx").on(
      table.workspaceId,
      table.domainNormalized,
    ),
  ],
);

export const prospectOpportunities = sqliteTable(
  "prospect_opportunities",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id")
      .notNull()
      .references(() => prospects.id, { onDelete: "cascade" }),
    opportunitySlug: text("opportunity_slug").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.prospectId, table.opportunitySlug] }),
    index("prospect_opportunities_ws_slug_idx").on(
      table.workspaceId,
      table.opportunitySlug,
    ),
  ],
);

export const prospectServices = sqliteTable(
  "prospect_services",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id")
      .notNull()
      .references(() => prospects.id, { onDelete: "cascade" }),
    serviceSlug: text("service_slug").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.prospectId, table.serviceSlug] }),
    index("prospect_services_ws_slug_idx").on(
      table.workspaceId,
      table.serviceSlug,
    ),
  ],
);

export const prospectEvents = sqliteTable(
  "prospect_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id")
      .notNull()
      .references(() => prospects.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    kind: text("kind").notNull(),
    fromStage: text("from_stage"),
    toStage: text("to_stage"),
    reason: text("reason"),
    payloadJson: text("payload_json"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("prospect_events_ws_prospect_idx").on(
      table.workspaceId,
      table.prospectId,
    ),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    detailsJson: text("details_json"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("audit_logs_ws_created_idx").on(table.workspaceId, table.createdAt),
    index("audit_logs_ws_entity_idx").on(
      table.workspaceId,
      table.entityType,
      table.entityId,
    ),
  ],
);

// ============================================================================
// 5. Offers & Sequences
// ============================================================================

export const offers = sqliteTable(
  "offers",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    summary: text("summary").notNull(),
    targetIndustriesJson: text("target_industries_json")
      .notNull()
      .default("[]"),
    targetServicesJson: text("target_services_json").notNull().default("[]"),
    valueProp: text("value_prop"),
    proofPoints: text("proof_points"),
    ctaText: text("cta_text"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [index("offers_ws_idx").on(table.workspaceId)],
);

export const sequences = sqliteTable(
  "sequences",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    offerId: text("offer_id").references(() => offers.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status", {
      enum: ["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"],
    })
      .notNull()
      .default("DRAFT"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [index("sequences_ws_status_idx").on(table.workspaceId, table.status)],
);

export const sequenceSteps = sqliteTable(
  "sequence_steps",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sequenceId: text("sequence_id")
      .notNull()
      .references(() => sequences.id, { onDelete: "cascade" }),
    stepOrder: integer("step_order").notNull(),
    delayDays: integer("delay_days").notNull().default(0),
    channel: text("channel").notNull().default("EMAIL"),
    subjectTemplate: text("subject_template").notNull(),
    bodyTemplate: text("body_template").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("sequence_steps_ws_seq_order_uidx").on(
      table.workspaceId,
      table.sequenceId,
      table.stepOrder,
    ),
  ],
);

export const enrollments = sqliteTable(
  "enrollments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sequenceId: text("sequence_id")
      .notNull()
      .references(() => sequences.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id")
      .notNull()
      .references(() => prospects.id, { onDelete: "cascade" }),
    status: text("status", {
      enum: [
        "ACTIVE",
        "PAUSED",
        "COMPLETED",
        "STOPPED",
        "BOUNCED",
        "REPLIED",
        "UNSUBSCRIBED",
      ],
    })
      .notNull()
      .default("ACTIVE"),
    currentStepOrder: integer("current_step_order").notNull().default(1),
    workflowInstanceId: text("workflow_instance_id"),
    nextSendAt: text("next_send_at"),
    enrolledByUserId: text("enrolled_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    mailboxId: text("mailbox_id").references(() => mailboxes.id, {
      onDelete: "set null",
    }),
    enrolledAt: text("enrolled_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    pausedAt: text("paused_at"),
    completedAt: text("completed_at"),
    stoppedReason: text("stopped_reason"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("enrollments_ws_prospect_active_uidx")
      .on(table.workspaceId, table.prospectId)
      .where(sql`status = 'ACTIVE'`),
    index("enrollments_ws_seq_status_idx").on(
      table.workspaceId,
      table.sequenceId,
      table.status,
    ),
  ],
);

// ============================================================================
// 6. Messaging, Inbox & Webhooks
// ============================================================================

export const threads = sqliteTable(
  "threads",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id").references(() => prospects.id, {
      onDelete: "set null",
    }),
    enrollmentId: text("enrollment_id").references(() => enrollments.id, {
      onDelete: "set null",
    }),
    assignedUserId: text("assigned_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    mailboxId: text("mailbox_id").references(() => mailboxes.id, {
      onDelete: "set null",
    }),
    subject: text("subject"),
    contactEmail: text("contact_email"),
    contactEmailNormalized: text("contact_email_normalized"),
    status: text("status", {
      enum: ["OPEN", "WAITING", "REPLIED", "SNOOZED", "CLOSED", "BOUNCED"],
    })
      .notNull()
      .default("OPEN"),
    lastMessageAt: text("last_message_at"),
    lastMessagePreview: text("last_message_preview"),
    unreadCount: integer("unread_count").notNull().default(0),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("threads_ws_status_last_msg_idx").on(
      table.workspaceId,
      table.status,
      table.lastMessageAt,
    ),
    index("threads_ws_prospect_idx").on(table.workspaceId, table.prospectId),
    index("threads_ws_assigned_idx").on(
      table.workspaceId,
      table.assignedUserId,
    ),
    index("threads_ws_mailbox_last_msg_idx").on(
      table.workspaceId,
      table.mailboxId,
      table.lastMessageAt,
    ),
  ],
);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id").references(() => prospects.id, {
      onDelete: "set null",
    }),
    enrollmentId: text("enrollment_id").references(() => enrollments.id, {
      onDelete: "set null",
    }),
    sequenceStepId: text("sequence_step_id").references(
      () => sequenceSteps.id,
      { onDelete: "set null" },
    ),
    sentByUserId: text("sent_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    mailboxId: text("mailbox_id").references(() => mailboxes.id, {
      onDelete: "set null",
    }),
    direction: text("direction", { enum: ["OUTBOUND", "INBOUND"] }).notNull(),
    channel: text("channel").notNull().default("EMAIL"),
    fromEmail: text("from_email").notNull(),
    toEmail: text("to_email").notNull(),
    subject: text("subject"),
    bodyText: text("body_text"),
    bodyHtml: text("body_html"),
    providerMessageId: text("provider_message_id"),
    messageIdHeader: text("message_id_header"),
    inReplyTo: text("in_reply_to"),
    referencesHeader: text("references_header"),
    status: text("status", {
      enum: [
        "QUEUED",
        "SENT",
        "DELIVERED",
        "OPENED",
        "CLICKED",
        "BOUNCED",
        "FAILED",
        "RECEIVED",
      ],
    })
      .notNull()
      .default("QUEUED"),
    errorMessage: text("error_message"),
    sentAt: text("sent_at"),
    receivedAt: text("received_at"),
    openedAt: text("opened_at"),
    clickedAt: text("clicked_at"),
    bouncedAt: text("bounced_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index("messages_ws_thread_idx").on(table.workspaceId, table.threadId),
    index("messages_ws_provider_msg_idx").on(
      table.workspaceId,
      table.providerMessageId,
    ),
    index("messages_ws_mailbox_sent_idx").on(
      table.workspaceId,
      table.mailboxId,
      table.direction,
      table.sentAt,
    ),
  ],
);

export const suppressions = sqliteTable(
  "suppressions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    emailNormalized: text("email_normalized").notNull(),
    reason: text("reason", {
      enum: [
        "UNSUBSCRIBED",
        "BOUNCED",
        "COMPLAINT",
        "DO_NOT_CONTACT",
        "MANUAL",
      ],
    }).notNull(),
    source: text("source"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("suppressions_ws_email_uidx").on(
      table.workspaceId,
      table.emailNormalized,
    ),
  ],
);

export const webhookEvents = sqliteTable(
  "webhook_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    eventType: text("event_type").notNull(),
    payloadJson: text("payload_json").notNull(),
    status: text("status").notNull().default("PROCESSED"),
    processedAt: text("processed_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    uniqueIndex("webhook_events_ws_provider_event_uidx").on(
      table.workspaceId,
      table.providerEventId,
    ),
  ],
);
