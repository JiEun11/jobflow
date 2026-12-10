import { registerMaster } from '@jobflow/db/master-resumes'
import { json, readBody, route } from '../../../server/http'
import { validateResumeBytes } from '../../../server/private-resume-file'

export function POST(request: Request) {
  return route(async (input, owner) => {
    const contentType = input.headers.get('content-type') ?? ''
    if (!/^multipart\/form-data;/i.test(contentType)) return json({ error: 'Choose a PDF and optionally a DOCX.' }, 415)
    const bytes = await readBody(input, 4 * 1024 * 1024 + 16 * 1024)
    let form: FormData
    try {
      form = await new Response(new Uint8Array(bytes), { headers: { 'Content-Type': contentType } }).formData()
    } catch {
      return json({ error: 'Invalid upload.' }, 400)
    }
    const pdf = form.get('pdf')
    const docx = form.get('docx')
    if (!(pdf instanceof File) || (docx !== null && !(docx instanceof File)) ||
        form.getAll('pdf').length !== 1 || form.getAll('docx').length > 1) {
      return json({ error: 'Choose a PDF and optionally a DOCX.' }, 400)
    }
    const [primary, companion] = await Promise.all([
      validateResumeBytes(owner, 'pdf', Buffer.from(await pdf.arrayBuffer())),
      docx ? validateResumeBytes(owner, 'docx', Buffer.from(await docx.arrayBuffer())) : undefined,
    ])
    const revision = await registerMaster(owner, primary.asset, companion?.asset)
    return revision ? json({ revision }, 201) : json({ error: 'Private resume storage is full (25 MiB).' }, 413)
  }, true)(request)
}
