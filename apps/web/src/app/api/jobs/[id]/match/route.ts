import { createMatch } from '@jobflow/db/job-matches'
import { json, readJson, route } from '../../../../../server/http'

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(async (input, owner) => {
    const { id } = await params
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) {
      return json({ error: 'Job unavailable.' }, 404)
    }
    const body = await readJson(input)
    if (!body || typeof body !== 'object' || !('jobRevision' in body) || !('profileRevision' in body) ||
        !revision(body.jobRevision) || !revision(body.profileRevision)) {
      return json({ error: 'Invalid analysis revisions.' }, 400)
    }
    const status = await createMatch(owner, id, { jobRevision: body.jobRevision, profileRevision: body.profileRevision })
    if (status === 404) return json({ error: 'Job unavailable.' }, 404)
    if (status === 409) return json({ error: 'The JD or active profile changed. Reload before analyzing.' }, 409)
    return json({ status: 'saved' })
  }, true)(request)
}
