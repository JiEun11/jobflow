import { masterAction } from '@jobflow/core/master-tailoring'
import { saveMasterRevision } from '@jobflow/db/resume-drafts'
import { json, readJson, route } from '../../../../../server/http'
import { inspectResumePdf, openResume } from '../../../../../server/private-resume-file'

export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(async (input, owner) => {
    const { id } = await params
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) return json({}, 404)
    const parsed = masterAction.safeParse(await readJson(input))
    if (!parsed.success) return json({ error: 'Invalid resume action.' }, 400)
    const result = await saveMasterRevision(owner, id, parsed.data,
      async (asset) => (await inspectResumePdf(openResume(asset))).text)
    return result.status === 201 ? json({ revision: result.revision }, 201) : json({ error: result.error }, result.status)
  }, true)(request)
}
