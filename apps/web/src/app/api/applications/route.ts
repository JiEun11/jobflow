import { applicationCreate } from '@jobflow/core/applications'
import { createApplication } from '@jobflow/db/applications'
import { json, readJson, route } from '../../../server/http'

export const POST = route(async (request, owner) => {
  const input = applicationCreate.safeParse(await readJson(request))
  if (!input.success) return json({ error: 'Check the company, position and posting links.' }, 400)
  const result = await createApplication(owner, input.data)
  if (result.status === 409) return json({
    id: result.id, error: (result.submittedDate || result.submittedAt) ? 'You already submitted an application for this posting.' : 'This posting is already tracked.',
  }, 409)
  if (result.status === 404) return json({ error: 'Posting was not found.' }, 404)
  return json({ id: result.id }, 201)
}, true)
