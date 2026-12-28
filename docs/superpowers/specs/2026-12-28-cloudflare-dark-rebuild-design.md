# Outliaz OS — Cloudflare Dark-Mode Rebuild Design

**Date:** 2026-12-28  
**Repository:** `jtravolta/outliaz-os`  
**Target Branch:** `rebuild/cloudflare-dark` (clean-slate rebuild; removes legacy Next.js app, Drizzle/Prisma split, and `light/` prototype)  
**Visual Reference:** `docs/superpowers/specs/assets/outliaz-dark-mockup.html`  
**Status:** Ready for user approval  

---

## 1. Intent & Why

Rebuild Outliaz OS from a clean slate into a fast, cohesive, end-to-end outbound platform for **small agency teams (2–10 seats per workspace)** running natively on **Cloudflare Workers**.

The previous codebase accumulated two competing ORMs (Drizzle + partial Prisma migration), an unstyled `main` branch, a cramped UI shell, a throwaway `light/` HTML prototype, and external Supabase/Next.js overhead. This rebuild replaces that split with:
- A single, edge-native Cloudflare stack (**React + Vite + Hono on Workers + D1 + R2 + Workflows/Queues + Better Auth**).
- A **pure dark-mode** operational workspace with minimalist horizontal top navigation, layered obsidian/zinc surface depth, restrained Outliaz warm-orange (`#FF5028`) key accents, generous whitespace, and clean human-facing copy.
- Strict preservation of the canonical agency prospecting rules in `TAXONOMY.md` (17 industries, extensible business types, 14 opportunities → 15 suggested services, 11 pipeline stages, enforced research/qualification/enrollment gates, and separate contactability axis).

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **End-to-end agency outbound loop:** Lead sourcing (CSV/JSON/JSONL R2 imports + Apify actor connector + signed webhook ingest + manual entry) → human research & qualification gates → canonical offers & multi-step sequences → Resend outbound delivery → real-time Resend Inbound reply inbox & bounce/complaint handling → team collaboration & reporting.
- **Multi-workspace agency deployment (2–10 seats per workspace):** Shared workspaces with `OWNER`, `ADMIN`, and `MEMBER` roles; seat assignment on prospects and reply threads; Google OAuth + email magic-link invites; per-workspace encrypted provider credentials (Resend, Apify, ingest webhook) managed by each workspace `OWNER` in Settings.
- **Pure dark-mode minimalist UI:** Approved visual direction in `docs/superpowers/specs/assets/outliaz-dark-mockup.html` — sticky translucent top bar (no permanent left sidebar), 5 primary tabs (**Prospects**, **Inbox**, **Sequences**, **Sourcing**, **Reports**), generous gutters and row spacing, layered obsidian surfaces (`#08080A` canvas, `#111115` elevated cards, `#0B0B0E` recessed wells), restrained `#FF5028` accent, `IBM Plex Sans`, centered `880px` prospect detail modal, and `⌘K` quick jump.
- **Human-facing copy everywhere:** Zero internal infrastructure or enum jargon (`D1`, `R2`, `Svix`, `Workflows`, `TAXONOMY.md`, `OUTDATED_WEBSITE`) exposed in UI labels; raw slugs live in storage/APIs while the UI renders clean labels.
- **Safe-by-default outbound guardrails:** Workspace-level sending kill-switch (default paused until explicitly enabled), workspace-wide daily sending ramp, hourly cap, suppression list, unsubscribe links, and `MOCK_PROVIDERS=true` mode for local dev and testing.
- **100% local-first Cloudflare dev experience:** Full stack runs locally via Wrangler/Miniflare (emulating Workers, D1, R2, Queues, Workflows) with mock providers so tests and previews never require external credentials.

### Non-Goals
- **No light mode** and no standalone `light/` HTML prototype (deleted on `rebuild/cloudflare-dark`; `jtravolta/outliaz-outbound` already detached).
- **No self-serve public signup or Stripe billing** in v1 (invite-only workspaces).
- **No IMAP socket polling** (replaced by Resend Inbound Webhooks).
- **No in-app AI email generation or automated fake research** (research notes and opportunity selections remain human-verified).
- **No multi-mailbox OAuth sender rotation** in v1 (per-seat `From` addresses on each workspace's verified Resend domain).

### Anti-Goals (Failure Conditions)
- Silent row loss during CSV/JSON imports or fabricating missing fields (e.g., guessing country from filename or marking unresearched leads qualified).
- Any email sent while a workspace's kill-switch is paused, to a suppressed/bounced/unsubscribed contact, or after a prospect replies.
- Cross-workspace data leakage (every query, R2 key, webhook, and credential must be strictly scoped to `workspace_id`).
- Exposing raw database slugs or Cloudflare/provider plumbing terms in end-user UI copy.

---

## 3. Approaches Considered

1. **Approach 1 — Cloudflare-Native Full-Stack (Selected):** `React + Vite + Hono` on Cloudflare Workers (Static Assets + API Worker) + `D1` (SQLite + Drizzle ORM) + `R2` (import/export object storage) + `Cloudflare Workflows & Queues` (durable multi-step sequences & chunked imports) + `Better Auth` (Google OAuth + magic-link invites on D1) + `Resend` (outbound API + Resend Inbound Webhooks).
   - *Trade-offs:* Uses SQLite/D1 instead of Postgres, which requires explicit join tables for multi-select taxonomy fields, but eliminates cross-vendor ops, unlocks zero-config local Miniflare emulation, and delivers fast edge latency.
2. **Approach 2 — Hybrid Next.js (`vinext`) + Hyperdrive → Supabase Postgres + Supabase Auth (Rejected):** Keeps Next.js and Postgres, but maintains two cloud vendors (Cloudflare + Supabase) and relies on the newer `vinext` runtime adapter.
3. **Approach 3 — React + Vite + Hono on Workers + Hyperdrive → External Postgres (Rejected):** Leaner than Next.js, but still requires operating and migrating an external Postgres instance outside Cloudflare.

**Why Approach 1 won:** Running natively on Cloudflare with Resend handling both outbound sending and inbound reply webhooks gives a single clean stack with fast local emulation and zero cross-vendor database glue.

---

## 4. Architecture & System Design

### 4.1 Runtime & Topology (Single Worker + Bindings)
- **Web Frontend:** React 19 + TypeScript + Vite SPA served via Cloudflare Workers Static Assets (`not_found_handling: "single-page-application"`). Styled with Vanilla CSS design tokens matching `docs/superpowers/specs/assets/outliaz-dark-mockup.html`.
- **API & Webhooks:** Hono mounted on `/api/*` and `/webhooks/*` inside the same Cloudflare Worker, sharing TypeScript types and Zod schemas with the frontend.
- **Bindings (`wrangler.jsonc`):**
  - `DB` — Cloudflare **D1** (single Drizzle SQLite schema + SQL migrations).
  - `FILES` — Cloudflare **R2** bucket for staged CSV/JSON/JSONL lead uploads (keyed `workspaces/:workspaceId/imports/:batchId`), downloadable error reports, and prospect CSV exports.
  - `IMPORT_QUEUE` — Cloudflare **Queue** for chunked 500-row import batches and Apify dataset ingestion.
  - `SEQUENCE_WORKFLOW` — Cloudflare **Workflow** for durable multi-step sequence execution (`step.sleep`, pre-send gate & kill-switch checks before every step).
  - `ASSETS` — Workers Static Assets binding for the SPA.
  - **Observability:** `observability.enabled: true` and `observability.traces.enabled: true` with structured JSON logs.
  - **Deployment-level Worker Secrets:** `BETTER_AUTH_SECRET`, `APP_ENCRYPTION_KEY` (32-byte key for Web Crypto AES-256-GCM encryption of per-workspace provider credentials in D1), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TRACKING_SECRET` (signs `/u/:token` unsubscribe links), `BOOTSTRAP_OWNER_EMAIL` (gates first-workspace bootstrap), and optional platform fallback `SYSTEM_RESEND_API_KEY` (for magic-link auth emails before a workspace configures its own Resend key).

### 4.2 Multi-Workspace Auth, Invites & Encrypted Credentials
- **Auth (Better Auth on D1):** Google OAuth + Email Magic Link. Public open registration is disabled.
- **Bootstrap (Builder Call):** When `users` is empty, only `BOOTSTRAP_OWNER_EMAIL` can sign in to create the initial workspace and `OWNER` membership—preventing first-user takeover on a public Workers URL.
- **Multi-workspace memberships:** `workspace_members` links `user_id` ↔ `workspace_id` with `role ∈ {OWNER, ADMIN, MEMBER}`, `sender_name`, and `sender_email` (on the workspace's verified domain). Sessions track `activeWorkspaceId`, and users belonging to multiple workspaces can switch from the top bar.
- **Roles:**
  - `OWNER`: Full control, workspace/domain settings, encrypted provider credentials (Resend API key, Resend webhook secret, Apify token, ingest webhook secret), sending kill-switch, user removal, gate overrides.
  - `ADMIN`: Invite/manage members, sending kill-switch, gate overrides (with ≥10 char audit reason), sequence activation, full CRUD.
  - `MEMBER`: Research, qualify, assign/work prospects, enroll in active sequences, reply in shared inbox, create/edit offers and drafts, view reports.
- **Per-Workspace Encrypted Credentials:** Stored in `workspace_credentials` (`workspace_id`, `kind ∈ {RESEND_API_KEY, RESEND_WEBHOOK_SECRET, APIFY_TOKEN, WEBHOOK_INGEST_SECRET}`, `ciphertext`, `iv`, `masked_preview`, `updated_at`) using Web Crypto `AES-GCM` with `APP_ENCRYPTION_KEY`. API responses return only `masked_preview` (never plaintext). Every API/webhook handler enforces `workspace_id` isolation.

### 4.3 Canonical Domain Model (D1 / SQLite)
Greenfield D1 database (**Builder Call:** no legacy Postgres/Supabase migration required—previous hosted DB had 0 prospects and sending was never enabled). Preserves every rule in `TAXONOMY.md`:
- **Workspaces & Auth:** `workspaces` (`sending_enabled` default `0`, `daily_send_cap`, `hourly_send_cap`, `domain`, `inbound_domain`, `domain_verified_at`, `timezone` default `UTC`, `send_window_start` default `08:30`, `send_window_end` default `17:30`), `workspace_members`, `workspace_credentials`, `users`, `sessions`, `accounts`, `verifications`, `invitations`.
- **Taxonomy:** `industries` (17 fixed slugs, rename-only by `ADMIN+`), `business_types` (62 seeded system types per workspace + user-extensible per industry, immutable industry link).
- **Prospects:** `prospects` (one record per company per workspace; normalized `domain`, `contact_email_normalized`, `external_place_id` for dedupe; `industry_slug`, `business_type_id`, `company_size`, `city`, `region`, `country_code`, `market`, `fit`, `priority`, `stage`, `contactability`, `contact_name`, `contact_role`, `contact_quality`, `owner_user_id`, `research_note`, `gate_override_reason`, `closed_reason`, `follow_up_date`, `source_metadata_json`, `draft_json`), plus junction tables `prospect_opportunities` and `prospect_services`, `prospect_events` (timeline), and `audit_logs`.
- **Sourcing & Imports:** `lead_sources` (Apify actor config, Webhook source, CSV/JSON upload), `source_runs`, `import_batches` (R2 object key, target country, field mapping JSON, status, counts: imported/duplicate/invalid/skipped), `import_row_errors` (source row/line number + reason for downloadable error CSV).
- **Offers & Sequences:** `offers` (name, summary, value prop, scope, linked canonical services), `sequences`, `sequence_steps` (position, delay business days, subject/body template, offer link), `enrollments` (unique active enrollment per prospect, Workflow instance ID, `enrolled_by_user_id`, status: `ACTIVE | PAUSED | COMPLETED | STOPPED`).
- **Messaging & Inbox:** `messages` (outbound + inbound threaded via `message_id` / `in_reply_to`, Resend email ID, sender seat ID, status, `opened_at`, `clicked_at`), `threads` (assigned seat, status: `OPEN | WAITING | CLOSED | BOUNCED`, unread flag, last message preview), `suppressions` (workspace-scoped email/domain blocklist + deleted-email tombstones).

### 4.4 Enforced Pipeline Gates & Invariants (Server + UI)
Implemented in a shared pure domain module (`src/shared/gates.ts`) and enforced server-side on every mutation:
1. **Research Gate (`NEW → RESEARCHED`):** `industry`, `business_type`, `company_size ≠ UNKNOWN`, ≥1 non-`UNKNOWN` opportunity, `fit ≠ UNKNOWN`, `country_code`, `contact_name`, `contact_role` all set. **Not overridable.**
2. **Qualification Gate (`RESEARCHED → QUALIFIED`):** Research gate + `fit ∈ {STRONG, GOOD}` + ≥1 potential service + `priority ∈ {HIGH, MEDIUM}` + `contact_email` present + `contact_quality ≠ BOUNCED` + `contactability = OK` + not suppressed. **Overridable only by `ADMIN+` with reason ≥10 chars (audit-logged).**
3. **Enrollment Gate:** `stage ∈ {QUALIFIED, CONTACTED, FOLLOW_UP}` + `priority ∉ {LOW, DISQUALIFIED}` + `fit ∉ {POOR, UNKNOWN}` + email present + `contactability = OK` + not suppressed + no active enrollment.
4. **Invariants:**
   - Setting `priority = DISQUALIFIED` forces `stage = DISQUALIFIED`, requires `closed_reason` (≥3 chars), and immediately stops any active sequence enrollment/workflow.
   - `LOST` and `DISQUALIFIED` require `closed_reason` (≥3 chars).
   - Transition matrix (`TAXONOMY.md` §14) strictly enforced; `REPLIED → CONTACTED` re-opens enrollment eligibility.
   - Opportunity → Service suggestion map implements `TAXONOMY.md` §6 exactly.

### 4.5 Outbound Delivery, Per-Seat Senders, Sequences & Resend Webhooks
- **Per-Seat `From` Identity:** Outbound sequence emails and Inbox replies send via Resend using the assigned/enrolling seat's `sender_name <sender_email>` on the workspace's verified domain (e.g. `Sam <sam@agency.com>`), with `Reply-To` set to the workspace's Resend Inbound address (`replies+<threadId>@reply.agency.com`) so all replies route into the shared Inbox and thread reliably.
- **Sending Guardrails & Ramp (Builder Call):**
  - Every send checks: (a) workspace `sending_enabled = true`, (b) **workspace-wide** daily ramp cap `min(daily_send_cap, 5 × days_since_domain_verified)` (explicitly workspace-wide rather than per-user to protect the shared verified domain across 2–10 seats) and hourly workspace cap, (c) prospect not suppressed / `contactability = OK` / stage eligible.
  - Includes RFC 8058 `List-Unsubscribe` header + signed `/u/:token` unsubscribe page (using `TRACKING_SECRET`).
  - `MOCK_PROVIDERS=true` simulates Resend delivery and exposes dev-only endpoints to simulate inbound replies, opens, clicks, and bounces.
- **Sequences (Cloudflare Workflows — Builder Call):**
  - Enrolling a prospect spawns a `SequenceWorkflow` instance keyed to `enrollmentId`.
  - Before each step, the Workflow verifies enrollment is `ACTIVE`, prospect hasn't replied/bounced/disqualified, and caps allow sending. If `sending_enabled = false`, outside the workspace's Mon–Fri business-hour send window (`timezone`, `send_window_start`–`send_window_end`), or capped, the Workflow **defers and sleeps until the next eligible send window** rather than failing. Explicit user pause sets enrollment `PAUSED`.
- **Resend Webhooks (`POST /webhooks/resend/:workspaceId`):**
  - Verifies Svix signature headers against the workspace's decrypted `RESEND_WEBHOOK_SECRET`.
  - **Inbound replies (`email.received` — Builder Call):** Fetches full email body and headers from Resend's Receiving API (`GET /emails/receiving/:id`), matches thread via `Reply-To` token / `In-Reply-To` / sender email, stores inbound `messages` record, marks thread unread, transitions prospect to `REPLIED`, and terminates active `SequenceWorkflow` enrollments.
  - **Engagement (`email.opened`, `email.clicked` — Builder Call):** Uses Resend's native open/click webhook events to record `opened_at` / `clicked_at` on `messages` (no custom HTML link-rewriting proxy needed).
  - **Bounces & complaints (`email.bounced`, `email.complained`):** Sets `contactability = BOUNCED` or `DO_NOT_CONTACT`, adds to `suppressions`, halts active workflows, and surfaces a notice in the Inbox without changing pipeline stage.

### 4.6 Sourcing & R2 Imports
- **CSV / JSON / JSONL Upload:** `POST /api/imports/upload` validates ≤10 MB and ≤20,000 rows, streams raw file into **R2** under `workspaces/:workspaceId/imports/:batchId`, and returns a 200-row preview with auto-suggested column mappings.
- **Confirm & Process:** Enqueues 500-row chunks on `IMPORT_QUEUE` that upsert into D1 with hard dedupe on `(workspace_id, contact_email_normalized)` and `(workspace_id, external_place_id)`, preserving unmatched fields in `source_metadata_json`. Imported prospects always start at `NEW`.
- **Pluggable Connectors:**
  - **Apify Actor Connector:** Uses the workspace's decrypted `APIFY_TOKEN` to trigger/poll configured actor runs, streams dataset JSON into R2, and runs through the same dedupe/import pipeline.
  - **Signed Webhook Ingest (`POST /api/ingest/leads/:workspaceId`):** Verifies HMAC against the workspace's decrypted `WEBHOOK_INGEST_SECRET` and routes leads through the same dedupe rules.

### 4.7 Reporting (5th Top-Nav Tab)
- Dedicated **Reports** tab backed by workspace-scoped D1 aggregation queries (`GET /api/reports`):
  - **Pipeline funnel:** Counts and stage-to-stage conversion across the 11 stages.
  - **Performance by Offer & Industry:** Sent, opened, replied, and meeting-booked rates grouped by canonical offer and industry.
  - **Per-Seat Activity:** Prospects researched, qualified, contacted, replies handled, and meetings booked per team member over selectable date ranges (7d / 30d / 90d / All).
  - **CSV Export:** Download filtered prospect or report datasets via R2.

---

## 5. User Interface & Visual System

Grounded directly in `docs/superpowers/specs/assets/outliaz-dark-mockup.html`:
- **Pure Dark Mode Only:** No light-mode toggle or CSS duplication.
- **Palette:**
  - Canvas `#08080A` with subtle architectural top ambient light.
  - Elevated surfaces `#111115` → `#16161C` with top hairline sheen (`inset 0 1px 0 rgba(255,255,255,0.055)`) and soft depth shadows.
  - Recessed wells `#0B0B0E`.
  - Primary text `#F7F7F8`, secondary `#A8A8B3`, muted `#6E6E7A`.
  - Restrained Outliaz warm-orange `#FF5028` exclusively on brand dot, active top-tab underline, unread reply highlight, primary CTA moments (`+ New prospect`, `Enroll in sequence`), and keyboard focus rings.
  - Semantic status dots only (`#34D399` ok, `#F59E0B` warn, `#38BDF8` info, `#F87171` danger).
- **Navigation & Views:**
  - Sticky `68px` translucent horizontal top bar: `outliaz` wordmark + workspace switcher, **5 primary tabs** (**Prospects**, **Inbox**, **Sequences**, **Sourcing**, **Reports**), workspace delivery status pill, `⌘K` quick jump, team seat avatars, and Settings/Team drawer/view (domain, per-seat sender identities, encrypted Resend/Apify/webhook credentials, invites, send caps/hours).
  - **Prospects:** Calm 4-metric strip → horizontal stage filter pills → search/owner/readiness toolbar → spacious 4-column table → centered `880px` 2-column detail modal (opportunities, `Suggest services →`, research note, live gate checklist, contact & seat assignment, sequence enrollment).
  - **Inbox:** Split thread list + conversation view with auto-paused sequence indicator, seat reassignment, and inline Resend reply composer.
  - **Sequences:** Sequence step timeline + Canonical Agency Offers library side-by-side.
  - **Sourcing:** R2 file dropzone & column mapper + import history/error download + Apify/Webhook connector cards.
  - **Reports:** Pipeline funnel, Offer/Industry conversion tables, Per-seat activity breakdown, and CSV export.
- **Typography:** Bundled `@fontsource/ibm-plex-sans` + `@fontsource/ibm-plex-mono` with `tabular-nums` on all metrics and counts.

---

## 6. Repository Clean-Slate Plan

On branch `rebuild/cloudflare-dark` in `jtravolta/outliaz-os`:
1. Remove the legacy Next.js app (`app/`, `components/`, `lib/`, `prisma/`, `middleware.ts`, `next.config.ts`, `light/`, old Next.js tests).
2. Preserve `TAXONOMY.md` and `docs/superpowers/` design history.
3. Scaffold the clean Cloudflare Workers project (`wrangler.jsonc`, Vite + React frontend in `src/client/`, Hono API + Workflows + Queue consumers in `src/server/`, shared domain/taxonomy/gates in `src/shared/`, Drizzle D1 schema & migrations in `src/db/`).
4. Keep `main` and `ui/outliaz-shell` untouched until `rebuild/cloudflare-dark` is verified and ready to merge.

---

## 7. Builder Discretion

The following implementation details are left to the builder:
- Exact client-side router (`react-router` or lightweight History router) and data-fetching layer (`@tanstack/react-query` or typed fetch hooks).
- Exact Drizzle D1 migration filenames and local dev seed script structure.
- Exact test runner split (Vitest + `@cloudflare/vitest-pool-workers` for unit/API/Workflow tests, Playwright for E2E dark-mode UI & accessibility checks).
- Exact rate-limit implementation for unsubscribe and webhook ingest endpoints.
