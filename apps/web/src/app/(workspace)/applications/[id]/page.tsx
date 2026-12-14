import Link from 'next/link'
import { notFound } from 'next/navigation'
import { applicationJobId, applicationStages } from '@jobflow/core/applications'
import { applicationDetails } from '@jobflow/db/applications'
import { ApplicationEditor } from '../../../../features/applications/editor'
import { pageOwner } from '../../../../server/page-owner'

export default async function ApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const owner = await pageOwner()
  const { id } = await params
  if (!applicationJobId.safeParse(id).success) notFound()
  const data = await applicationDetails(owner, id)
  if (!data) notFound()
  const { record, history } = data
  const submission = history.find((entry) => entry.submission)?.submission
  return <div className="grid gap-5">
    <header className="grid gap-3">
      <Link className="text-link" href="/applications">All applications</Link>
      <h1 className="break-words">{record.company} · {record.title}</h1>
      <p>{applicationStages[record.stage]}</p>
      <div className="flex flex-wrap gap-4">
        <a className="text-link" href={record.jdUrl} rel="noreferrer">Official posting</a>
        <a className="text-link" href={record.applyUrl} rel="noreferrer">Employer application</a>
        {record.jobId && <Link className="text-link" href={'/jobs/' + record.jobId}>Collected posting</Link>}
      </div>
    </header>
    <ApplicationEditor record={{ id, revision: record.revision, submitted: Boolean(record.submittedDate || record.submittedAt),
      stage: record.stage, nextAction: record.nextAction, notes: record.notes, followUpOn: record.followUpOn ?? '' }} />
    {submission && <section className="panel grid gap-3">
      <h2>Submitted materials</h2>
      <p>{submission.at
        ? new Date(submission.at).toLocaleString('en-CA', { timeZone: submission.timezone, dateStyle: 'medium', timeStyle: 'short' })
        : record.submittedDate + ' · time unknown'} ({submission.timezone})</p>
      <p className="break-words">{submission.resumeFilename} · {submission.resumeVersion}</p>
      <p className="break-words">Cover letter {submission.coverLetterUsed ? submission.coverLetterVersion : 'not used'}</p>
      {submission.answers && <><h3>Answers</h3><p className="whitespace-pre-wrap break-words">{submission.answers}</p></>}
    </section>}
    <section className="panel grid gap-3">
      <h2>Status history</h2>
      <ol className="grid gap-2">{history.map((e) => <li key={e.revision}>
        {applicationStages[e.stage]} · <time dateTime={e.at.toISOString()}>{e.at.toISOString().slice(0,16).replace('T', ' ')} UTC</time>
      </li>)}</ol>
    </section>
  </div>
}
