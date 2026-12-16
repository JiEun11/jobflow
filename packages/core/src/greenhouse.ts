import { z } from 'zod'
import { matchPosting, plainText, postingPriority, postingUrl, type NormalizedJob } from './posting.ts'

export { matchPosting } from './posting.ts'

// Older Greenhouse snapshots contain only the geographic band (0–2).
export const greenhousePriorityOffset = 1_000

export const greenhousePosting = z.object({
  id: z.number().int().positive(),
  title: z.string().trim().min(1).max(240),
  location: z.object({ name: z.string().trim().max(400) }),
  content: z.string().max(96_000).optional(),
  updated_at: z.string().max(100).optional(),
  absolute_url: z.string().max(2048),
})
export const greenhousePayload = z.object({
  jobs: z.array(greenhousePosting).max(500),
  meta: z.object({ total: z.number().int().nonnegative() }),
})

export function normalizeGreenhouse(raw: z.infer<typeof greenhousePosting>): NormalizedJob | null {
  const url = postingUrl(raw.absolute_url)
  if (!url) return null
  const { title, location: { name: location } } = raw
  const jd = plainText(raw.content ?? '')
  const geography = matchPosting(title, location, jd)
  if (!jd || geography === null) return null
  const region = geography < 2 || /\bremote\b/i.test(location) ? geography : 3
  return { externalId: String(raw.id), title, location, url, jd,
    priority: greenhousePriorityOffset + postingPriority(region, title, jd) }
}
