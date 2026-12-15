'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { applicationStages, type ApplicationStage } from '@jobflow/core/applications'

type RecordFields = { id: string; revision: number; stage: ApplicationStage; submitted: boolean;
  nextAction: string; followUpOn: string; notes: string }

export function ApplicationEditor({ record }: { record: RecordFields }) {
  const router = useRouter()
  const [stage, setStage] = useState(record.stage)
  const [cover, setCover] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const needsSubmission = stage === 'applied' && !record.submitted

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const text = (name: string) => String(fields.get(name) ?? '')
    const date = text('submittedDate')
    const time = text('submittedTime')
    const at = needsSubmission && time ? new Date(date + 'T' + time) : null
    setError('')
    setMessage('')
    if (at && (!Number.isFinite(at.valueOf()) || at.valueOf() > Date.now())) {
      setError('Enter the actual submission time or leave it blank if unknown.')
      return
    }
    setPending(true)
    try {
      const response = await fetch('/api/applications/' + record.id, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          expectedRevision: record.revision, stage, nextAction: text('nextAction'), followUpOn: text('followUpOn'),
          notes: text('notes'), submission: needsSubmission ? { date, at: at?.toISOString() ?? null, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, resumeFilename: text('resumeFilename'),
            resumeVersion: text('resumeVersion'), coverLetterUsed: cover, coverLetterVersion: text('coverLetterVersion'),
            answers: text('answers') } : undefined,
        }) })
      const data = await response.json() as { error?: string }
      if (response.ok) { setMessage('Saved.'); router.refresh() }
      else setError(data.error ?? 'Could not update this application.')
    } catch { setError('Could not update this application.') }
    finally { setPending(false) }
  }

  return <form onSubmit={save} className="panel grid gap-4">
    <fieldset disabled={pending} className="grid gap-4">
      <label>Status<select value={stage} onChange={(e) => setStage(e.target.value as ApplicationStage)}>
        {Object.entries(applicationStages).filter(([value]) => record.submitted || !['screening', 'interview', 'offer', 'rejected'].includes(value))
          .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {needsSubmission && <fieldset className="grid gap-3 rounded border border-line p-4">
        <legend>Confirm actual submission</legend>
        <label className="flex items-center gap-2"><input type="checkbox" required />I submitted this application on the employer’s site.</label>
        <label>Actual submission date (your browser time zone)<input name="submittedDate" type="date" required /></label>
        <label>Actual submission time (optional)<input name="submittedTime" type="time" /></label>
        <label>Resume filename<input name="resumeFilename" required maxLength={250} /></label>
        <label>Resume version<input name="resumeVersion" required maxLength={250} /></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={cover} onChange={(e) => setCover(e.target.checked)} />Used a cover letter</label>
        {cover && <label>Cover letter version<input name="coverLetterVersion" required maxLength={250} /></label>}
        <label>Submitted answers (snapshot or version reference)<textarea name="answers" maxLength={24000} rows={5} /></label>
      </fieldset>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Next action<input name="nextAction" defaultValue={record.nextAction} maxLength={1000} /></label>
        <label>Follow-up date<input name="followUpOn" type="date" defaultValue={record.followUpOn} /></label>
      </div>
      <label>Notes<textarea name="notes" defaultValue={record.notes} maxLength={8000} rows={4} /></label>
      <button className="button w-fit" type="submit">Save application</button>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </form>
}
