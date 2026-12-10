'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { MasterAction, ResumeChange } from '@jobflow/core/master-tailoring'

export function ResumeEditor({ jobId, latest, generation, review }: {
  jobId: string
  latest: number
  generation: { jobRevision: number; profileRevision: number; masterRevision: number } | null
  review: { changes: ResumeChange[]; accepted: ResumeChange['id'][] | null; profileRevision: number } | null
}) {
  const router = useRouter()
  const [accepted, setAccepted] = useState(review?.accepted ?? [])
  const [final, setFinal] = useState<File | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const previous = review?.accepted
  const saved = previous != null && previous.length === accepted.length && accepted.every((id) => previous.includes(id))

  async function submit(action: MasterAction | File) {
    setPending(true)
    setError('')
    try {
      const path = '/api/jobs/' + jobId + '/resume'
      const response = action instanceof File
        ? await fetch(path + '/' + latest, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: action })
        : await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) })
      const body = await response.json()
      if (!response.ok || typeof body.revision !== 'number') {
        setError(body.error ?? 'Could not save this resume.')
        return
      }
      router.push('/jobs/' + jobId + '/resume?version=' + body.revision)
      router.refresh()
    } catch {
      setError('Could not save this resume.')
    } finally {
      setPending(false)
    }
  }

  return <div className="grid gap-4">
    {review && <section aria-labelledby="review-resume" className="grid gap-3">
      <h2 id="review-resume">Review changes</h2>
      {review.changes.length === 0 && <p>No supported edits were identified. The original PDF is ready to use.</p>}
      {review.changes.map((change) => <article key={change.id} className="grid gap-2 rounded-lg border border-line p-3">
        <h3>{change.label}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <p className="min-w-0 break-words"><strong>Original</strong><br />{change.before}</p>
          <p className="min-w-0 break-words"><strong>Proposed</strong><br />{change.after}</p>
        </div>
        <p>{change.reason}</p>
        <ul className="grid gap-1 text-sm text-muted">
          {change.evidence.map((item, index) => <li key={index} className="break-words">
            {item.source === 'jd' ? 'JD' : <a className="text-link" href={'/profile?version=' + review.profileRevision}>Profile</a>}
            {' · '}{item.field}{' · '}{item.excerpt}
          </li>)}
        </ul>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={accepted.includes(change.id)} disabled={pending}
            onChange={(event) => setAccepted(event.target.checked ? [...accepted, change.id] : accepted.filter((id) => id !== change.id))} />
          Accept this change
        </label>
      </article>)}
      <button type="button" className="button w-fit" disabled={pending || saved}
        onClick={() => void submit({ action: 'review', expected: latest, accepted })}>Save review</button>
      {saved && (accepted.length === 0 ?
        <button type="button" className="button w-fit" disabled={pending}
          onClick={() => void submit({ action: 'approve', expected: latest })}>Approve original PDF</button> :
        <div className="grid gap-2">
          <p>Apply the accepted changes to an editable copy. Export one page with the original links intact.</p>
          <label className="grid gap-1 min-w-0">Final PDF
            <input className="min-w-0" type="file" accept=".pdf,application/pdf" disabled={pending}
              onChange={(event) => setFinal(event.target.files?.[0] ?? null)} />
          </label>
          <button type="button" className="button w-fit" disabled={pending || !final}
            onClick={() => { if (final) void submit(final) }}>Upload and approve final PDF</button>
        </div>)}
    </section>}
    {generation && <button type="button" className="button w-fit" disabled={pending}
      onClick={() => void submit({ action: 'generate', expected: latest, ...generation })}>
      {latest ? 'Start a new review' : 'Find suggested changes'}
    </button>}
    {error && <p className="message" role="alert">{error}</p>}
  </div>
}
