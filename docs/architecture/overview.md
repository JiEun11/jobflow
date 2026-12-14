# System architecture

## Running system

A loopback-only Next.js App Router app serves the dashboard, editor, and authenticated route handlers. Better Auth provides sessions. PostgreSQL stores application records. Drizzle owns the application schema and migrations. A private filesystem directory outside the checkout stores PDF bytes.

The Phase 2A implementation adds a Vercel production mode with HTTPS and Neon PostgreSQL 18. Preview access and cloud PDF storage are disabled. A bounded GitHub Actions CLI invocation replaces the proposed long-running worker for initial Greenhouse discovery. The [cloud runbook](../planning/phase2a-cloud.md) records the independent migration, deployment and activation gates.

| Location | Responsibility |
| --- | --- |
| `apps/web/src/app` | Server-rendered pages and HTTP entry points |
| `apps/web/src/features` | Interactive UI for sessions, profile, and resumes |
| `apps/web/src/server` | Owner resolution, HTTP limits, and private file operations |
| `packages/core` | Framework-independent profile contracts and input validation |
| `packages/db` | PostgreSQL schemas, migrations, transactions, and owner-scoped queries |

Routes and pages resolve a verified owner. Queries scope private records by that owner. Client components receive only the data needed by the screen and do not import database or credential modules. Private responses avoid shared caching. See [privacy and security](privacy-security.md).

## Data and change boundaries

The [Drizzle schema](../../packages/db/src/schema.ts), [SQL migrations](../../packages/db/migrations), and [integration tests](../../tests/phase1.test.mjs) describe current behavior. Each profile revision holds structured sections. Version writes check the last observed revision and append an immutable row. Restoring an earlier version creates a successor with its source revision. A resume row identifies its owner, opaque storage ID, digest, and deletion state. The [local runbook](../planning/phase1-local.md) describes the storage lifecycle.

Keep applied migrations immutable. For schema changes, verify clean installation and upgrades from the previous supported schema. Preserve owner scope on cross-record references, using composite keys where practical. A destructive migration requires a reviewed backup and recovery plan.

## Decisions and scope

- [ADR 0001](decisions/0001-typescript-nextjs.md) covers TypeScript and Next.js feature boundaries.
- [ADR 0003](decisions/0003-private-data-and-auth.md) covers owner identity and private storage.
- [ADR 0002](decisions/0002-durable-worker-postgresql.md) proposes the PostgreSQL-backed worker for Phase 2. [The roadmap](../planning/implementation-plan.md) defines the evidence needed before scheduled collection.

Add packages or infrastructure when a real vertical slice needs them. Product outcomes and limits are defined in the [requirements](../product/requirements.md).

## Phase 3A job matching

An authenticated owner can run deterministic matching from a job detail page. Each result references one immutable JD snapshot and one active profile revision. Profile skills, dated experience, and explicit preferences are the only owner inputs. The rules count overlapping dated months once and leave unsupported facts unresolved. Work authorization and sponsorship compare explicit posting statements with optional self-reported profile answers. The result is a review aid.

One insert-only analysis record is stored per owner, job, JD revision, profile revision, and rule version. The detail page labels an older result stale when either source revision or the rule version changes. It preserves evidence for review and requires an explicit rerun against the current pair. The collector has no analysis access. After approving deployment, apply the additive migration and grant the web role SELECT and INSERT on the new table before deploying the web code. Existing owner profile records, JD snapshots, and collection workflows require no changes.

## Phase 3B tailored resumes

A resume revision pins the owner, JD snapshot, Career Profile revision and saved match. Approved revisions created by the original template renderer remain downloadable. New revisions use the Master Resume flow.

### Master Resume review

Master versions register the original one-page PDF and, optionally, an editable DOCX supplied by the owner. The app stores the exact files in PostgreSQL as authenticated AES-256-GCM ciphertext and verifies SHA-256 on download. Files are scoped to the owner, capped at 2 MiB each and 25 MiB in total, and served as private attachments. An unused Master version and its assets can be deleted in one transaction. Versions referenced by a company review remain available.

New company reviews pin the Master version and the current match. Rules propose moving existing Summary sentences, Skills entries, or adjacent Experience bullets when supported by JD and Profile evidence. Ambiguous text and absent sections can yield zero suggestions. Review and approval append separate revisions. An unchanged approval references the original Master PDF. For an edited copy, the owner checks layout in the editor used to export it, then uploads the final PDF. The app requires one page, equivalent extractable text with the accepted replacements, and the original link targets. It preserves the submitted final file verbatim.

The additive release applies migrations `0003` and `0004` before deployment. Set a fresh base64-encoded 32-byte `JOBFLOW_RESUME_FILE_KEY` in the Production Vercel environment, backed up separately from the DB archive. Preserve this key for recovery. A key change requires explicit re-encryption planning. Grant the web role SELECT and INSERT on resume revisions, and SELECT, INSERT and DELETE on the Master and asset tables. Collector permissions remain unchanged. Preview keeps its fail-closed behavior and has no Production key.

## Phase 4 application tracking

Collected and manually registered postings start in Preparing. Submission requires an explicit owner action with the actual local submission time, its IANA time zone, and the resume filename and version. The owner may keep the submitted answers or an external version reference in the submission snapshot. Only metadata is recorded for application documents. Current status and private notes are editable, while status events and submission evidence are append-only. Counts use submission time for confirmed submissions and recorded event time for other activity. The response denominator is the number of applications submitted within the selected period.

The additive migration `0005` needs to be applied before deploying the tracker. Use the application-specific grants in `ops/neon/grants.sql` for the web role. The collector needs no new permissions. Tracker entries do not write to the employer website.

Migration `0006` adds the submitted calendar date. Exact submissions retain their timestamp and historical event evidence. Submissions with a known date and unknown time store a null timestamp and count on the calendar date supplied by the owner. Apply `0006` and grant the web role UPDATE on `application.submitted_date` before deploying the updated web code.
