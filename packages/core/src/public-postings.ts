import { z } from 'zod'
import { plainText, postingUrl, rankedPublicPosting } from './posting.ts'

const title = z.string().trim().min(1).max(240)
const location = z.string().trim().max(400)
const description = z.string().max(96_000)
const url = z.string().max(2048)

const leverPosting = z.object({
  id: z.string().uuid(),
  text: title,
  categories: z.object({ location: location.optional(), allLocations: z.array(location).max(30).optional() }),
  country: z.string().nullish(),
  workplaceType: z.string().optional(),
  description: description.optional(),
  descriptionPlain: description.optional(),
  lists: z.array(z.object({ text: z.string().max(240), content: description })).max(30).optional(),
  additional: description.optional(),
  additionalPlain: description.optional(),
  applyUrl: url,
})

const postalAddress = z.object({ addressRegion: location.optional(), addressCountry: location.optional() })
const ashbyLocation = z.object({
  location,
  address: z.union([z.object({ postalAddress }), postalAddress]).nullish(),
})
const ashbyPosting = ashbyLocation.extend({
  title,
  isListed: z.boolean(),
  isRemote: z.boolean().optional(),
  workplaceType: z.string().optional(),
  secondaryLocations: z.array(ashbyLocation).max(30).optional(),
  descriptionHtml: description.optional(),
  descriptionPlain: description.optional(),
  jobUrl: url,
  applyUrl: url,
})

export const leverPayload = z.array(leverPosting).max(100)
export const ashbyPayload = z.object({ jobs: z.array(ashbyPosting).max(500) })

function locations(parts: string[]) {
  return [...new Set(parts.filter(Boolean))].join('; ')
}

function withCountry(text: string, country?: string | null, region?: string) {
  if (/\b(?:WA|Washington|USA|United States)\b/i.test(text)) return text
  const canada = /^(?:CA|CAN|Canada)$/i.test(country ?? '')
  return [text, region, canada && !/\bCanada\b/i.test(text) ? 'Canada' : ''].filter(Boolean).join(', ')
}

export function normalizeLever(raw: z.infer<typeof leverPosting>) {
  const apply = postingUrl(raw.applyUrl)
  if (!apply) return null
  const entries = raw.categories.allLocations ?? []
  const primary = raw.categories.location ?? ''
  const location = locations([withCountry(primary, raw.country), ...entries.filter((entry) => entry !== primary)])
  const jd = [raw.description ?? raw.descriptionPlain, ...(raw.lists ?? []).flatMap(({ text, content }) => [text, content]),
    raw.additional ?? raw.additionalPlain].map((part) => plainText(part ?? '')).filter(Boolean).join('\n')
  if (jd.length > 96_000) return null
  return rankedPublicPosting({ externalId: raw.id.toLowerCase(), title: raw.text, location, jd, url: apply }, raw.workplaceType ?? '')
}

export function ashbyPostingId(jobUrl: string, board: string) {
  const details = URL.parse(jobUrl)
  if (!details || details.origin !== 'https://jobs.ashbyhq.com' || details.username || details.password) return null
  const [tenant, id, extra] = details.pathname.replace(/\/$/, '').slice(1).split('/')
  if (tenant?.toLowerCase() !== board.toLowerCase() || !id || extra !== undefined || !z.string().uuid().safeParse(id).success) return null
  return id.toLowerCase()
}

export function normalizeAshby(raw: z.infer<typeof ashbyPosting>, externalId: string) {
  if (!raw.isListed) return null
  const apply = postingUrl(raw.applyUrl)
  if (!apply) return null
  const location = locations([raw, ...(raw.secondaryLocations ?? [])].map(({ location, address }) => {
    const postal = address && 'postalAddress' in address ? address.postalAddress : address
    return withCountry(location, postal?.addressCountry, postal?.addressRegion)
  }))
  const jd = plainText(raw.descriptionHtml ?? raw.descriptionPlain ?? '')
  return rankedPublicPosting({ externalId, title: raw.title, location, jd, url: apply },
    raw.workplaceType ?? (raw.isRemote ? 'remote' : ''))
}
