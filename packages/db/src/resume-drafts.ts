import { and, desc, eq } from 'drizzle-orm'
import { matchRuleVersion } from '@jobflow/core/job-match'
import { proposedChanges } from '@jobflow/core/master-tailoring'
import type { MasterAction } from '@jobflow/core/master-tailoring'
import { database } from './client.ts'
import { jobDetails } from './jobs.ts'
import { currentProfile } from './profile.ts'
import { currentMaster, findAsset, lockResumeStorage, storeResumeAssets } from './master-resumes.ts'
import { job as jobTable, jobMatch, masterResume, profileVersion, resumeAsset, resumeRevision } from './schema.ts'

const template = 2
const byJob = (ownerId: string, jobId: string) =>
  and(eq(resumeRevision.ownerId, ownerId), eq(resumeRevision.jobId, jobId))
const versions = (ownerId: string, jobId: string) => database().select().from(resumeRevision)
  .where(byJob(ownerId, jobId)).orderBy(desc(resumeRevision.revision))

async function activeSources(ownerId: string, jobId: string) {
  const [job, profile, master] = await Promise.all([jobDetails(jobId), currentProfile(ownerId), currentMaster(ownerId)])
  if (!job || !profile || profile.archived) return { job, profile: null, master, analysis: undefined }
  const [analysis] = await database().select().from(jobMatch).where(and(
    eq(jobMatch.ownerId, ownerId), eq(jobMatch.jobId, jobId), eq(jobMatch.jobRevision, job.revision),
    eq(jobMatch.profileRevision, profile.revision), eq(jobMatch.ruleVersion, matchRuleVersion),
  ))
  return { job, profile, master, analysis }
}

export async function findResumeRevision(ownerId: string, jobId: string, revision: number) {
  const [record] = await database().select().from(resumeRevision).where(and(
    byJob(ownerId, jobId), eq(resumeRevision.revision, revision),
  ))
  return record
}

export async function resumeWorkspace(ownerId: string, jobId: string, requested: number | null) {
  const [{ job, profile, master, analysis }, [latest], history] = await Promise.all([
    activeSources(ownerId, jobId), versions(ownerId, jobId).limit(1),
    database().select({ revision: resumeRevision.revision, approved: resumeRevision.approved,
      jobRevision: resumeRevision.jobRevision, profileRevision: resumeRevision.profileRevision,
      ruleVersion: resumeRevision.ruleVersion, template: resumeRevision.template, masterRevision: resumeRevision.masterRevision,
    }).from(resumeRevision).where(byJob(ownerId, jobId)).orderBy(desc(resumeRevision.revision)),
  ])
  if (!job) return null
  const record = requested === null || requested === latest?.revision ? latest : await findResumeRevision(ownerId, jobId, requested)
  if (requested !== null && !record) return null
  const stale = (version: typeof history[number]) => version.jobRevision !== job.revision ||
    version.profileRevision !== profile?.revision || version.ruleVersion !== matchRuleVersion ||
    version.masterRevision !== master?.revision || version.template !== template
  const recordStale = record ? stale(record) : false
  return {
    title: job.title, jobRevision: job.revision, profileRevision: profile?.revision,
    masterRevision: master?.revision, hasMatch: Boolean(analysis),
    latestRevision: latest?.revision ?? 0, record, stale: recordStale,
    editable: Boolean(record && record.revision === latest?.revision && !record.approved && !recordStale),
    history: history.map((version) => ({ ...version, stale: stale(version) })),
  }
}

type Asset = typeof resumeAsset.$inferSelect
type DraftAction = MasterAction | { action: 'finalize'; expected: number; validate: (
  master: Asset, changes: NonNullable<typeof resumeRevision.$inferSelect.changes>
) => Promise<typeof resumeAsset.$inferInsert> }

const conflict = { status: 409 as const, error: 'The resume or its sources changed. Reload and try again.' }

export async function saveMasterRevision(ownerId: string, jobId: string, action: DraftAction,
  readMaster: (asset: Asset) => Promise<string>) {
  const [{ job, profile, master, analysis }, [latest]] = await Promise.all([
    activeSources(ownerId, jobId), versions(ownerId, jobId).limit(1),
  ])
  if (!job) return { status: 404 as const, error: 'Job unavailable.' }
  if (!profile || !analysis || !master) return { status: 409 as const, error: 'Register a Master and run Career match on the current JD and profile.' }
  if ((latest?.revision ?? 0) !== action.expected) return conflict
  let changes: NonNullable<typeof resumeRevision.$inferSelect.changes>
  let accepted: typeof resumeRevision.$inferSelect.accepted = null
  let finalPdf: typeof resumeAsset.$inferInsert | undefined
  if (action.action === 'generate') {
    if (action.masterRevision !== master.revision || action.jobRevision !== job.revision || action.profileRevision !== profile.revision) return conflict
    const asset = await findAsset(ownerId, master.pdfId)
    if (asset?.format !== 'pdf') return conflict
    changes = proposedChanges(await readMaster(asset), analysis.result)
  } else {
    if (!latest?.changes || latest.approved || latest.masterRevision !== master.revision || latest.jobRevision !== job.revision ||
        latest.profileRevision !== profile.revision || latest.ruleVersion !== analysis.ruleVersion || latest.template !== template) return conflict
    changes = latest.changes
    if (action.action === 'review') {
      const approved = new Set(action.accepted)
      if (approved.size !== action.accepted.length || action.accepted.some((id) => !changes.some((change) => change.id === id))) {
        return { status: 400 as const, error: 'Choose distinct changes from this draft.' }
      }
      accepted = action.accepted
    } else {
      accepted = latest.accepted
      if (!accepted) return { status: 409 as const, error: 'Save the review before approving a file.' }
      if (action.action === 'approve' && accepted.length) {
        return { status: 409 as const, error: 'Upload the final PDF with the accepted changes.' }
      }
      if (action.action === 'finalize') {
        if (!accepted.length) return { status: 409 as const, error: 'Approve the original PDF for an unchanged resume.' }
        const asset = await findAsset(ownerId, master.pdfId)
        if (asset?.format !== 'pdf') return conflict
        finalPdf = await action.validate(asset, changes.filter(({ id }) => accepted?.includes(id)))
      }
    }
  }
  const approved = action.action === 'approve' || action.action === 'finalize'
  return database().transaction(async (tx) => {
    await lockResumeStorage(tx, ownerId)
    const [head] = await tx.select({ revision: resumeRevision.revision }).from(resumeRevision)
      .where(byJob(ownerId, jobId)).orderBy(desc(resumeRevision.revision)).limit(1)
    const [current] = await tx.select({ revision: masterResume.revision }).from(masterResume)
      .where(eq(masterResume.ownerId, ownerId)).orderBy(desc(masterResume.revision)).limit(1)
    const [currentJD] = await tx.select({ revision: jobTable.revision }).from(jobTable).where(eq(jobTable.id, jobId))
    const [currentCareer] = await tx.select({ revision: profileVersion.revision }).from(profileVersion)
      .where(eq(profileVersion.ownerId, ownerId)).orderBy(desc(profileVersion.revision)).limit(1)
    if ((head?.revision ?? 0) !== action.expected || current?.revision !== master.revision ||
        currentJD?.revision !== job.revision || currentCareer?.revision !== profile.revision) return conflict
    if (finalPdf && !await storeResumeAssets(tx, ownerId, [finalPdf])) {
      return { status: 413 as const, error: 'Private resume storage is full (25 MiB).' }
    }
    const revision = action.expected + 1
    await tx.insert(resumeRevision).values({
      ownerId, jobId, revision, jobRevision: job.revision, profileRevision: profile.revision,
      ruleVersion: analysis.ruleVersion, approved, template, facts: [], masterRevision: master.revision,
      changes, accepted, finalPdfId: finalPdf?.id,
    })
    return { status: 201 as const, revision }
  })
}
