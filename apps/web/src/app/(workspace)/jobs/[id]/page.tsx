import Link from 'next/link'
import { notFound } from 'next/navigation'
import { trackedJob } from '@jobflow/db/applications'
import { applicationStages } from '@jobflow/core/applications'
import { StartApplication } from '../../../../features/applications/start'
import { jobDetails } from '@jobflow/db/jobs'
import { postingSignals } from '@jobflow/core/posting'
import { matchState } from '@jobflow/db/job-matches'
import { AnalyzeButton } from '../../../../features/jobs/analyze-button'
import { localDate } from '../../../../features/format'
import { pageOwner } from '../../../../server/page-owner'

const statementComparison = {
  match: 'Profile answer aligns with the posting',
  mismatch: 'Profile answer differs from the posting',
  unknown: 'Needs confirmation',
}

export default async function JobDetail({ params }: { params: Promise<{ id: string }> }) {
  const owner = await pageOwner()
  const { id } = await params
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) notFound()
  const job = await jobDetails(id)
  if (!job) notFound()
  const [{ latest, profileRevision, stale }, application] = await Promise.all([
    matchState(owner, id, job.revision), trackedJob(owner, id, job.url),
  ])
  const signals = postingSignals(job.title, job.jd)
  return <article className="panel grid gap-4">
    <Link className="text-link w-fit" href="/#jobs">Back to jobs</Link>
    <h1 className="break-words">{job.title}</h1>
    <p>{job.company} · {job.location || 'Remote, Canada'}</p>
    <p className="text-sm text-muted">JD captured {localDate(job.capturedAt.toISOString())}</p>
    <a className="text-link w-fit" href={job.url} rel="noreferrer">
      {job.provider === 'greenhouse' ? 'Original posting' : 'Apply on employer site'}
    </a>
    <dl className="grid gap-1 text-sm">
      <div><dt className="inline font-medium">Seniority </dt><dd className="inline">{signals.seniority}</dd></div>
      <div><dt className="inline font-medium">Experience minimum mentioned </dt>
        <dd className="inline">{signals.years === null ? 'unknown' : signals.years + ' years'}</dd></div>
      {signals.skills.length > 0 && <div><dt className="inline font-medium">Technologies mentioned </dt>
        <dd className="inline">{signals.skills.join(', ')}</dd></div>}
    </dl>
    <section aria-labelledby="match-title" className="grid gap-3 rounded-xl border border-line p-4">
      <h2 id="match-title">Career match</h2>
      {latest && <>
        <p className="font-medium">{stale ? 'Stale analysis' : {
          priority: 'Priority application', review: 'Review needed', low: 'Lower priority',
        }[latest.result.priority]}</p>
        <p className="text-sm text-muted">JD revision {latest.jobRevision} · Profile revision {latest.profileRevision}
          {' · '}{localDate(latest.createdAt.toISOString())}</p>
        {stale && <p>The JD, profile, or matching rules changed. The evidence below is from the saved analysis.</p>}
        <p className="text-sm text-muted">Work authorization and sponsorship compare self-reported answers with the
          posting. Confirm employment eligibility and any sponsorship terms independently before relying on them.</p>
        <ul className="grid gap-3">
          {latest.result.findings.map((finding) => <li key={finding.label} className="border-t border-line pt-2">
            <strong>{finding.label}{finding.requirement && (' · ' + finding.requirement)} · {
              finding.label === 'Work authorization' || finding.label === 'Visa sponsorship'
                ? statementComparison[finding.status] : finding.status
            }</strong>
            <p className="text-sm">{finding.explanation}</p>
            {finding.evidence.length > 0 && <ul className="text-sm text-muted">
              {finding.evidence.map(({ source, field, excerpt, entryId }, i) => <li key={i} className="break-words">
                {source === 'profile' ? <Link className="text-link" href={'/profile?version=' + latest.profileRevision}
                  title={entryId ? 'Profile entry ' + entryId : undefined}>Profile</Link> : 'JD'}
                {' · '}{field}{' — '}{excerpt}
              </li>)}
            </ul>}
          </li>)}
        </ul>
      </>}
      {profileRevision === null ? <p><Link href="/profile" className="text-link">Save or restore a Career Profile</Link> to analyze this job.</p> :
        (!latest || stale) && <AnalyzeButton jobId={id} jobRevision={job.revision} profileRevision={profileRevision} />}
    </section>
    <Link href={'/jobs/' + id + '/resume'} className="text-link w-fit">Tailored resume</Link>
    {application ? <div className="grid gap-1">
      <Link className="text-link w-fit" href={'/applications/' + application.id}>Application · {applicationStages[application.stage]}</Link>
      {(application.submittedDate || application.submittedAt) && <p className="text-sm">An application has already been submitted for this posting.</p>}
    </div> : <StartApplication jobId={id} />}
    <h2>Job description</h2>
    <p className="whitespace-pre-wrap break-words">{job.jd}</p>
  </article>
}
