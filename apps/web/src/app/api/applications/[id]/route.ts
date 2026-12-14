import { applicationEdit, applicationJobId } from '@jobflow/core/applications'
import { updateApplication } from '@jobflow/db/applications'
import { json, readJson, route } from '../../../../server/http'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(async (input, owner) => {
    const { id } = await params
    if (!applicationJobId.safeParse(id).success) return json({ error: 'Application was not found.' }, 404)
    const data = applicationEdit.safeParse(await readJson(input))
    if (!data.success) return json({ error: 'Check the status, submission details and follow-up date.' }, 400)
    const status = await updateApplication(owner, id, data.data)
    if (status === 404) return json({ error: 'Application was not found.' }, status)
    if (status === 409) return json({ error: 'This record changed in another tab. Reload before saving.' }, status)
    if (status === 422) return json({ error: 'First confirm an actual submission with its date and time. A saved submission cannot be overwritten.' }, status)
    return json({ saved: true })
  }, true)(request)
}
