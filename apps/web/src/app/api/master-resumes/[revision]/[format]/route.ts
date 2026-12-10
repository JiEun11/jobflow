import { findAsset, findMaster, removeMaster } from '@jobflow/db/master-resumes'
import { json, route } from '../../../../../server/http'
import { fileDownload } from '../../../../../server/private-resume-file'

type Context = { params: Promise<{ revision: string; format: string }> }
const revisionNumber = (value: string) => /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647 ? Number(value) : 0

export function GET(request: Request, { params }: Context) {
  return route(async (_input, owner) => {
    const { revision, format } = await params
    const number = revisionNumber(revision)
    if (!number || (format !== 'pdf' && format !== 'docx')) return json({}, 404)
    const master = await findMaster(owner, number)
    const assetId = format === 'pdf' ? master?.pdfId : master?.docxId
    const asset = assetId && await findAsset(owner, assetId)
    if (!asset || asset.format !== format) return json({}, 404)
    return fileDownload(asset, 'master-resume-v' + number + '.' + format)
  })(request)
}

export function DELETE(request: Request, { params }: Context) {
  return route(async (_input, owner) => {
    const { revision, format } = await params
    const number = revisionNumber(revision)
    if (!number || format !== 'pdf') return json({}, 404)
    const status = await removeMaster(owner, number)
    return status === 204 ? new Response(null, { status }) :
      json({ error: status === 409 ? 'A company resume references this Master version.' : 'Master version unavailable.' }, status)
  }, true)(request)
}
