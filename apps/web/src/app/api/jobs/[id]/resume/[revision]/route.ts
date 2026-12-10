import { comparableResumeText, tailoredText } from '@jobflow/core/master-tailoring'
import { resumeTemplate } from '@jobflow/core/resume-draft'
import { findAsset, findMaster } from '@jobflow/db/master-resumes'
import { findResumeRevision, saveMasterRevision } from '@jobflow/db/resume-drafts'
import { json, RequestError, route } from '../../../../../../server/http'
import { renderResume } from '../../../../../../server/resume-pdf'
import { fileDownload, inspectResumePdf, openResume, uploadedResume } from '../../../../../../server/private-resume-file'

type Context = { params: Promise<{ id: string; revision: string }> }
const valid = ({ id, revision }: Awaited<Context['params']>) =>
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id) &&
  /^[1-9]\d{0,9}$/.test(revision) && Number(revision) <= 2147483647

export function GET(request: Request, { params }: Context) {
  return route(async (_input, owner) => {
    const args = await params
    if (!valid(args)) return json({}, 404)
    const record = await findResumeRevision(owner, args.id, Number(args.revision))
    if (!record?.approved) return json({}, 404)
    if (record.masterRevision) {
      const master = await findMaster(owner, record.masterRevision)
      const id = record.finalPdfId ?? master?.pdfId
      const asset = id && await findAsset(owner, id)
      if (!asset || asset.format !== 'pdf') return json({}, 404)
      return fileDownload(asset, 'resume.pdf')
    }
    // Preserve access to any approved template versions created before Master integration.
    if (record.template !== resumeTemplate) return json({}, 404)
    const pdf = await renderResume(record.facts)
    if (!pdf.bytes) return json({ error: pdf.error }, 422)
    return new Response(new Uint8Array(pdf.bytes), { headers: {
      'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="resume.pdf"',
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
    } })
  })(request)
}

export function POST(request: Request, { params }: Context) {
  return route(async (input, owner) => {
    const args = await params
    if (!valid(args) || Number(args.revision) === 2147483647) return json({}, 404)
    const result = await saveMasterRevision(owner, args.id, {
      action: 'finalize', expected: Number(args.revision),
      validate: async (asset, changes) => {
        const original = await inspectResumePdf(openResume(asset))
        const final = await uploadedResume(input, owner, 'pdf')
        const expected = tailoredText(original.text, changes)
        if (!final.pdf || !expected || comparableResumeText(final.pdf.text) !== expected ||
            JSON.stringify(final.pdf.links) !== JSON.stringify(original.links)) {
          throw new RequestError(422, 'The final PDF must match the accepted text changes and preserve the original links.')
        }
        return final.asset
      },
    }, async (asset) => (await inspectResumePdf(openResume(asset))).text)
    return result.status === 201 ? json({ revision: result.revision }, 201) : json({ error: result.error }, result.status)
  }, true)(request)
}
