import { and, desc, eq } from 'drizzle-orm'
import { matchRuleVersion } from '@jobflow/core/job-match'
import { recommendedFacts, resumeCatalog, resumeTemplate, selectedFacts } from '@jobflow/core/resume-draft'
import type { ResumeAction, ResumeFact } from '@jobflow/core/resume-draft'
import { database } from './client.ts'
import { jobDetails } from './jobs.ts'
import { currentProfile } from './profile.ts'
import { jobMatch, resumeRevision } from './schema.ts'

const byJob = (ownerId: string, jobId: string) =>
  and(eq(resumeRevision.ownerId, ownerId), eq(resumeRevision.jobId, jobId))
const versions = (ownerId: string, jobId: string) => database().select().from(resumeRevision)
  .where(byJob(ownerId, jobId)).orderBy(desc(resumeRevision.revision))

async function activeSources(ownerId: string, jobId: string) {
  const [job, profile] = await Promise.all([jobDetails(jobId), currentProfile(ownerId)])
  if (!job || !profile || profile.archived) return { job, profile: null, analysis: undefined }
  const [analysis] = await database().select().from(jobMatch).where(and(
    eq(jobMatch.ownerId, ownerId), eq(jobMatch.jobId, jobId), eq(jobMatch.jobRevision, job.revision),
    eq(jobMatch.profileRevision, profile.revision), eq(jobMatch.ruleVersion, matchRuleVersion),
  ))
  return { job, profile, analysis }
}

export async function findResumeRevision(ownerId: string, jobId: string, revision: number) {
  const [record] = await database().select().from(resumeRevision).where(and(
    byJob(ownerId, jobId), eq(resumeRevision.revision, revision),
  ))
  return record
}

export async function resumeWorkspace(ownerId: string, jobId: string, requested: number | null) {
  const [{ job, profile, analysis }, [latest], history] = await Promise.all([
    activeSources(ownerId, jobId), versions(ownerId, jobId).limit(1),
    database().select({ revision: resumeRevision.revision, approved: resumeRevision.approved,
      jobRevision: resumeRevision.jobRevision, profileRevision: resumeRevision.profileRevision,
      ruleVersion: resumeRevision.ruleVersion, template: resumeRevision.template,
    }).from(resumeRevision).where(byJob(ownerId, jobId)).orderBy(desc(resumeRevision.revision)),
  ])
  if (!job) return null
  const record = requested === null || requested === latest?.revision ? latest : await findResumeRevision(ownerId, jobId, requested)
  if (requested !== null && !record) return null
  const stale = (version: typeof history[number]) => version.jobRevision !== job.revision ||
    version.profileRevision !== profile?.revision || version.ruleVersion !== matchRuleVersion || version.template !== resumeTemplate
  const editable = record && record.revision === latest?.revision && !record.approved && !stale(record)
  return {
    title: job.title, jobRevision: job.revision, profileRevision: profile?.revision, canGenerate: Boolean(analysis),
    latestRevision: latest?.revision ?? 0, record, stale: record ? stale(record) : false,
    history: history.map((version) => ({ ...version, stale: stale(version) })),
    catalog: editable && profile && analysis ? resumeCatalog(profile, job, analysis.result) : null,
  }
}

export async function saveResumeRevision(ownerId: string, jobId: string, action: ResumeAction,
  approvalError: (facts: ResumeFact[]) => Promise<string | null>) {
  const [{ job, profile, analysis }, [latest]] = await Promise.all([
    activeSources(ownerId, jobId), versions(ownerId, jobId).limit(1),
  ])
  if (!job) return { status: 404 as const, error: 'Job unavailable.' }
  if (!profile || !analysis) return { status: 409 as const, error: 'Run Career match on the current JD and profile first.' }
  if ((latest?.revision ?? 0) !== action.expected) return { status: 409 as const, error: 'The resume changed. Reload and try again.' }
  const catalog = resumeCatalog(profile, job, analysis.result)
  let facts: ResumeFact[]
  if (action.action === 'generate') {
    if (action.jobRevision !== job.revision || action.profileRevision !== profile.revision) {
      return { status: 409 as const, error: 'The JD or profile changed. Reload and try again.' }
    }
    facts = recommendedFacts(catalog)
  } else {
    if (!latest || latest.approved || latest.jobRevision !== job.revision || latest.profileRevision !== profile.revision ||
        latest.ruleVersion !== analysis.ruleVersion || latest.template !== resumeTemplate) {
      return { status: 409 as const, error: 'Generate a new draft for these source revisions.' }
    }
    const selection = selectedFacts(catalog, action.ids)
    if (!selection) return { status: 400 as const, error: 'Select distinct facts from the pinned profile, including the name.' }
    facts = selection
  }
  if (action.action === 'approve') {
    const error = await approvalError(facts)
    if (error) return { status: 422 as const, error }
  }
  // The immutable match pins both source revisions. A parallel writer can only
  // claim this next revision once. A source update can make the stored result stale.
  const revision = action.expected + 1
  const [saved] = await database().insert(resumeRevision).values({
    ownerId, jobId, revision, jobRevision: job.revision, profileRevision: profile.revision,
    ruleVersion: analysis.ruleVersion, approved: action.action === 'approve', template: resumeTemplate, facts,
  }).onConflictDoNothing().returning({ revision: resumeRevision.revision })
  return saved ? { status: 201 as const, revision }
    : { status: 409 as const, error: 'The resume changed. Reload and try again.' }
}
