import { createHash } from 'node:crypto'
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { applicationCreate, applicationEdit, collectedPostingLinks, postingIdentity, submissionDate } from '@jobflow/core/applications'
import { database } from './client.ts'
import { jobDetails } from './jobs.ts'
import { application, applicationEvent } from './schema.ts'

type Create = ReturnType<typeof applicationCreate.parse>
type Edit = ReturnType<typeof applicationEdit.parse>

const postingKey = (url: string) => createHash('sha256').update(postingIdentity(url)).digest('hex')

export async function createApplication(ownerId: string, input: Create) {
  const jobId = input.kind === 'collected' ? input.jobId : null
  const job = input.kind === 'collected' ? await jobDetails(input.jobId) : null
  if (input.kind === 'collected' && !job) return { status: 404 as const }
  const posting = input.kind === 'manual'
    ? { company: input.company, title: input.title, jdUrl: input.jdUrl, applyUrl: input.applyUrl || input.jdUrl }
    : { company: job!.company, title: job!.title, ...collectedPostingLinks(job!.provider, job!.url) }
  const jdKey = postingKey(posting.jdUrl)
  const applyKey = postingKey(posting.applyUrl)
  const keys = [jdKey, applyKey]
  return database().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'applications:' + ownerId}, 0))`)
    const [existing] = await tx.select({ id: application.id, stage: application.stage, submittedDate: application.submittedDate, submittedAt: application.submittedAt })
      .from(application).where(and(eq(application.ownerId, ownerId), or(inArray(application.jdKey, keys),
        inArray(application.applyKey, keys), jobId ? eq(application.jobId, jobId) : undefined))).limit(1)
    if (existing) return { status: 409 as const, ...existing }
    const [row] = await tx.insert(application).values({ ...posting, ownerId, jobId, jdKey, applyKey, stage: 'preparing' })
      .returning({ id: application.id })
    await tx.insert(applicationEvent).values({ ownerId, applicationId: row.id, revision: 1, stage: 'preparing' })
    return { status: 201 as const, ...row }
  })
}

export const applicationsPageSize = 40

export function listApplications(ownerId: string, page: number) {
  return database().select({
    id: application.id, company: application.company, title: application.title, stage: application.stage,
    followUpOn: application.followUpOn, nextAction: application.nextAction,
  }).from(application).where(eq(application.ownerId, ownerId)).orderBy(desc(application.updatedAt), desc(application.id))
    .limit(applicationsPageSize + 1).offset((page - 1) * applicationsPageSize)
}

export async function trackedJob(ownerId: string, jobId: string, url: string) {
  const key = postingKey(url)
  const [row] = await database().select({ id: application.id, stage: application.stage, submittedDate: application.submittedDate, submittedAt: application.submittedAt })
    .from(application).where(and(eq(application.ownerId, ownerId),
      or(eq(application.jobId, jobId), eq(application.jdKey, key), eq(application.applyKey, key)))).limit(1)
  return row
}

export async function applicationDetails(ownerId: string, id: string) {
  const db = database()
  const [record] = await db.select().from(application).where(and(eq(application.ownerId, ownerId), eq(application.id, id)))
  if (!record) return null
  const history = await db.select().from(applicationEvent)
    .where(and(eq(applicationEvent.ownerId, ownerId), eq(applicationEvent.applicationId, id)))
    .orderBy(desc(applicationEvent.revision))
  return { record, history }
}

export function updateApplication(ownerId: string, id: string, input: Edit) {
  const key = and(eq(application.ownerId, ownerId), eq(application.id, id))
  return database().transaction(async (tx) => {
    const [current] = await tx.select().from(application).where(key).for('update')
    if (!current) return 404
    if (current.revision !== input.expectedRevision) return 409
    const { stage, submission, notes, nextAction, followUpOn } = input
    const submitted = current.submittedDate !== null || current.submittedAt !== null
    const now = new Date()
    if (submission && (submitted || submission.date > submissionDate(now, submission.timezone) ||
      (submission.at && new Date(submission.at) > now))) return 422
    if (stage === 'applied' && !submitted && !submission) return 422
    if (['screening', 'interview', 'offer', 'rejected'].includes(stage) && !submitted) return 422
    const revision = current.revision + 1
    await tx.update(application).set({ stage, notes, nextAction, followUpOn: followUpOn || null, revision,
      submittedDate: submission?.date ?? current.submittedDate,
      submittedAt: submission?.at ? new Date(submission.at) : current.submittedAt, updatedAt: now }).where(key)
    if (stage !== current.stage || submission) {
      await tx.insert(applicationEvent).values({ ownerId, applicationId: id, revision, stage, submission })
    }
    return 200
  })
}

export async function applicationStats(ownerId: string, zone: string) {
  const result = await database().execute<{
    period: string, submitted: number, interviews: number, responses: number, failed: number, on_hold: number,
  }>(sql`
    with periods as (
      select period, date_trunc(period, now() at time zone ${zone})::date as starts_on,
        date_trunc(period, now() at time zone ${zone}) at time zone ${zone} as starts
      from (values ('day'), ('week'), ('month')) as p(period)
    ), responses as (
      select application_id from public.application_event where owner_id = ${ownerId}
        and stage in ('screening', 'interview', 'offer', 'rejected') group by application_id
    )
    select p.period,
      (select count(*)::int from public.application a where a.owner_id = ${ownerId} and (a.submitted_at >= p.starts
        or (a.submitted_at is null and a.submitted_date >= p.starts_on))) as submitted,
      (select count(*)::int from public.application a join responses r on r.application_id = a.id
        where a.owner_id = ${ownerId} and (a.submitted_at >= p.starts
        or (a.submitted_at is null and a.submitted_date >= p.starts_on))) as responses,
      (select count(distinct e.application_id)::int from public.application_event e
        where e.owner_id = ${ownerId} and e.at >= p.starts and e.stage = 'interview') as interviews,
      (select count(distinct e.application_id)::int from public.application_event e
        where e.owner_id = ${ownerId} and e.at >= p.starts and e.stage = 'failed') as failed,
      (select count(distinct e.application_id)::int from public.application_event e
        where e.owner_id = ${ownerId} and e.at >= p.starts and e.stage = 'on_hold') as on_hold
    from periods p`)
  return result.rows
}
