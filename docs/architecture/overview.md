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

A resume is an owner-only version attached to a saved match, which pins the JD and Career Profile revisions. Ranking uses the match and the JD to order existing profile facts. The draft editor can add, remove and reorder facts from those sources. Changes to wording start in the profile and create a new revision. The draft copies selected text and source references. Private evidence notes and job text stay out of the export.

Generation, edits and approvals append rows to `resume_revision`. Revisions with old sources or rules are labeled stale. Approved historical versions remain available. Approval checks that text can render as a one-page US Letter PDF using the English template's standard fonts. Downloads render existing approved versions in memory through an authenticated route.

After approving deployment, apply migration `0003` and grant the web role SELECT and INSERT on `public.resume_revision` before deploying the web code. The collector has no access to resume revisions. Generated downloads operate independently of uploaded PDF storage.
