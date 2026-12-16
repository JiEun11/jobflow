import type { Profile } from './profile.ts'

export const matchRuleVersion = 3
type Status = 'match' | 'mismatch' | 'unknown'
type Requirement = 'required' | 'preferred' | 'mentioned'
type Evidence = { source: 'jd' | 'profile'; field: string; excerpt: string; entryId?: string }
type Finding = { label: string; status: Status; explanation: string; evidence: Evidence[]; requirement?: Requirement }
export type JobMatch = {
  priority: 'priority' | 'review' | 'low'
  findings: Finding[]
}
type Posting = { title: string; location: string; jd: string }

const technologies = [
  ['React', /\breact(?:\.js|js)?\b(?!\s+native\b)/i],
  ['TypeScript', /\btypescript\b/i],
  ['Node.js', /\bnode(?:\.js|js)\b/i],
  ['Express.js', /\bexpress(?:\.js|js)\b/i],
  ['JavaScript', /\bjavascript\b/i],
  ['Python', /\bpython\b/i],
  ['Django', /\bdjango\b/i],
  ['Java', /\bjava\b/i],
  ['Next.js', /\bnext(?:\.js|js)\b/i],
  ['PostgreSQL', /\b(?:postgresql|postgres)\b/i],
  ['AWS', /\baws\b/i],
  ['C#', /\bc#(?!\w)/i],
  ['.NET', /(?<!\w)\.net\b/i],
] as const

const profileFact = (field: string, excerpt: string, entryId?: string): Evidence =>
  ({ source: 'profile', field, excerpt, ...(entryId ? { entryId } : {}) })
const jdFact = (field: string, excerpt: string): Evidence => ({ source: 'jd', field, excerpt })
const unknown = (label: string, explanation: string, evidence: Evidence[] = []): Finding =>
  ({ label, explanation, evidence, status: 'unknown' })
const lineParts = (text: string) => text.split(/\n+|(?<=[.!?])\s+/).map((part) => part.trim())
const find = (lines: string[], pattern: RegExp) => lines.find((line) => pattern.test(line))
const excerpt = (line: string, pattern: RegExp) => {
  const offset = line.search(pattern)
  return line.slice(Math.max(0, offset - 55), Math.max(0, offset - 55) + 230)
}

export function experienceMinimums(jd: string) {
  const requirement = /\b(\d{1,2})(?:\s*(?:[-–—]|to)\s*\d{1,2}|\s*\+)?\s+years?\s+(?:of\s+|in\s+)?(?:(?:building|developing)\s+\w+|(?:[\w#+.-]+[ \t]+){0,8}?(?:experience|development|engineering))\b/gi
  return technologyClauses(jd).flatMap(({ text, strength }) => {
    if (strength === 'preferred') return []
    return [...text.matchAll(requirement)].map((match) => ({
      years: Number(match[1]),
      text: text.slice(Math.max(0, match.index - 24), match.index + match[0].length + 115),
      skillSpecific: technologies.some(([, term]) => term.test(match[0])),
    }))
  }).filter(({ years }) => years > 0 && years <= 50)
}

function month(value: string) {
  const result = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value)
  return result ? Number(result[1]) * 12 + Number(result[2]) - 1 : null
}

export function experienceMonths(experiences: Profile['experiences'], asOf: string) {
  const cutoff = month(asOf.slice(0, 7))
  if (cutoff === null) throw new Error('Invalid matching date.')
  const months = new Set<number>()
  const used: Profile['experiences'] = []
  for (const entry of experiences) {
    const span = /^(\d{4}-\d{2})\s*(?:[-–—]|to)\s*(\d{4}-\d{2}|present|current)$/i.exec(entry.period.trim())
    if (!span) continue
    const start = month(span[1])
    const end = /present|current/i.test(span[2]) ? cutoff : month(span[2])
    if (start === null || end === null || start < 1900 * 12 || start >= end || end > cutoff) continue
    used.push(entry)
    for (let covered = start; covered < end; covered++) months.add(covered)
  }
  return { months: months.size, used, complete: used.length > 0 && used.length === experiences.length }
}

function technologyClauses(jd: string) {
  let section: Requirement = 'mentioned'
  const required = /\b(?:required|we require|must[- ]have|mandatory|minimum (?:qualifications|requirements))\b/i
  const preferred = /\b(?:preferred|nice[- ]to[- ]have|bonus|desirable|a plus|optional|an asset)\b/i
  return jd.split(/\n+/).flatMap((raw) => {
    const line = raw.trim()
    if (/^(?:required(?: (?:skills|qualifications|experience))?|requirements|minimum (?:qualifications|requirements)|must[- ]haves?|what (?:we need|you(?:['’]ll)? need)|you thrive here by possessing the following|the right person for this role will have)\s*:?$/i.test(line)) {
      section = 'required'
      return []
    }
    if (/^(?:preferred(?: (?:skills|qualifications|experience))?|nice[- ]to[- ]haves?|bonus(?: points| skills)?|optional(?: skills)?)\s*:?$/i.test(line)) {
      section = 'preferred'
      return []
    }
    if (/^[\w][\w '\u2019/-]{0,75}:$/.test(line) ||
        /^(?:about (?:us|the (?:team|role))|(?:key )?responsibilities|what you(?:'|’)ll do|benefits|our (?:stack|technology))$/i.test(line)) {
      section = 'mentioned'
      return []
    }
    return lineParts(line).map((text) => {
      const hasRequired = required.test(text)
      const hasPreferred = preferred.test(text)
      const strength: Requirement = /\b(?:or|alternatively|(?:not|never) (?:strictly )?(?:required|mandatory))\b/i.test(text) ||
          (hasRequired && hasPreferred)
        ? 'mentioned'
        : hasPreferred ? 'preferred' : hasRequired ? 'required' : section
      return { text, strength }
    })
  })
}

function skillFindings(posting: Posting, profile: Profile): Finding[] {
  const clauses = technologyClauses(posting.jd)
  const findings = technologies.flatMap(([name, pattern]): Finding[] => {
    const titleMention = pattern.test(posting.title)
    const matches = clauses.filter(({ text }) => pattern.test(text))
    const strongest = matches.find(({ strength }) => strength === 'required')
      ?? matches.find(({ strength }) => strength === 'preferred') ?? matches[0]
    if (!strongest && !titleMention) return []
    const requirement = strongest?.strength ?? 'mentioned'
    const evidence = [
      ...(strongest ? [jdFact('JD', excerpt(strongest.text, pattern))] : []),
      ...(titleMention ? [jdFact('Title', excerpt(posting.title, pattern))] : []),
    ]
    const skill = profile.skills.find(({ name: label }) => {
      const match = pattern.exec(label.trim())
      return match?.[0].length === label.trim().length
    })
    if (!skill) return [{ ...unknown(name, 'The saved profile does not list this technology.', evidence), requirement }]
    const linked = profile.experiences.find((entry) => entry.skillIds.includes(skill.id))
    return [{ label: name, requirement, status: 'match', explanation: 'This technology is recorded in the saved profile.',
      evidence: [...evidence, profileFact('Skill', skill.name, skill.id),
        ...(linked ? [profileFact('Linked experience', linked.title + ' · ' + linked.period, linked.id)] : [])] }]
  })
  return findings.length ? findings : [unknown('Technology', 'No technology in the supported catalog was identified.')]
}

function yearsFinding(jd: string, profile: Profile, asOf: string): Finding {
  const label = 'Experience'
  const requirements = experienceMinimums(jd)
  if (!requirements.length) return unknown(label, 'No clear experience minimum was found.')
  const highest = requirements.reduce((a, b) => a.years >= b.years ? a : b)
  const total = experienceMonths(profile.experiences, asOf)
  const evidence = [jdFact('JD', highest.text), ...total.used.map((entry) => profileFact('Experience period', entry.title + ' · ' + entry.period, entry.id))]
  if (requirements.some(({ skillSpecific, text }) => skillSpecific ||
      /\byears?\b.*\bexperience\s+(?:with|in|using)\b/i.test(text))) {
    return unknown(label, 'Technology-specific tenure needs manual confirmation.', evidence)
  }
  if (total.months >= highest.years * 12) return { label, status: 'match',
    explanation: total.months + ' non-overlapping months meet the numeric minimum. Relevance still needs review.', evidence }
  if (!total.complete) return unknown(label, 'Dated profile entries do not establish the minimum.', evidence)
  return { label, status: 'mismatch',
    explanation: total.months + ' documented months are below the ' + highest.years + '-year minimum.', evidence }
}

function locationFinding(location: string, lines: string[], profile: Profile): Finding {
  const label = 'Location'
  const country = profile.preferences.country.trim()
  const parts = location.split(/[;|]/).map((part) => part.trim())
  const remoteCanadaPattern = /\b(?:remote\s*[-–:]?\s*(?:within|in)\s+Canada|(?:must|only)\s+(?:reside|be based|be located)\s+in\s+Canada)\b/i
  const remoteEvidence = /\bremote\b/i.test(location) ? find(lines, remoteCanadaPattern) : undefined
  const canada = Boolean(remoteEvidence) || parts.some((part) => !/\b(?:WA|Washington|USA|United States)\b/i.test(part) &&
    /\b(?:Canada|British Columbia|Ontario|Québec|Quebec|Alberta)\b|\bVancouver,?\s+BC\b/i.test(part))
  const outside = parts.length > 0 && parts.every((part) => /\b(?:WA|Washington|USA|United States)\b/i.test(part))
  const priority = profile.preferences.priorityLocation.trim()
  const vancouverBC = parts.some((part) => /\bvancouver\b/i.test(part) &&
    /\b(?:BC|British Columbia|Canada)\b/i.test(part) && !/\b(?:WA|Washington|United States|USA)\b/i.test(part))
  const preferredCity = /\bvancouver\b/i.test(priority) && vancouverBC
  const evidence = [...(location ? [jdFact('Location', location)] : []),
    ...(remoteEvidence ? [jdFact('JD', excerpt(remoteEvidence, remoteCanadaPattern))] : []),
    ...(country ? [profileFact('Target country', country)] : []),
    ...(preferredCity ? [profileFact('Priority location', priority)] : [])]
  if (!/^canada$/i.test(country) || (!canada && !outside) || (outside && Boolean(remoteEvidence))) {
    return unknown(label, 'The posting location cannot be compared confidently with the saved target country.', evidence)
  }
  return { label, status: canada ? 'match' : 'mismatch',
    explanation: preferredCity ? 'The posting lists the preferred Vancouver, BC area.'
      : canada ? 'The posting lists the target country.' : 'The posting lists only locations outside the target country.', evidence }
}

function logistics(posting: Posting, lines: string[], profile: Profile): Finding[] {
  const modePattern = /\b(?:remote|hybrid|on[- ]?site)\b/i
  const mode = modePattern.exec(posting.location)?.[0] ??
    lines.map((line) => /\b(?:fully remote|remote within Canada|remote (?:role|position)|hybrid (?:role|position|work)|on[- ]?site (?:role|position|work))\b/i.exec(line)?.[0]).find(Boolean)
  const preferred = profile.preferences.workMode
  const workplace = !mode || !preferred
    ? unknown('Work arrangement', mode ? 'No specific work arrangement is recorded in the profile.' : 'No explicit work arrangement was identified.',
      mode ? [jdFact('Work arrangement', mode)] : [])
    : { label: 'Work arrangement', status: (preferred === 'any' || mode.toLowerCase().includes(preferred) ||
        (preferred === 'onsite' && /on[- ]?site/i.test(mode))) ? 'match' as const : 'mismatch' as const,
      explanation: 'Compared the posting arrangement with the saved preference.',
      evidence: [jdFact('Work arrangement', mode), profileFact('Work arrangement preference', preferred)] }
  const authPattern = /\b(?:must (?:be (?:legally )?(?:eligible|authorized) to work|have (?:valid )?work authorization) in Canada|(?:Canadian work authorization|authorization to work in Canada) (?:is )?required)\b/i
  const auth = find(lines, authPattern)
  const declared = profile.preferences.canadaWorkAuthorization
  const authorization = auth && declared ? {
    label: 'Work authorization', status: declared === 'authorized' ? 'match' as const : 'mismatch' as const,
    explanation: 'Compared the stated requirement with the owner’s recorded answer.',
    evidence: [jdFact('JD', excerpt(auth, authPattern)), profileFact('Canada work authorization (self-reported)', declared)],
  } : unknown('Work authorization', auth ? 'The JD states a requirement and no profile answer is recorded.' :
    'No explicit Canadian work authorization requirement was found.', auth ? [jdFact('JD', excerpt(auth, authPattern))] : [])
  const no = /\b(?:no (?:visa )?sponsorship|sponsorship (?:is )?not (?:available|offered|provided)|(?:cannot|will not|unable to) (?:offer |provide )?(?:visa )?sponsor(?:ship)?)\b/i
  const yes = /\b(?:we (?:offer|provide) (?:visa |work visa )?sponsorship|visa sponsorship (?:is )?(?:available|offered|provided))\b/i
  const negative = find(lines, no)
  const positive = find(lines, yes)
  const policy = negative ?? positive
  const conditional = policy && /\b(?:may|might|if|depending|subject to|certain|case[- ]by[- ]case)\b/i.test(policy)
  const needs = profile.preferences.sponsorship
  const policyEvidence = policy ? [jdFact('JD', excerpt(policy, negative ? no : yes))] : []
  const sponsorship = !policy || conditional || (negative && positive) || !needs
    ? unknown('Visa sponsorship', conditional ? 'The JD mentions conditional sponsorship. Confirm the conditions.' :
      negative && positive ? 'The JD includes conflicting sponsorship statements.' :
      policy ? 'The JD states a policy and no sponsorship need is recorded in the profile.' :
      'The JD does not state a sponsorship policy.', policyEvidence)
    : { label: 'Visa sponsorship', status: negative && needs === 'needed' ? 'mismatch' as const : 'match' as const,
      explanation: 'Compared the stated policy with the owner’s recorded sponsorship need.',
      evidence: [...policyEvidence, profileFact('Sponsorship need (self-reported)', needs)] }
  return [workplace, authorization, sponsorship]
}

export function analyzeJob(posting: Posting, profile: Profile, asOf: string): JobMatch {
  const lines = lineParts(posting.jd)
  const skills = skillFindings(posting, profile)
  const years = yearsFinding(posting.jd, profile, asOf)
  const location = locationFinding(posting.location, lines, profile)
  const other = logistics(posting, lines, profile)
  const findings = [...skills, years, location, ...other]
  const requiredSkills = skills.filter(({ requirement }) => requirement === 'required')
  const roleSkillMatch = requiredSkills.length > 0 || skills.some(({ status, evidence }) =>
    status === 'match' && evidence.some(({ field }) => field === 'Title'))
  const priority = findings.some(({ status }) => status === 'mismatch') ? 'low'
    : roleSkillMatch && requiredSkills.every(({ status }) => status === 'match') && years.status === 'match' && location.status === 'match' &&
      other[1].status === 'match' &&
      !other.some(({ status, evidence }) => status === 'unknown' && evidence.length > 0) &&
      !(profile.preferences.sponsorship === 'needed' && other[2].status === 'unknown')
      ? 'priority' : 'review'
  return { priority, findings }
}
