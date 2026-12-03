import Link from 'next/link'
import { notFound } from 'next/navigation'
import { jobDetails } from '@jobflow/db/jobs'
import { postingSignals } from '@jobflow/core/posting'
import { localDate } from '../../../../features/format'
import { pageOwner } from '../../../../server/page-owner'

export default async function JobDetail({ params }: { params: Promise<{ id: string }> }) {
  await pageOwner()
  const { id } = await params
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) notFound()
  const job = await jobDetails(id)
  if (!job) notFound()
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
      <div><dt className="inline font-medium">Canadian work authorization requirement </dt>
        <dd className="inline">{signals.workAuthorization}</dd></div>
      <div><dt className="inline font-medium">Visa sponsorship </dt>
        <dd className="inline">{signals.sponsorship.replace('_', ' ')}</dd></div>
    </dl>
    <h2>Job description</h2>
    <p className="whitespace-pre-wrap break-words">{job.jd}</p>
  </article>
}
