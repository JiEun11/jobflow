'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export function AnalyzeButton({ jobId, jobRevision, profileRevision }: {
  jobId: string; jobRevision: number; profileRevision: number
}) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function analyze() {
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/jobs/' + jobId + '/match', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobRevision, profileRevision }),
      })
      if (!response.ok) {
        setError(response.status === 409 ? 'The JD or profile changed. Reload and try again.' : 'Could not save the analysis.')
        return
      }
      router.refresh()
    } catch {
      setError('Could not save the analysis.')
    } finally {
      setPending(false)
    }
  }
  return <div>
    <button type="button" className="button" disabled={pending} onClick={() => void analyze()}>
      {pending ? 'Analyzing…' : 'Analyze current revisions'}
    </button>
    {error && <p className="message" role="alert">{error}</p>}
  </div>
}
