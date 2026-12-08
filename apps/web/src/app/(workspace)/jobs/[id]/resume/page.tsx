import Link from 'next/link'
import { notFound } from 'next/navigation'
import { resumeWorkspace } from '@jobflow/db/resume-drafts'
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
  const jobPath = '/jobs/' + id
  const draft = record && state.catalog ? {
    facts: record.facts, catalog: state.catalog, profileRevision: record.profileRevision,
  } : null
  return <article className="panel grid gap-4">
    <Link href={jobPath} className="text-link w-fit">Back to job</Link>
    <h1>Tailored resume</h1>
    <p className="break-words">{state.title}</p>
    {record && <>
      <p>{'Version ' + record.revision + ' · ' + (record.approved ? 'Approved' : 'Draft') + (state.stale ? ' · Stale' : '')}</p>
      <p className="text-sm text-muted">JD revision {record.jobRevision} ·{' '}
        <Link className="text-link" href={'/profile?version=' + record.profileRevision}>Profile revision {record.profileRevision}</Link>
        {' · '}Matching rules {record.ruleVersion} · Template {record.template}</p>
      {state.stale && <p>The sources or rules changed. Generate a new draft after analyzing the current revisions.</p>}
      {record.approved && <a className="button w-fit" href={'/api/jobs/' + id + '/resume/' + record.revision}
        download="resume.pdf">Download approved PDF</a>}
      {!draft && <ul className="grid gap-2">
        {record.facts.map((fact) => <li key={fact.id} className="break-words">
          <strong>{fact.section}</strong> · {fact.text}
          <div className="text-sm"><Link className="text-link" href={'/profile?version=' + record.profileRevision}>
            {fact.source}
          </Link></div>
        </li>)}
      </ul>}
    </>}
    {!state.canGenerate && <p><Link href={jobPath} className="text-link">Run Career match on the current JD and profile</Link> to generate a draft.</p>}
    <ResumeEditor key={record?.revision ?? 0} jobId={id} latest={state.latestRevision} draft={draft}
      generation={state.canGenerate && state.profileRevision ? {
        jobRevision: state.jobRevision, profileRevision: state.profileRevision,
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
