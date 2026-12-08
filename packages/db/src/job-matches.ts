import { and, desc, eq, sql } from 'drizzle-orm'
import { analyzeJob, matchRuleVersion } from '@jobflow/core/job-match'
import { database } from './client.ts'
import { currentProfile } from './profile.ts'
import { jobDetails } from './jobs.ts'
import { jobMatch } from './schema.ts'

export async function matchState(ownerId: string, jobId: string, jobRevision: number) {
  const profile = await currentProfile(ownerId)
  const profileRevision = profile && !profile.archived ? profile.revision : null
  const exact = sql`case when ${jobMatch.jobRevision} = ${jobRevision}
    and ${jobMatch.profileRevision} = ${profileRevision}
    and ${jobMatch.ruleVersion} = ${matchRuleVersion} then 0 else 1 end`
  const [latest] = await database().select().from(jobMatch)
    .where(and(eq(jobMatch.ownerId, ownerId), eq(jobMatch.jobId, jobId)))
    .orderBy(exact, desc(jobMatch.createdAt), desc(jobMatch.jobRevision), desc(jobMatch.profileRevision), desc(jobMatch.ruleVersion))
    .limit(1)
  const stale = Boolean(latest && (latest.jobRevision !== jobRevision ||
    latest.profileRevision !== profileRevision || latest.ruleVersion !== matchRuleVersion))
  return { latest, profileRevision, stale }
}

export async function createMatch(ownerId: string, jobId: string, expected: { jobRevision: number; profileRevision: number }) {
  const [job, profile] = await Promise.all([jobDetails(jobId), currentProfile(ownerId)])
  if (!job) return 404
  if (!profile || profile.archived) return 409
  if (job.revision !== expected.jobRevision || profile.revision !== expected.profileRevision) return 409
  // Each record is immutable. Races after these reads can only make the saved
  // revision pair stale; they cannot change the inputs or reuse another owner's profile.
  const createdAt = new Date()
  await database().insert(jobMatch).values({
    ownerId, jobId, jobRevision: job.revision, profileRevision: profile.revision,
    ruleVersion: matchRuleVersion, createdAt, result: analyzeJob(job, profile, createdAt.toISOString()),
  }).onConflictDoNothing()
  return 200
}
