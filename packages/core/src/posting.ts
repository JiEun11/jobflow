import { experienceMinimums } from './job-match.ts'

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’',
}
function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (!name.startsWith('#')) return Object.hasOwn(entities, name) ? entities[name] : entity
    const hex = name[1]?.toLowerCase() === 'x'
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : ''
  })
}

export function plainText(html: string) {
  return decodeEntities(decodeEntities(html)
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(?:p|div|br|li|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ''))
    .replace(/\u0000/g, '')
    .split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}

// An omitted JD is for discovery only. Pass the actual JD for final matching.
export function matchPosting(title: string, location: string, jd?: string) {
  const fullStack = /\bfull[\s–-]*stack\b/i.test(title)
  const frontEnd = /\bfront[\s–-]*end\b/i.test(title)
  const webReact = /\breact(?:\.js|js)?\b(?![- ]native)/i
  const genericWeb = /\b(?:software (?:engineer|developer)|product engineer)\b/i.test(title) &&
    !/\b(?:backend|back[- ]end|mobile|native|android|ios|security|infrastructure|data|devops|sre|embedded|manager|intern)\b/i.test(title) &&
    (jd === undefined || (webReact.test(jd) && /\b(?:typescript|node(?:\.js|js)|express\.js)\b/i.test(jd)))
  if (!fullStack && !(frontEnd && (jd === undefined || webReact.test(title + ' ' + jd))) && !genericWeb) return null

  const explicitCanada = /\b(?:Canada|Canadian|British Columbia|Ontario|Québec|Quebec|Alberta|Manitoba|Saskatchewan|Nova Scotia|New Brunswick|Newfoundland|Labrador|Prince Edward Island|Northwest Territories|Nunavut|Yukon)\b|(?:^|[,(/]\s*)(?:BC|ON|QC|AB|MB|SK|NS|NB|NL|PE|NT|NU|YT)\s*(?:[,);/]|$)/i.test(location)
  const remoteCanada = /\bremote\b/i.test(location) &&
    /\bremote\s*[-–:(]?\s*(?:within\s+|in\s+)?Canada\b|\bmust\s+(?:reside|be based|be located)\s+in\s+Canada\b/i.test(jd ?? '')
  if (!explicitCanada && !remoteCanada) return null
  const canadianVancouver = location.split(/[;|]/).some((part) =>
    /\bvancouver\b/i.test(part) && /\b(?:BC|British Columbia|Canada)\b/i.test(part) &&
    !/\b(?:WA|Washington|USA)\b|\b(?:North|West|Metro|Greater) Vancouver\b/i.test(part))
  if (canadianVancouver) return 0
  if (/\b(?:Metro Vancouver|Greater Vancouver|North Vancouver|West Vancouver|Burnaby|Richmond|Surrey|Coquitlam)\b/i.test(location) &&
      /\b(?:BC|British Columbia)\b/i.test(location)) return 1
  return 2
}

export type NormalizedJob = {
  externalId: string
  title: string
  location: string
  url: string
  jd: string
  priority: number
}

export function postingUrl(rawUrl: string) {
  const url = URL.parse(rawUrl)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !url.hostname.includes('.') || url.hostname.endsWith('.local') ||
      /^(?:[\d.]+|\[.*\])$/.test(url.hostname)) return null
  url.hash = ''
  return url.href
}

export function postingSignals(title: string, jd: string) {
  const minYears = experienceMinimums(jd).map(({ years }) => years)
  const years = minYears.length ? Math.max(...minYears) : null
  const skills = [
    [/\breact(?:\.js|js)?\b/i, 'React'],
    [/\btypescript\b/i, 'TypeScript'],
    [/\bnode(?:\.js|js)\b/i, 'Node.js'],
    [/\bexpress\.js\b|\bexpress(?=\s*(?:[,/]|framework))/i, 'Express.js'],
  ] as const
  const text = title + ' ' + jd
  const sponsorship = /\b(?:no (?:visa )?sponsorship|(?:cannot|can't|unable to|do not|will not) (?:provide |offer )?(?:visa )?sponsor(?:ship)?|sponsorship (?:is )?not (?:available|offered|provided))\b/i.test(jd)
    ? 'not_supported'
    : /\b(?:we (?:offer|provide) (?:visa |work visa )?sponsorship|visa sponsorship (?:is )?(?:available|provided|offered))\b/i.test(jd)
      ? 'supported' : 'unknown'
  return {
    seniority: /\b(?:Senior|Sr)\b/i.test(title) ? 'Senior'
      : /\b(?:Intermediate|Mid[- ]?level)\b/i.test(title) ? 'Intermediate'
      : /\b(?:Junior|Jr|Associate)\b/i.test(title) ? 'Junior' : 'unknown',
    years,
    skills: skills.filter(([pattern]) => pattern.test(text)).map(([, label]) => label),
    workAuthorization: /\b(?:must (?:be (?:legally )?(?:eligible|authorized) to work|have (?:valid )?work authorization) in Canada|(?:Canadian work authorization|authorization to work in Canada) (?:is )?required)\b/i.test(jd)
      ? 'required' : 'unknown',
    sponsorship,
  }
}

export function rankedPublicPosting(input: Omit<NormalizedJob, 'priority'>, workplace: string) {
  const { title, location, jd } = input
  const geography = location.split(';').reduce<number | null>((best, part) => {
    const excludesCanada = /\b(?:Washington|United States|USA|US-only)\b|\bVancouver,?\s+WA\b|\bremote\s*[-–,(]?\s*US\b/i.test(part)
    if (excludesCanada) return best
    const remote = /\bremote\b/i.test(workplace + ' ' + part)
    const eligible = matchPosting(title, part, jd) ?? (remote ? matchPosting(title, 'Remote', jd) : null)
    if (eligible === null) return best
    const region = eligible < 2 ? eligible : remote ? 2 : 3
    return best === null ? region : Math.min(region, best)
  }, null)
  if (geography === null || !jd) return null
  return { ...input, priority: postingPriority(geography, title, jd) }
}

export function postingPriority(geography: number, title: string, jd: string) {
  const { years, skills } = postingSignals(title, jd)
  // Favor the target 3–6 year band, with 3–4 years first.
  const experienceRank = years === 3 || years === 4 ? 0 : years === 5 || years === 6 ? 1 : years === null || years < 3 ? 2 : 3
  return geography * 100 + experienceRank * 10 + 4 - skills.length
}
