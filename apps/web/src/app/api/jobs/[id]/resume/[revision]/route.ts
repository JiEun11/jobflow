import { resumeTemplate } from '@jobflow/core/resume-draft'
import { findResumeRevision } from '@jobflow/db/resume-drafts'
import { json, route } from '../../../../../../server/http'
import { renderResume } from '../../../../../../server/resume-pdf'

export function GET(request: Request, { params }: { params: Promise<{ id: string; revision: string }> }) {
  return route(async (_input, owner) => {
    const { id, revision } = await params
    const unavailable = () => json({ error: 'Approved resume unavailable.' }, 404)
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id) ||
        !/^[1-9]\d{0,9}$/.test(revision) || Number(revision) > 2147483647) return unavailable()
    const record = await findResumeRevision(owner, id, Number(revision))
    if (!record?.approved || record.template !== resumeTemplate) return unavailable()
    const pdf = await renderResume(record.facts)
    if (!pdf.bytes) return json({ error: pdf.error }, 422)
    return new Response(new Uint8Array(pdf.bytes), { headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="resume.pdf"',
      'Content-Length': String(pdf.bytes.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    } })
  })(request)
}
