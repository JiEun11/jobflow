import Link from 'next/link'
import { notFound } from 'next/navigation'
import { resumeWorkspace } from '@jobflow/db/resume-drafts'
import { findMaster } from '@jobflow/db/master-resumes'
import { ResumeEditor } from '../../../../../features/jobs/resume-editor'
import { pageOwner } from '../../../../../server/page-owner'

export default async function ResumePage({ params, searchParams }: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ version?: string | string[] }>
}) {
  const ownerId = await pageOwner()
  const { id } = await params
  const { version } = await searchParams
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id) ||
      (version !== undefined && (typeof version !== 'string' || !/^[1-9]\d{0,9}$/.test(version) ||
        Number(version) > 2147483647))) notFound()
  const state = await resumeWorkspace(ownerId, id, version ? Number(version) : null)
  if (!state) notFound()
  const { record } = state
  const master = record?.masterRevision ? await findMaster(ownerId, record.masterRevision) : undefined
  const jobPath = '/jobs/' + id
  const review = state.editable && record?.changes ? {
    changes: record.changes, accepted: record.accepted, profileRevision: record.profileRevision,
  } : null
  return <article className="panel grid gap-4">
    <Link href={jobPath} className="text-link w-fit">Back to job</Link>
    <h1>Tailored resume</h1>
    <p className="break-words">{state.title}</p>
    <Link href="/master-resume" className="text-link w-fit">Manage Master Resume</Link>
    {record && <>
      <p>{'Version ' + record.revision + ' · ' + (record.approved ? 'Approved' : 'Draft') + (state.stale ? ' · Stale' : '')}</p>
      <p className="text-sm text-muted">JD revision {record.jobRevision} ·{' '}
        <Link className="text-link" href={'/profile?version=' + record.profileRevision}>Profile revision {record.profileRevision}</Link>
        {master && (' · Master v' + master.revision)}</p>
      {state.stale && <p>The sources or rules changed. Start a new review for the current versions.</p>}
      {master && <div className="flex flex-wrap gap-3">
        <a className="text-link" href={'/api/master-resumes/' + master.revision + '/pdf'}>Original Master PDF</a>
        {master.docxId && <a className="text-link" href={'/api/master-resumes/' + master.revision + '/docx'}>Editable Master DOCX</a>}
      </div>}
      {record.approved && <a className="button w-fit" href={'/api/jobs/' + id + '/resume/' + record.revision}>Download approved PDF</a>}
      {!review && record.changes && <ul className="grid gap-2">
        {record.changes.map((change) => <li key={change.id} className="break-words">
          <strong>{change.label}</strong>{record.accepted && (record.accepted.includes(change.id) ? ' · Accepted' : ' · Rejected')}
          <p>Original · {change.before}</p><p>Proposed · {change.after}</p><p>{change.reason}</p>
          <ul className="grid gap-1 text-sm">
            {change.evidence.map((item, index) => <li key={index}>
              {item.source === 'profile' ? <Link className="text-link" href={'/profile?version=' + record.profileRevision}>Profile</Link> : 'JD'}
              {' · '}{item.excerpt}
            </li>)}
          </ul>
        </li>)}
      </ul>}
    </>}
    {!state.masterRevision && <p>Register a Master PDF to start tailoring this job.</p>}
    {!state.hasMatch && <p><Link href={jobPath} className="text-link">Run Career match on the current JD and profile</Link> to continue.</p>}
    <ResumeEditor key={record?.revision ?? 0} jobId={id} latest={state.latestRevision} review={review}
      generation={state.hasMatch && state.profileRevision && state.masterRevision ? {
        jobRevision: state.jobRevision, profileRevision: state.profileRevision, masterRevision: state.masterRevision,
      } : null} />
    {state.history.length > 0 && <section aria-labelledby="resume-history" className="grid gap-2">
      <h2 id="resume-history">Resume history</h2>
      <ul className="grid gap-1">
        {state.history.map((item) => <li key={item.revision}>
          <Link className="text-link" href={jobPath + '/resume?version=' + item.revision}
            aria-current={item.revision === record?.revision ? 'page' : undefined}>Version {item.revision}</Link>
          {' · '}{item.approved ? 'Approved' : 'Draft'}{item.stale && ' · Stale'}
        </li>)}
      </ul>
    </section>}
  </article>
}
