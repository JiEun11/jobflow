'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

export function MasterEditor({ versions }: { versions: { revision: number; hasDocx: boolean; date: string }[] }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function request(path: string, init: RequestInit) {
    setPending(true)
    setError('')
    try {
      const response = await fetch(path, init)
      if (!response.ok) {
        const body = await response.json()
        setError(body.error ?? 'Could not update the Master Resume.')
        return false
      }
      router.refresh()
      return true
    } catch {
      setError('Could not update the Master Resume.')
      return false
    } finally {
      setPending(false)
    }
  }

  return <div className="grid gap-4">
    <form className="grid gap-3" onSubmit={async (event) => {
      event.preventDefault()
      const form = event.currentTarget
      const data = new FormData(form)
      const docx = data.get('docx')
      if (docx instanceof File && !docx.size) data.delete('docx')
      if (await request('/api/master-resumes', { method: 'POST', body: data })) form.reset()
    }}>
      <p>Register the one-page final PDF and optionally its corresponding editable DOCX. Each file may be up to 2 MiB.</p>
      <label className="grid gap-1 min-w-0">Master PDF
        <input className="min-w-0" type="file" name="pdf" accept=".pdf,application/pdf" required disabled={pending} />
      </label>
      <label className="grid gap-1 min-w-0">Editable DOCX
        <input className="min-w-0" type="file" name="docx" accept=".docx" disabled={pending} />
      </label>
      <button className="button w-fit" type="submit" disabled={pending}>Register Master version</button>
    </form>
    {error && <p className="message" role="alert">{error}</p>}
    {versions.length > 0 && <ul className="grid gap-2" aria-label="Master versions">
      {versions.map(({ revision, hasDocx, date }, index) => <li key={revision} className="grid gap-2 border-t border-line pt-3">
        <p>{'Master v' + revision + (index === 0 ? ' · Current' : '') + ' · ' + date}</p>
        <div className="flex flex-wrap items-center gap-3">
          <a className="text-link" href={'/api/master-resumes/' + revision + '/pdf'}>Download PDF</a>
          {hasDocx && <a className="text-link" href={'/api/master-resumes/' + revision + '/docx'}>Download DOCX</a>}
          <button className="button" type="button" disabled={pending} onClick={() => {
            if (window.confirm('Delete this unused Master version?')) void request('/api/master-resumes/' + revision + '/pdf', { method: 'DELETE' })
          }}>Delete unused version</button>
        </div>
      </li>)}
    </ul>}
  </div>
}
