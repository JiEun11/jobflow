import { sql } from 'drizzle-orm'
import { bigint, boolean, check, customType, date, foreignKey, index, integer, jsonb, pgSchema, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import type { ApplicationStage, ApplicationSubmissionEvidence } from '@jobflow/core/applications'
import type { JobMatch } from '@jobflow/core/job-match'
import type { Profile } from '@jobflow/core/profile'
import type { ResumeChange } from '@jobflow/core/master-tailoring'
import type { ResumeFact } from '@jobflow/core/resume-draft'


const instant = (name: string) => timestamp(name, { withTimezone: true, precision: 3 })

export const user = pgTable('auth_user', {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
})

export const session = pgTable('auth_session', {
  id: text().primaryKey(),
  token: text().notNull().unique(),
  expiresAt: instant('expires_at').notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
})

export const account = pgTable('auth_account', {
  id: text().primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: instant('access_token_expires_at'),
  refreshTokenExpiresAt: instant('refresh_token_expires_at'),
  scope: text(),
  password: text(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
})

export const verification = pgTable('auth_verification', {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: instant('expires_at').notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
})

export const rateLimit = pgTable('auth_rate_limit', {
  id: text().primaryKey(),
  key: text().notNull().unique(),
  count: integer().notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
})

export const owner = pgTable('owner', {
  slot: integer().primaryKey().default(1),
  userId: text('user_id').notNull().unique().references(() => user.id),
}, (table) => [check('owner_singleton', sql`${table.slot} = 1`)])

export const profileVersion = pgTable('profile_version', {
  ownerId: text('owner_id').notNull().references(() => owner.userId),
  revision: integer().notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  archived: boolean().default(false).notNull(),
  restoredFrom: integer('restored_from'),
  personal: jsonb().$type<Profile['personal']>().notNull(),
  experiences: jsonb().$type<Profile['experiences']>().notNull(),
  skills: jsonb().$type<Profile['skills']>().notNull(),
  projects: jsonb().$type<Profile['projects']>().notNull(),
  education: jsonb().$type<Profile['education']>().notNull(),
  preferences: jsonb().$type<Profile['preferences']>().notNull(),
}, (table) => [
  primaryKey({ columns: [table.ownerId, table.revision] }),
  check('profile_positive_revision', sql`${table.revision} > 0`),
  check('profile_prior_restore', sql`${table.restoredFrom} > 0 AND ${table.restoredFrom} < ${table.revision}`),
])

export const resume = pgTable('resume', {
  id: uuid().primaryKey(),
  ownerId: text('owner_id').notNull().references(() => owner.userId),
  filename: text().notNull(),
  byteSize: integer('byte_size').notNull(),
  digest: text().notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  deletionRequestedAt: instant('deletion_requested_at'),
}, (table) => [check('resume_size', sql`${table.byteSize} > 0 AND ${table.byteSize} <= 5242880`)])

export const collection = pgSchema('jobflow_collection')
export const collectionStatus = collection.enum('status', ['running', 'success', 'partial', 'failed'])

export const collectionRun = collection.table('run', {
  day: date().primaryKey(),
  attempt: integer().notNull(),
  status: collectionStatus().notNull(),
  startedAt: instant('started_at').notNull(),
  finishedAt: instant('finished_at'),
  leaseUntil: instant('lease_until').notNull(),
})

export const collectionAttempt = collection.table('attempt', {
  day: date().notNull().references(() => collectionRun.day),
  attempt: integer().notNull(),
  trigger: text().notNull(),
  status: collectionStatus().notNull(),
  startedAt: instant('started_at').notNull(),
  finishedAt: instant('finished_at'),
  error: text(),
}, (table) => [
  primaryKey({ columns: [table.day, table.attempt] }),
  check('collection_trigger', sql`${table.trigger} in ('schedule', 'manual')`),
])

export const collectionBoard = collection.table('board_result', {
  day: date().notNull(),
  attempt: integer().notNull(),
  board: text().notNull(),
  status: collectionStatus().notNull(),
  added: integer().notNull().default(0),
  revised: integer().notNull().default(0),
  matched: integer().notNull().default(0),
  httpAttempts: integer('http_attempts').notNull(),
  error: text(),
}, (table) => [
  primaryKey({ columns: [table.day, table.attempt, table.board] }),
  foreignKey({ columns: [table.day, table.attempt], foreignColumns: [collectionAttempt.day, collectionAttempt.attempt] }),
])

export const job = collection.table('job', {
  id: uuid().primaryKey().defaultRandom(),
  provider: text().notNull(),
  board: text().notNull(),
  externalId: text('external_id').notNull(),
  revision: integer().notNull(),
  firstSeenAt: instant('first_seen_at').notNull(),
  lastSeenAt: instant('last_seen_at').notNull(),
}, (table) => [unique().on(table.provider, table.board, table.externalId)])

export const jobSnapshot = collection.table('job_snapshot', {
  jobId: uuid('job_id').notNull().references(() => job.id),
  revision: integer().notNull(),
  digest: text().notNull(),
  title: text().notNull(),
  company: text().notNull(),
  location: text().notNull(),
  url: text().notNull(),
  jd: text().notNull(),
  priority: integer().notNull(),
  capturedAt: instant('captured_at').notNull(),
}, (table) => [primaryKey({ columns: [table.jobId, table.revision] })])

export const jobMatch = pgTable('job_match', {
  ownerId: text('owner_id').notNull(),
  jobId: uuid('job_id').notNull(),
  jobRevision: integer('job_revision').notNull(),
  profileRevision: integer('profile_revision').notNull(),
  ruleVersion: integer('rule_version').notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  result: jsonb().$type<JobMatch>().notNull(),
}, (table) => [
  primaryKey({ name: 'job_match_pk', columns: [table.ownerId, table.jobId, table.jobRevision, table.profileRevision, table.ruleVersion] }),
  foreignKey({ name: 'job_match_profile_revision_fk', columns: [table.ownerId, table.profileRevision], foreignColumns: [profileVersion.ownerId, profileVersion.revision] }),
  foreignKey({ name: 'job_match_jd_revision_fk', columns: [table.jobId, table.jobRevision], foreignColumns: [jobSnapshot.jobId, jobSnapshot.revision] }),
])

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

export const resumeAsset = pgTable('resume_asset', {
  ownerId: text('owner_id').notNull().references(() => owner.userId),
  id: uuid().notNull(),
  format: text().$type<'pdf' | 'docx'>().notNull(),
  size: integer().notNull(),
  digest: text().notNull(),
  ciphertext: bytea().notNull(),
}, (table) => [
  primaryKey({ name: 'resume_asset_pk', columns: [table.ownerId, table.id] }),
  check('resume_asset_format_size', sql`${table.format} in ('pdf','docx') and ${table.size} between 1 and 2097152
    and octet_length(${table.ciphertext}) = ${table.size} + 28 and ${table.digest} ~ '^[0-9a-f]{64}$'`),
])

export const masterResume = pgTable('master_resume', {
  ownerId: text('owner_id').notNull(),
  revision: integer().generatedAlwaysAsIdentity().notNull(),
  pdfId: uuid('pdf_id').notNull(),
  docxId: uuid('docx_id'),
  createdAt: instant('created_at').defaultNow().notNull(),
}, (table) => [
  primaryKey({ name: 'master_resume_pk', columns: [table.ownerId, table.revision] }),
  foreignKey({ name: 'master_resume_pdf_fk', columns: [table.ownerId, table.pdfId], foreignColumns: [resumeAsset.ownerId, resumeAsset.id] }),
  foreignKey({ name: 'master_resume_docx_fk', columns: [table.ownerId, table.docxId], foreignColumns: [resumeAsset.ownerId, resumeAsset.id] }),
])

export const resumeRevision = pgTable('resume_revision', {
  ownerId: text('owner_id').notNull(),
  jobId: uuid('job_id').notNull(),
  revision: integer().notNull(),
  jobRevision: integer('job_revision').notNull(),
  profileRevision: integer('profile_revision').notNull(),
  ruleVersion: integer('rule_version').notNull(),
  template: integer().notNull(),
  approved: boolean().notNull(),
  facts: jsonb().$type<ResumeFact[]>().notNull(),
  masterRevision: integer('master_revision'),
  changes: jsonb().$type<ResumeChange[]>(),
  accepted: jsonb().$type<ResumeChange['id'][]>(),
  finalPdfId: uuid('final_pdf_id'),
  createdAt: instant('created_at').defaultNow().notNull(),
}, (table) => [
  primaryKey({ name: 'resume_revision_pk', columns: [table.ownerId, table.jobId, table.revision] }),
  foreignKey({ name: 'resume_revision_match_fk',
    columns: [table.ownerId, table.jobId, table.jobRevision, table.profileRevision, table.ruleVersion],
    foreignColumns: [jobMatch.ownerId, jobMatch.jobId, jobMatch.jobRevision, jobMatch.profileRevision, jobMatch.ruleVersion] }),
  foreignKey({ name: 'resume_revision_master_fk', columns: [table.ownerId, table.masterRevision],
    foreignColumns: [masterResume.ownerId, masterResume.revision] }),
  foreignKey({ name: 'resume_revision_final_fk', columns: [table.ownerId, table.finalPdfId],
    foreignColumns: [resumeAsset.ownerId, resumeAsset.id] }),
  check('resume_revision_master_state', sql`(${table.masterRevision} is null and ${table.changes} is null
     and ${table.accepted} is null and ${table.finalPdfId} is null) or
    (${table.masterRevision} is not null and ${table.changes} is not null and
      ((not ${table.approved} and ${table.finalPdfId} is null) or
       (${table.approved} and case when jsonb_typeof(${table.accepted}) = 'array'
         then (jsonb_array_length(${table.accepted}) > 0) = (${table.finalPdfId} is not null) else false end)))`),
  check('resume_revision_positive', sql`${table.revision} > 0 and ${table.template} > 0`),
])

export const application = pgTable('application', {
  id: uuid().primaryKey().defaultRandom(),
  ownerId: text('owner_id').notNull().references(() => owner.userId),
  jobId: uuid('job_id').references(() => job.id),
  company: text().notNull(),
  title: text().notNull(),
  jdUrl: text('jd_url').notNull(),
  applyUrl: text('apply_url').notNull(),
  jdKey: text('jd_key').notNull(),
  applyKey: text('apply_key').notNull(),
  stage: text().$type<ApplicationStage>().notNull(),
  revision: integer().notNull().default(1),
  submittedDate: date('submitted_date'),
  submittedAt: instant('submitted_at'),
  nextAction: text('next_action').notNull().default(''),
  followUpOn: date('follow_up_on'),
  notes: text().notNull().default(''),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (t) => [
  unique().on(t.ownerId, t.id), unique().on(t.ownerId, t.jobId),
  index().on(t.ownerId, t.jdKey), index().on(t.ownerId, t.applyKey), index().on(t.ownerId, t.updatedAt, t.id),
  index().on(t.ownerId, t.submittedAt), index().on(t.ownerId, t.submittedDate),
])

export const applicationEvent = pgTable('application_event', {
  ownerId: text('owner_id').notNull(),
  applicationId: uuid('application_id').notNull(),
  revision: integer().notNull(),
  stage: text().$type<ApplicationStage>().notNull(),
  at: instant('at').notNull().defaultNow(),
  submission: jsonb().$type<ApplicationSubmissionEvidence>(),
}, (t) => [
  primaryKey({ columns: [t.ownerId, t.applicationId, t.revision] }),
  foreignKey({ columns: [t.ownerId, t.applicationId], foreignColumns: [application.ownerId, application.id] }),
  index().on(t.ownerId, t.at),
])
