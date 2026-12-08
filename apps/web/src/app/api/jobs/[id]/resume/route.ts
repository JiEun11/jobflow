import { resumeAction } from '@jobflow/core/resume-draft'
import { saveResumeRevision } from '@jobflow/db/resume-drafts'
import { json, readJson, route } from '../../../../../server/http'
import { renderResume } from '../../../../../server/resume-pdf'

export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(async (input, owner) => {
    const { id } = await params
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) {
      return json({ error: 'Job unavailable.' }, 404)
    }
    const parsed = resumeAction.safeParse(await readJson(input))
    if (!parsed.success) return json({ error: 'Invalid resume revision or selection.' }, 400)
    const result = await saveResumeRevision(owner, id, parsed.data,
      async (facts) => (await renderResume(facts)).error ?? null)
    return result.status === 201 ? json({ revision: result.revision }, 201) : json({ error: result.error }, result.status)
  }, true)(request)
}
