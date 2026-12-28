# Outliaz OS — Cloudflare Dark-Mode Rebuild Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `jtravolta/outliaz-os` from a clean slate on branch `rebuild/cloudflare-dark` as a multi-workspace, pure dark-mode agency outbound platform running natively on Cloudflare Workers.

**Architecture:** A single Cloudflare Worker serves a React 19 + Vite SPA via Workers Static Assets alongside a Hono API and webhook router backed by Cloudflare D1 (Drizzle ORM), R2 (lead imports/exports), Queues (chunked 500-row imports), Cloudflare Workflows (durable multi-step sequences), Better Auth (Google OAuth + magic-link invites on D1), and Resend (per-seat outbound delivery + Resend Inbound Webhooks). Every mutation enforces workspace isolation and canonical `TAXONOMY.md` gates from a shared pure domain module.

**Tech Stack:** TypeScript 5.7+, Cloudflare Workers (`wrangler`), Hono, Drizzle ORM (D1/SQLite), Cloudflare R2, Cloudflare Queues, Cloudflare Workflows, Better Auth, Resend API, React 19, Vite, Vanilla CSS (`@fontsource/ibm-plex-sans`, `@fontsource/ibm-plex-mono`), Zod, Vitest (`@cloudflare/vitest-pool-workers`), Playwright + `@axe-core/playwright`.

**Spec:** [2026-12-28-cloudflare-dark-rebuild-design.md](file:///home/antigravity/jtravolta/outliaz-os/docs/superpowers/specs/2026-12-28-cloudflare-dark-rebuild-design.md)  
**Visual Reference:** [outliaz-dark-mockup.html](file:///home/antigravity/jtravolta/outliaz-os/docs/superpowers/specs/assets/outliaz-dark-mockup.html)  
**Canonical Domain Rules:** [TAXONOMY.md](file:///home/antigravity/jtravolta/outliaz-os/TAXONOMY.md)

## Global Constraints

- Target branch is `rebuild/cloudflare-dark`; remove legacy Next.js app, Drizzle/Prisma Postgres split, and `light/` prototype while preserving `TAXONOMY.md` and `docs/superpowers/`.
- Pure dark mode only: `#08080A` canvas, `#111115`–`#16161C` elevated surfaces, `#0B0B0E` recessed wells, `#F7F7F8` primary text, restrained `#FF5028` Outliaz accent, bundled `IBM Plex Sans` + `IBM Plex Mono`, sticky `68px` horizontal top nav with 5 tabs (`Prospects`, `Inbox`, `Sequences`, `Sourcing`, `Reports`), no permanent left sidebar, centered `880px` prospect detail modal.
- Clean human-facing UI copy everywhere: never render raw DB slugs (`OUTDATED_WEBSITE`, `CONSTRUCTION_TRADES`) or internal plumbing terms (`D1`, `R2`, `Svix`, `Workflows`, `TAXONOMY.md`) in visible UI labels.
- Workers defaults: `compatibility_date: "2026-12-28"`, `observability.enabled: true`, `observability.traces.enabled: true`, structured JSON logging, run `wrangler types` after binding changes.
- Strict multi-workspace isolation: every query, R2 key (`workspaces/:workspaceId/...`), webhook (`/webhooks/resend/:workspaceId`, `/api/ingest/leads/:workspaceId`), and encrypted credential (`workspace_credentials` AES-256-GCM) is scoped to `workspace_id`.
- Safe-by-default outbound: `sending_enabled` defaults to `false`; workspace-wide daily ramp `min(daily_send_cap, 5 × days_since_domain_verified)`; `MOCK_PROVIDERS=true` runs the entire platform locally with zero external keys.

## Review Focus

1. **Duplicate Resend webhook delivery (retry/replay):** Resend retries webhooks on transient timeouts; replaying `email.received` or `email.bounced` with the same `svix-id` / `resend_email_id` must be idempotent and never create duplicate messages, duplicate threads, or double-counted metrics. (Pinned in Task 8)
2. **Cross-workspace ID spoofing on nested resources:** Passing a valid `prospectId`, `offerId`, `sequenceId`, or `threadId` belonging to Workspace B while authenticated in Workspace A must return `404` and leak zero metadata. (Pinned in Tasks 4 & 5)
3. **CSV/JSONL edge inputs (UTF-8 BOM, quoted embedded newlines, malformed JSONL lines, >10 MB / >20,000 rows):** Imports must strip BOM, preserve quoted newlines, report exact 1-based physical line numbers for bad JSONL lines, and reject oversized files before writing to R2. (Pinned in Task 6)
4. **First-user bootstrap takeover & uninvited OAuth login:** If an attacker visits a fresh deployment and completes Google OAuth with an email other than `BOOTSTRAP_OWNER_EMAIL` (or any uninvited email after bootstrap), auth must reject activation with `403` and create no workspace membership. (Pinned in Task 4)
5. **Race between prospect reply/disqualification and scheduled Workflow step:** If a prospect replies or is marked `DISQUALIFIED` seconds before a `SequenceWorkflow` step wakes up from `step.sleep`, the pre-send re-check must abort delivery and mark the enrollment `STOPPED` without calling Resend. (Pinned in Task 7)

---

## File Structure

```text
wrangler.jsonc                         # Worker config, bindings (DB, FILES, IMPORT_QUEUE, SEQUENCE_WORKFLOW, ASSETS), observability
package.json                           # Scripts: dev, build, test, test:e2e, typecheck, db:migrate:local
vite.config.ts                         # React 19 SPA build + Cloudflare Vite plugin
drizzle.config.ts                      # Drizzle D1 migration config
src/
  shared/
    taxonomy.ts                        # 17 industries, 62 business types, enums, human label maps, suggestion map
    gates.ts                           # Research, Qualification, Enrollment gates, transition matrix, ramp cap
    schemas.ts                         # Shared Zod request/response schemas
  db/
    schema.ts                          # Single clean Drizzle SQLite (D1) schema
    migrations/0001_initial.sql        # Generated SQL migration
    seed.ts                            # Idempotent workspace taxonomy seeder + local demo fixture
  server/
    index.ts                           # Worker fetch, queue, and Workflow exports + Hono app
    env.ts                             # Typed Env bindings & structured JSON logger
    crypto/vault.ts                    # Web Crypto AES-256-GCM encrypt/decrypt/mask for workspace_credentials
    auth/better-auth.ts                # Better Auth on D1 (Google OAuth + Magic Link + bootstrap/invite hooks)
    middleware/session.ts              # requireSession, requireRole, activeWorkspaceId resolution
    email/resend.ts                    # Resend outbound + Receiving API + MOCK_PROVIDERS simulator + unsubscribe tokens
    imports/parser.ts                  # CSV/JSON/JSONL streaming parser, BOM/line-number handling, alias mapper
    imports/consumer.ts                # IMPORT_QUEUE 500-row batch processor + dedupe + R2 error CSV writer
    workflows/sequence.ts              # Durable SequenceWorkflow (business-day sleep, deferral, pre-send guardrails)
    routes/
      workspace.ts                     # Workspace settings, kill-switch, invites, seats, OWNER encrypted credentials
      taxonomy.ts                      # Industries (rename), extensible business types
      prospects.ts                     # Prospect CRUD, filters, gated transitions, ADMIN+ overrides, events
      sourcing.ts                      # R2 upload/preview/confirm, error download, Apify connector, HMAC webhook ingest
      offers.ts                        # Canonical agency offers CRUD
      sequences.ts                     # Sequences, steps, gated enrollment, pause/resume
      webhooks.ts                      # POST /webhooks/resend/:workspaceId (Svix verify + idempotent handlers)
      inbox.ts                         # Shared reply threads, Resend reply send, seat assignment
      reports.ts                       # Funnel, Offer/Industry, per-seat aggregations + R2 CSV export
      unsubscribe.ts                   # Public GET/POST /u/:token one-click RFC 8058 unsubscribe
  client/
    main.tsx                           # React root + bundled IBM Plex Sans/Mono
    App.tsx                            # Top-nav shell (5 tabs), auth gate, workspace switcher, ⌘K palette
    api/client.ts                      # Typed fetch helpers
    styles/
      tokens.css                       # Pure dark-mode tokens from outliaz-dark-mockup.html
      layout.css                       # Top nav, spacious canvas, cards, table, centered 880px modal
    components/
      TopNav.tsx                       # 68px sticky translucent bar, 5 tabs, delivery pill, avatars
      CommandPalette.tsx               # ⌘K quick jump & workspace actions
      ProspectModal.tsx                # 880px 2-column centered modal (gates, Suggest services, override, enroll)
      SettingsModal.tsx                # Domain, per-seat From, OWNER masked credentials, invites, send window
    pages/
      LoginPage.tsx                    # Google OAuth + Magic Link + Invite acceptance
      ProspectsPage.tsx                # 4-metric strip, stage pills, filters, 4-column spacious table
      InboxPage.tsx                    # Split thread list + conversation view + reply composer
      SequencesPage.tsx                # Step timeline + Canonical Agency Offers
      SourcingPage.tsx                 # R2 dropzone/mapper + import history + Apify/Webhook cards
      ReportsPage.tsx                  # Pipeline funnel, Offer/Industry table, Per-seat activity, CSV export
tests/
  unit/                                # Pure domain, parser, crypto, ramp cap tests
  worker/                              # Miniflare D1/R2/Queue/Workflow API & webhook integration tests
  e2e/                                 # Playwright dark-mode E2E + axe accessibility + zero-jargon checks
```

---

### Task 1: Clean-Slate Cloudflare Workers + Vite + Hono Scaffold

**Files:**
- Remove: `app/`, `components/`, `lib/`, `prisma/`, `light/`, `middleware.ts`, `next.config.ts`, `prisma.config.ts`, `playwright.config.ts`, `tests/`
- Create: `wrangler.jsonc`, `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `src/server/env.ts`, `src/server/index.ts`, `src/client/index.html`, `src/client/main.tsx`
- Test: `tests/worker/health.test.ts`

**Interfaces:**
- Consumes: none
- Produces: `Env` interface in `src/server/env.ts` (`DB: D1Database`, `FILES: R2Bucket`, `IMPORT_QUEUE: Queue`, `SEQUENCE_WORKFLOW: Workflow`, `ASSETS: Fetcher`, plus secret strings) and Hono `app` export in `src/server/index.ts`.

- [ ] **Step 1: Create clean branch `rebuild/cloudflare-dark` and remove legacy Next.js / `light/` directories**

Run:
```bash
git checkout -b rebuild/cloudflare-dark
git rm -rf app components lib prisma light middleware.ts next.config.ts prisma.config.ts components.json tests scripts/db.ts scripts/seed.ts
```
Verify `TAXONOMY.md` and `docs/superpowers/` remain intact.

- [ ] **Step 2: Create `wrangler.jsonc`, `package.json`, `tsconfig.json`, `vite.config.ts`, and `vitest.config.ts`**

Configure `wrangler.jsonc` with:
- `compatibility_date: "2026-12-28"`, `compatibility_flags: ["nodejs_compat"]`
- `observability: { enabled: true, traces: { enabled: true } }`
- `d1_databases` binding `DB`, `r2_buckets` binding `FILES`, `queues.producers`/`consumers` binding `IMPORT_QUEUE`, `workflows` binding `SEQUENCE_WORKFLOW`, `assets` binding `ASSETS` (`not_found_handling: "single-page-application"`).
- Install dependencies (`hono`, `drizzle-orm`, `zod`, `better-auth`, `react`, `react-dom`, `@fontsource/ibm-plex-sans`, `@fontsource/ibm-plex-mono`, `wrangler`, `vite`, `@cloudflare/vite-plugin`, `vitest`, `@cloudflare/vitest-pool-workers`, `drizzle-kit`, `@playwright/test`, `@axe-core/playwright`, `typescript`).
- Run `npx wrangler types` to generate `worker-configuration.d.ts`.

- [ ] **Step 3: Write failing Worker health test in `tests/worker/health.test.ts`**

```ts
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("GET /api/health", () => {
  it("returns 200 with ok: true and structured response", async () => {
    const res = await SELF.fetch("http://localhost/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "outliaz-os" });
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npx vitest run tests/worker/health.test.ts`
Expected: FAIL (no `/api/health` route or entry yet).

- [ ] **Step 5: Implement `src/server/env.ts`, `src/server/index.ts`, and minimal `src/client/main.tsx`**

Export typed `Env`, structured JSON `log(level, event, meta)` helper, and Hono app responding to `GET /api/health` with `{ ok: true, service: "outliaz-os" }`.

- [ ] **Step 6: Run test and typecheck to verify pass**

Run: `npx vitest run tests/worker/health.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "chore: scaffold Cloudflare Workers + Vite + Hono dark rebuild"
```

---

### Task 2: Canonical Taxonomy, Pipeline Gates & Transition Matrix

**Files:**
- Create: `src/shared/taxonomy.ts`, `src/shared/gates.ts`, `src/shared/schemas.ts`
- Test: `tests/unit/gates.test.ts`

**Interfaces:**
- Consumes: none
- Produces:
  - `INDUSTRIES`, `SEEDED_BUSINESS_TYPES`, `OPPORTUNITIES`, `POTENTIAL_SERVICES`, `STAGES`, `CONTACTABILITY`, `OPPORTUNITY_SERVICE_MAP`, `humanLabel(kind, slug)` in `src/shared/taxonomy.ts`
  - `deriveCompanySize(input: number | string | null): CompanySize`
  - `suggestServicesForOpportunities(opps: Opportunity[]): PotentialService[]`
  - `evaluateResearchGate(p: GateInput): GateResult`
  - `evaluateQualificationGate(p: GateInput): GateResult`
  - `evaluateEnrollmentGate(p: GateInput): GateResult`
  - `validateStageTransition(from: Stage, to: Stage, opts: { closedReason?: string; isSystem?: boolean }): TransitionResult`
  - `computeWorkspaceDailySendCap(workspaceCap: number, domainVerifiedAt: Date | null, now?: Date): number`

- [ ] **Step 1: Write failing unit tests in `tests/unit/gates.test.ts`**

Cover:
- `deriveCompanySize`: `1 -> SOLO`, `5 -> MICRO`, `"11-50" -> SMALL_MEDIUM`, `250 -> LARGE`.
- `suggestServicesForOpportunities(["OUTDATED_WEBSITE", "NO_ONLINE_BOOKING"])` returns `["WEBSITE_REDESIGN", "BOOKING_SYSTEM"]`.
- `evaluateResearchGate` fails when any of the 8 required fields (`TAXONOMY.md` §13) is missing or `opportunities` contains `UNKNOWN`; passes when all 8 are valid.
- `evaluateQualificationGate` blocks `fit: "POSSIBLE"`, `priority: "LOW"`, `contactability: "BOUNCED"`, or `suppressed: true`.
- `validateStageTransition`: rejects `NEW -> QUALIFIED`, allows `REPLIED -> CONTACTED`, requires `closedReason.length >= 3` for `LOST` and `DISQUALIFIED`, rejects transitions out of `WON`.
- `computeWorkspaceDailySendCap(100, verifiedDay1)` returns `5`; day 10 returns `50`; day 25 caps at `100`; `null` returns `0`.
- `humanLabel("opportunity", "OUTDATED_WEBSITE")` returns `"Outdated website"` (no raw underscores).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/gates.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `src/shared/taxonomy.ts`, `src/shared/gates.ts`, and `src/shared/schemas.ts`**

Encode every enum, seed list, human label map, gate check, transition matrix, and Zod input schema strictly matching `TAXONOMY.md`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/gates.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared tests/unit/gates.test.ts
git commit -m "feat: implement canonical taxonomy, pipeline gates, and ramp cap"
```

---

### Task 3: D1 Drizzle Schema, Migrations & Workspace Taxonomy Seeder

**Files:**
- Create: `drizzle.config.ts`, `src/db/schema.ts`, `src/db/migrations/0001_initial.sql`, `src/db/seed.ts`
- Test: `tests/worker/db-seed.test.ts`

**Interfaces:**
- Consumes: `INDUSTRIES`, `SEEDED_BUSINESS_TYPES` from `src/shared/taxonomy.ts`
- Produces: Drizzle table exports in `src/db/schema.ts` and `seedWorkspaceTaxonomy(db: DrizzleD1, workspaceId: string): Promise<void>` + `seedLocalDemoWorkspace(db: DrizzleD1): Promise<{ workspaceId: string; ownerId: string }>` in `src/db/seed.ts`.

- [ ] **Step 1: Write failing D1 schema & seed test in `tests/worker/db-seed.test.ts`**

Verify:
- Applying `0001_initial.sql` creates all core tables.
- Calling `seedWorkspaceTaxonomy(db, wsId)` twice is idempotent and yields exactly 17 `industries` and 62 `business_types` for `wsId`.
- Unique partial index on `(workspace_id, contact_email_normalized)` prevents duplicate active emails within a workspace while allowing the same email in a second workspace.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/worker/db-seed.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/db/schema.ts`, generate `src/db/migrations/0001_initial.sql`, and write `src/db/seed.ts`**

Include all tables from Spec §4.3: workspaces (with `sending_enabled` default `0`, `timezone`, `send_window_start`, `send_window_end`), `workspace_members` (with `sender_name`, `sender_email`), `workspace_credentials`, Better Auth tables, `invitations`, `industries`, `business_types`, `prospects`, `prospect_opportunities`, `prospect_services`, `prospect_events`, `audit_logs`, `lead_sources`, `source_runs`, `import_batches`, `import_row_errors`, `offers`, `sequences`, `sequence_steps`, `enrollments`, `messages`, `threads`, `suppressions`, and `webhook_events` (unique `(workspace_id, provider_event_id)` for idempotent webhook deduplication).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/worker/db-seed.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add drizzle.config.ts src/db tests/worker/db-seed.test.ts
git commit -m "feat: add D1 Drizzle schema, initial migration, and taxonomy seeder"
```

---

### Task 4: Multi-Workspace Auth, Invites, RBAC & Encrypted Credential Vault

**Files:**
- Create: `src/server/crypto/vault.ts`, `src/server/auth/better-auth.ts`, `src/server/middleware/session.ts`, `src/server/routes/workspace.ts`
- Modify: `src/server/index.ts` (mount auth + workspace routes)
- Test: `tests/unit/vault.test.ts`, `tests/worker/auth-workspace.test.ts`

**Interfaces:**
- Consumes: `src/db/schema.ts`, `seedWorkspaceTaxonomy` from `src/db/seed.ts`
- Produces:
  - `encryptSecret(plaintext: string, keyHex: string): Promise<{ ciphertext: string; iv: string; maskedPreview: string }>`
  - `decryptSecret(ciphertext: string, iv: string, keyHex: string): Promise<string>`
  - `getWorkspaceCredential(db: DrizzleD1, workspaceId: string, kind: CredentialKind, keyHex: string): Promise<string | null>`
  - `requireSession` / `requireRole(...roles)` Hono middleware setting `c.get("session")` (`{ userId, email, workspaceId, role, senderName, senderEmail }`).

- [ ] **Step 1: Write failing crypto & auth/isolation tests (`tests/unit/vault.test.ts`, `tests/worker/auth-workspace.test.ts`)**

Pin Review Focus #2 and #4:
- AES-256-GCM encrypt/decrypt round-trip succeeds; decrypt with wrong key rejects; `maskSecret("re_1234567890abcd")` returns `"re_••••••••abcd"`.
- On empty DB, bootstrap with an email ≠ `BOOTSTRAP_OWNER_EMAIL` returns `403` and creates no user/workspace; bootstrap with `BOOTSTRAP_OWNER_EMAIL` creates workspace + `OWNER` + 17 industries / 62 business types.
- Uninvited user attempting login after bootstrap returns `403`.
- Invited user joins with assigned role; `MEMBER` calling `PUT /api/workspace/credentials` returns `403`; `OWNER` succeeds and `GET /api/workspace/credentials` returns only `maskedPreview` (never plaintext).
- Switching `activeWorkspaceId` to a workspace the user does not belong to returns `403`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/vault.test.ts tests/worker/auth-workspace.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `vault.ts`, `better-auth.ts`, `session.ts`, and `routes/workspace.ts`**

Use Web Crypto `crypto.subtle` (`AES-GCM`, 12-byte random IV). Configure Better Auth with D1 adapter, Google OAuth, and Magic Link (sending via workspace or `SYSTEM_RESEND_API_KEY`, or mock store when `MOCK_PROVIDERS=true`). Expose workspace settings (kill-switch, caps, domain, inbound domain, send window, timezone), seat management (`sender_name`, `sender_email`), invitations, and `OWNER`-only credential rotation.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run tests/unit/vault.test.ts tests/worker/auth-workspace.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/crypto src/server/auth src/server/middleware src/server/routes/workspace.ts src/server/index.ts tests/unit/vault.test.ts tests/worker/auth-workspace.test.ts
git commit -m "feat: add multi-workspace Better Auth, RBAC, and AES-GCM credential vault"
```

---

### Task 5: Prospects API, Taxonomy Management & Gate Enforcement

**Files:**
- Create: `src/server/routes/prospects.ts`, `src/server/routes/taxonomy.ts`
- Modify: `src/server/index.ts`
- Test: `tests/worker/prospects.test.ts`

**Interfaces:**
- Consumes: `requireSession`, `requireRole`, `src/shared/gates.ts`, `src/db/schema.ts`
- Produces:
  - `GET/POST /api/prospects`, `GET/PATCH/DELETE /api/prospects/:id`, `POST /api/prospects/:id/stage`, `POST /api/prospects/:id/suggest-services`, `GET/POST /api/taxonomy/business-types`, `PATCH /api/taxonomy/industries/:slug`
  - `stopActiveEnrollmentsForProspect(db, env, workspaceId, prospectId, reason): Promise<void>`

- [ ] **Step 1: Write failing API tests in `tests/worker/prospects.test.ts`**

Pin Review Focus #2:
- Creating a prospect defaults to `stage: "NEW"`; `POST /api/prospects/:id/stage` to `RESEARCHED` returns `422` with exact missing fields until all 8 Research Gate fields are set.
- `ADMIN` can override Qualification Gate with `overrideReason.length >= 10` (stored in `gate_override_reason` + `audit_logs`); `MEMBER` override attempt returns `403`; Research Gate override always returns `422`.
- Setting `priority: "DISQUALIFIED"` forces `stage: "DISQUALIFIED"`, requires `closedReason >= 3 chars`, and marks any `ACTIVE` enrollment `STOPPED`.
- Workspace A user fetching/patching a Workspace B `prospectId` returns `404`.
- Creating a new `business_type` under an existing industry works; attempting to reassign its industry fails with `400`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/worker/prospects.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/routes/prospects.ts` and `src/server/routes/taxonomy.ts`**

Enforce `src/shared/gates.ts`, record `prospect_events` and `audit_logs` on every transition, and return hydrated gate status alongside every prospect detail response.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/worker/prospects.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/routes/prospects.ts src/server/routes/taxonomy.ts src/server/index.ts tests/worker/prospects.test.ts
git commit -m "feat: add workspace-scoped prospects and taxonomy APIs with enforced gates"
```

---

### Task 6: R2 Lead Imports, Queue Consumer & Pluggable Connectors

**Files:**
- Create: `src/server/imports/parser.ts`, `src/server/imports/consumer.ts`, `src/server/routes/sourcing.ts`
- Modify: `src/server/index.ts` (export `queue` handler + mount sourcing routes)
- Test: `tests/unit/import-parser.test.ts`, `tests/worker/sourcing-import.test.ts`

**Interfaces:**
- Consumes: `FILES` (R2), `IMPORT_QUEUE` (Queue), `getWorkspaceCredential`, `src/db/schema.ts`
- Produces:
  - `parseImportFile(text: string, format: "csv" | "json" | "jsonl"): ParseResult`
  - `handleImportQueueBatch(batch: MessageBatch<ImportChunkMessage>, env: Env): Promise<void>`
  - `POST /api/imports/upload`, `POST /api/imports/:batchId/confirm`, `GET /api/imports/:batchId`, `GET /api/imports/:batchId/errors.csv`, `POST /api/sources/apify/:sourceId/run`, `POST /api/ingest/leads/:workspaceId`

- [ ] **Step 1: Write failing parser & import integration tests (`tests/unit/import-parser.test.ts`, `tests/worker/sourcing-import.test.ts`)**

Pin Review Focus #3:
- CSV with UTF-8 BOM and quoted fields containing commas and embedded `\n` parses cleanly without shifting columns.
- JSONL with invalid JSON on line 3 reports `{ line: 3, reason: ... }` while preserving valid lines 1, 2, 4.
- Upload >10 MB or >20,000 rows returns `413`/`400` without storing in R2.
- Confirming a batch processes via `handleImportQueueBatch`, deduplicating repeated normalized email and `external_place_id` across chunk retries (re-running the same chunk creates 0 duplicates), starting all rows at `NEW`, and generating a downloadable error CSV in R2.
- `POST /api/ingest/leads/:workspaceId` rejects invalid HMAC signature (`401`) and accepts valid workspace-signed payloads.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/unit/import-parser.test.ts tests/worker/sourcing-import.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `parser.ts`, `consumer.ts`, and `routes/sourcing.ts`**

Stream raw uploads to `workspaces/:workspaceId/imports/:batchId`, enqueue 500-row chunks, upsert idempotently, and wire Apify dataset fetch (with mock adapter when `MOCK_PROVIDERS=true`) + HMAC-verified webhook ingest.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run tests/unit/import-parser.test.ts tests/worker/sourcing-import.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/imports src/server/routes/sourcing.ts src/server/index.ts tests/unit/import-parser.test.ts tests/worker/sourcing-import.test.ts
git commit -m "feat: add R2 chunked imports, Apify connector, and signed lead ingest"
```

---

### Task 7: Offers, Sequences, Resend Delivery & Durable `SequenceWorkflow`

**Files:**
- Create: `src/server/email/resend.ts`, `src/server/routes/offers.ts`, `src/server/routes/sequences.ts`, `src/server/routes/unsubscribe.ts`, `src/server/workflows/sequence.ts`
- Modify: `src/server/index.ts` (export `SequenceWorkflow` + mount routes)
- Test: `tests/worker/sequences-workflow.test.ts`

**Interfaces:**
- Consumes: `SEQUENCE_WORKFLOW`, `getWorkspaceCredential`, `evaluateEnrollmentGate`, `computeWorkspaceDailySendCap`
- Produces:
  - `sendResendEmail(env, workspaceId, params)` and `fetchReceivedResendEmail(env, workspaceId, emailId)` in `src/server/email/resend.ts`
  - `signUnsubscribeToken` / `verifyUnsubscribeToken`
  - `SequenceWorkflow` class (`WorkflowEntrypoint<Env, SequenceWorkflowParams>`)
  - `GET/POST/PATCH /api/offers`, `GET/POST/PATCH /api/sequences`, `POST /api/sequences/:id/enroll`, `POST /api/enrollments/:id/pause|resume|stop`, `GET/POST /u/:token`

- [ ] **Step 1: Write failing sequence & workflow tests in `tests/worker/sequences-workflow.test.ts`**

Pin Review Focus #5:
- Enrolling a prospect failing Enrollment Gate returns `422`; enrolling a qualified prospect creates `ACTIVE` enrollment and triggers Workflow.
- When `sending_enabled = false` or workspace daily ramp cap is reached across seats, the step helper returns `{ action: "defer", nextRunAt }` and makes 0 Resend calls.
- When a prospect is marked `DISQUALIFIED` or transitions to `REPLIED` before a scheduled step fires, the pre-send guard aborts delivery, marks enrollment `STOPPED`, and makes 0 Resend calls.
- Outbound payload uses the enrolling seat's `From: "Sam <sam@agency.com>"`, `Reply-To: "replies+<threadId>@reply.agency.com"`, and includes RFC 8058 `List-Unsubscribe` headers.
- Hitting `/u/:token` marks `contactability = UNSUBSCRIBED`, adds to `suppressions`, and halts active enrollments.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/worker/sequences-workflow.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `resend.ts`, `offers.ts`, `sequences.ts`, `unsubscribe.ts`, and `workflows/sequence.ts`**

Extract a pure `evaluateStepDispatch(...)` helper called inside `SequenceWorkflow.run` before each step so both unit/integration tests and the live Cloudflare Workflow share identical pre-send guardrail logic, business-day window calculation (`timezone`, `send_window_start`–`send_window_end`), and deferral behavior.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/worker/sequences-workflow.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/email src/server/routes/offers.ts src/server/routes/sequences.ts src/server/routes/unsubscribe.ts src/server/workflows src/server/index.ts tests/worker/sequences-workflow.test.ts
git commit -m "feat: add canonical offers, Resend per-seat delivery, and SequenceWorkflow"
```

---

### Task 8: Resend Inbound Webhooks, Delivery Events & Shared Reply Inbox

**Files:**
- Create: `src/server/routes/webhooks.ts`, `src/server/routes/inbox.ts`
- Modify: `src/server/index.ts`
- Test: `tests/worker/webhooks-inbox.test.ts`

**Interfaces:**
- Consumes: `getWorkspaceCredential`, `fetchReceivedResendEmail`, `sendResendEmail`, `stopActiveEnrollmentsForProspect`
- Produces:
  - `POST /webhooks/resend/:workspaceId` (Svix HMAC signature verification + `email.received`, `email.opened`, `email.clicked`, `email.bounced`, `email.complained`)
  - `GET /api/inbox`, `GET /api/inbox/:threadId`, `POST /api/inbox/:threadId/reply`, `PATCH /api/inbox/:threadId/assign`
  - Dev-only mock helper `POST /api/dev/simulate-webhook` (enabled only when `MOCK_PROVIDERS=true`)

- [ ] **Step 1: Write failing webhook & inbox tests in `tests/worker/webhooks-inbox.test.ts`**

Pin Review Focus #1:
- Invalid or missing Svix signature returns `401`.
- Valid `email.received` fetches full body via `fetchReceivedResendEmail`, creates inbound message on matched thread, marks thread unread, moves prospect stage → `REPLIED`, and stops active enrollment.
- Replaying the exact same `svix-id` returns `200 { duplicate: true }` and creates 0 extra messages or events.
- `email.opened` and `email.clicked` update `opened_at` / `clicked_at` on the matching `messages` row.
- `email.bounced` sets `contactability = BOUNCED`, adds to `suppressions`, halts active enrollment, and leaves `prospect.stage` unchanged while creating an Inbox bounce notice.
- `POST /api/inbox/:threadId/reply` sends using the replying seat's `From` address and threads `In-Reply-To`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/worker/webhooks-inbox.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/routes/webhooks.ts` and `src/server/routes/inbox.ts`**

Implement constant-time Web Crypto HMAC-SHA256 verification for Svix headers (`svix-id`, `svix-timestamp`, `svix-signature`, 5-minute replay tolerance) and record processed event IDs in `webhook_events`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/worker/webhooks-inbox.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/routes/webhooks.ts src/server/routes/inbox.ts src/server/index.ts tests/worker/webhooks-inbox.test.ts
git commit -m "feat: add Resend inbound/delivery webhooks and shared agency reply inbox"
```

---

### Task 9: Reports & Analytics Aggregation API

**Files:**
- Create: `src/server/routes/reports.ts`
- Modify: `src/server/index.ts`
- Test: `tests/worker/reports.test.ts`

**Interfaces:**
- Consumes: `requireSession`, `FILES` (R2), `src/db/schema.ts`
- Produces:
  - `GET /api/reports?range=7d|30d|90d|all` returning `{ funnel, byOffer, byIndustry, bySeat, totals }`
  - `POST /api/reports/export` returning downloadable CSV stream

- [ ] **Step 1: Write failing reports tests in `tests/worker/reports.test.ts`**

Seed two workspaces with prospects across stages, sent/opened/replied messages, and 2 seats; assert Workspace A's `/api/reports` returns exact funnel counts, offer/industry reply rates, and per-seat activity with zero data from Workspace B, and `/api/reports/export` returns valid RFC 4180 CSV.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/worker/reports.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/server/routes/reports.ts`**

Run workspace-scoped D1 SQL aggregations for stage funnel, offer/industry conversion, and per-seat activity, plus R2-backed CSV export.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/worker/reports.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/routes/reports.ts src/server/index.ts tests/worker/reports.test.ts
git commit -m "feat: add workspace-scoped reports aggregations and CSV export"
```

---

### Task 10: Pure-Dark Top-Nav Frontend Shell, Auth & Prospects Workbench

**Files:**
- Create: `src/client/styles/tokens.css`, `src/client/styles/layout.css`, `src/client/api/client.ts`, `src/client/components/TopNav.tsx`, `src/client/components/CommandPalette.tsx`, `src/client/components/ProspectModal.tsx`, `src/client/pages/LoginPage.tsx`, `src/client/pages/ProspectsPage.tsx`, `src/client/App.tsx`
- Modify: `src/client/main.tsx`
- Test: `tests/e2e/prospects-shell.spec.ts`

**Interfaces:**
- Consumes: `/api/prospects`, `/api/taxonomy`, `/api/workspace`, `src/shared/taxonomy.ts`, `src/shared/gates.ts`
- Produces: Complete pure-dark SPA shell matching `docs/superpowers/specs/assets/outliaz-dark-mockup.html` (68px sticky translucent top nav, 5 tabs, centered `880px` 2-column prospect detail modal, human-facing labels only).

- [ ] **Step 1: Write failing Playwright test in `tests/e2e/prospects-shell.spec.ts`**

Verify:
- Top bar renders `outliaz`, 5 tabs (`Prospects`, `Inbox`, `Sequences`, `Sourcing`, `Reports`), delivery status toggle, and no left sidebar.
- Clicking a prospect opens the centered `880px` modal, shows human-facing opportunity labels (`Outdated website`, never `OUTDATED_WEBSITE`), runs `Suggest services →`, blocks `Mark qualified` when required fields are missing, and succeeds once complete.
- Zero axe-core accessibility violations and zero horizontal overflow at `1440px` and `768px`.

- [ ] **Step 2: Implement CSS design system, API client, `TopNav`, `CommandPalette`, `LoginPage`, `ProspectsPage`, and `ProspectModal`**

Port the exact surface tokens, radial ambient top light, `48px/40px` canvas spacing, 4-metric strip, 4-column table, and centered `880px` 2-column modal from `docs/superpowers/specs/assets/outliaz-dark-mockup.html`. Ensure all labels come through `humanLabel(...)`.

- [ ] **Step 3: Build SPA and run Playwright test**

Run: `npm run build && npx playwright test tests/e2e/prospects-shell.spec.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/client tests/e2e/prospects-shell.spec.ts
git commit -m "feat: build pure-dark top-nav shell and prospects workbench"
```

---

### Task 11: Inbox, Sequences, Sourcing, Reports & Settings Views + End-to-End Verification

**Files:**
- Create: `src/client/pages/InboxPage.tsx`, `src/client/pages/SequencesPage.tsx`, `src/client/pages/SourcingPage.tsx`, `src/client/pages/ReportsPage.tsx`, `src/client/components/SettingsModal.tsx`
- Modify: `src/client/App.tsx`
- Test: `tests/e2e/full-outbound-loop.spec.ts`

**Interfaces:**
- Consumes: `/api/inbox`, `/api/sequences`, `/api/offers`, `/api/imports`, `/api/sources`, `/api/reports`, `/api/workspace`, `/api/dev/simulate-webhook`
- Produces: Complete 5-tab agency platform + `SettingsModal` (domain, per-seat `From` identities, `OWNER`-only masked Resend/Apify/webhook credentials, team invites, send window & ramp caps).

- [ ] **Step 1: Write failing full-loop E2E test in `tests/e2e/full-outbound-loop.spec.ts`**

Exercise the entire agency journey against local `wrangler dev` (`MOCK_PROVIDERS=true`):
1. Bootstrap sign-in → open Settings → verify masked credential save & per-seat `From` config → enable sending.
2. Sourcing tab → upload CSV → map columns → confirm import → verify new prospects appear at `New`.
3. Prospects tab → open centered modal → add opportunities + `Suggest services →` + research note → `Mark researched` → `Mark qualified` → `Enroll in sequence`.
4. Trigger simulated Resend `email.received` webhook → verify Inbox tab badge increments, thread displays reply with `"Follow-ups auto-paused"`, and prospect stage is `"Replied"`.
5. Reports tab → verify funnel, Offer/Industry conversion, and per-seat activity render real non-zero counts; assert page text contains none of `"TAXONOMY.md"`, `"OUTDATED_WEBSITE"`, `"Svix"`, `"D1"`, or `"R2"`.
6. Run `@axe-core/playwright` across all 5 tabs with 0 critical/serious violations.

- [ ] **Step 2: Implement `InboxPage`, `SequencesPage`, `SourcingPage`, `ReportsPage`, and `SettingsModal`**

Keep every view faithful to the spacious obsidian card system, restrained `#FF5028` accents, and clean human-facing copy.

- [ ] **Step 3: Run full verification suite (typecheck, unit, worker integration, production build, E2E)**

Run:
```bash
npm run typecheck
npx vitest run
npm run build
npx playwright test --workers=1
```
Expected: All tests and builds PASS with 0 errors.

- [ ] **Step 4: Commit**

```bash
git add src/client tests/e2e/full-outbound-loop.spec.ts
git commit -m "feat: complete Inbox, Sequences, Sourcing, Reports, Settings, and full E2E verification"
```
