'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { ResumeAction, ResumeFact } from '@jobflow/core/resume-draft'

export function ResumeEditor({ jobId, latest, generation, draft }: {
  jobId: string
  latest: number
  generation: { jobRevision: number; profileRevision: number } | null
  draft: { facts: ResumeFact[]; catalog: ResumeFact[]; profileRevision: number } | null
}) {
  const router = useRouter()
  const [ids, setIds] = useState(draft?.facts.map(({ id }) => id) ?? [])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const available = new Map(draft?.catalog.map((item) => [item.id, item]))
  const selection = ids.flatMap((id) => available.get(id) ?? [])
  const remaining = draft?.catalog.filter((item) => !ids.includes(item.id)) ?? []
  const [addition, setAddition] = useState('')

  function move(index: number, direction: -1 | 1) {
    const next = [...ids]
    ;[next[index], next[index + direction]] = [next[index + direction], next[index]]
    setIds(next)
  }

  async function submit(action: ResumeAction) {
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/jobs/' + jobId + '/resume', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
      })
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
    {draft && <section aria-labelledby="edit-resume" className="grid gap-3">
      <h2 id="edit-resume">Edit draft</h2>
      <p className="text-sm text-muted">Add, remove, or reorder profile facts within each PDF section.
        To change wording, edit the Career Profile and generate a new draft.</p>
      <ol className="grid gap-2">
        {selection.map((item, index) => <li key={item.id} className="grid gap-1 rounded-lg border border-line p-3">
          <div className="break-words"><strong>{item.section}</strong> · {item.text}</div>
          <Link className="text-link w-fit break-words text-sm" href={'/profile?version=' + draft.profileRevision}>
            {item.source}
          </Link>
          {item.id !== 'personal.name' && <div className="flex flex-wrap gap-2">
            <button type="button" className="button" aria-label={'Move item ' + (index + 1) + ' up'}
              disabled={pending || selection[index - 1]?.section !== item.section || selection[index - 1]?.id === 'personal.name'}
              onClick={() => move(index, -1)}>↑</button>
            <button type="button" className="button" aria-label={'Move item ' + (index + 1) + ' down'}
              disabled={pending || selection[index + 1]?.section !== item.section}
              onClick={() => move(index, 1)}>↓</button>
            <button type="button" className="button" aria-label={'Remove item ' + (index + 1)} disabled={pending}
              onClick={() => setIds(ids.filter((id) => id !== item.id))}>Remove</button>
          </div>}
        </li>)}
      </ol>
      {remaining.length > 0 && <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1">
          Add a profile fact
          <select className="min-w-0" value={addition} onChange={(event) => setAddition(event.target.value)} disabled={pending}>
            <option value="">Choose a fact</option>
            {remaining.map((item) => <option key={item.id} value={item.id}>
              {item.section} · {item.text.slice(0, 110)}
            </option>)}
          </select>
        </label>
        <button type="button" className="button" disabled={!addition || pending || ids.length >= 32} onClick={() => {
          const section = available.get(addition)?.section
          const position = selection.findLastIndex((fact) => fact.section === section) + 1
          const next = [...ids]
          next.splice(position || next.length, 0, addition)
          setIds(next)
          setAddition('')
        }}>Add</button>
      </div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" disabled={pending}
          onClick={() => void submit({ action: 'save', expected: latest, ids })}>Save edits</button>
        <button type="button" className="button" disabled={pending}
          onClick={() => void submit({ action: 'approve', expected: latest, ids })}>Approve for PDF</button>
      </div>
    </section>}
    {generation && <button type="button" className="button w-fit" disabled={pending}
      onClick={() => void submit({ action: 'generate', expected: latest, ...generation })}>
      {latest ? 'Generate a new draft' : 'Generate resume draft'}
    </button>}
    {error && <p className="message" role="alert">{error}</p>}
  </div>
}
