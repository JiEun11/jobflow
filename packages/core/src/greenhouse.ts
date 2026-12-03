import { z } from 'zod'
import { matchPosting, plainText, postingUrl, type NormalizedJob } from './posting.ts'

export { matchPosting } from './posting.ts'

const posting = z.object({
  id: z.number().int().positive(),
  title: z.string().trim().min(1).max(240),
  location: z.object({ name: z.string().trim().max(400) }),
  content: z.string().max(96_000).optional(),
  absolute_url: z.string().max(2048),
})
export const greenhousePayload = z.object({
  jobs: z.array(posting).max(500),
  meta: z.object({ total: z.number().int().nonnegative() }),
})

export function normalizeGreenhouse(raw: z.infer<typeof posting>): NormalizedJob | null {
  const url = postingUrl(raw.absolute_url)
  if (!url) return null
  const { title, location: { name: location } } = raw
  const jd = plainText(raw.content ?? '')
  const priority = matchPosting(title, location, jd)
  if (!jd || priority === null) return null
  return { externalId: String(raw.id), title, location, url, jd, priority }
}
