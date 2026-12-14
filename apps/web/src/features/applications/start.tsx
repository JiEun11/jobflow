'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'

export function StartApplication({ jobId }: { jobId?: string }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [existing, setExisting] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setPending(true)
    setError('')
    setExisting('')
    try {
      const response = await fetch('/api/applications', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(jobId ? { kind: 'collected', jobId } : { kind: 'manual', company: fields.get('company'),
          title: fields.get('title'), jdUrl: fields.get('jdUrl'), applyUrl: fields.get('applyUrl') || undefined }) })
      const data = await response.json() as { id?: string; error?: string }
      if (response.ok && data.id) router.push('/applications/' + data.id)
      else {
        setError(data.error ?? 'Could not save this application.')
        if (response.status === 409 && data.id) setExisting(data.id)
      }
    } catch { setError('Could not save this application.') }
    finally { setPending(false) }
  }

  return <form onSubmit={save} className="grid gap-3">
    {!jobId && <div className="grid gap-3 sm:grid-cols-2">
      <label>Company<input name="company" required maxLength={250} /></label>
      <label>Position<input name="title" required maxLength={250} /></label>
      <label>Official posting URL<input name="jdUrl" type="url" required maxLength={2000} /></label>
      <label>Application URL (optional)<input name="applyUrl" type="url" maxLength={2000} /></label>
    </div>}
    <button type="submit" disabled={pending} className="secondary w-fit">{jobId ? 'Track this application' : 'Add application'}</button>
    {error && <p role="alert">{error} {existing && <Link className="text-link" href={'/applications/' + existing}>Open existing application</Link>}</p>}
  </form>
}
