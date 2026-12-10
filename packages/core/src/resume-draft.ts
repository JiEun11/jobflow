import { z } from 'zod'
import type { JobMatch } from './job-match.ts'
import type { Profile } from './profile.ts'

export const resumeTemplate = 1
export const resumeSections = ['Contact', 'Summary', 'Skills', 'Experience', 'Projects', 'Education'] as const
export type ResumeFact = {
  id: string
  section: typeof resumeSections[number]
  text: string
  source: string
}

type RankedFact = ResumeFact & { score: number }
const nameId = 'personal.name'
const clean = (text: string) => text.trim().replace(/\s+/g, ' ')
const joined = (...fields: string[]) => fields.map(clean).filter(Boolean).join(' | ')
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z][a-z0-9.+#-]{2,}/g) ?? [])
const ignored = new Set(['with', 'and', 'the', 'for', 'from', 'that', 'this', 'will', 'you', 'your', 'are', 'our', 'has', 'have'])

export function resumeCatalog(profile: Profile, posting: { title: string; jd: string }, match: JobMatch) {
  const matched = new Map(match.findings.flatMap((finding) => finding.status === 'match'
    ? finding.evidence.filter((item) => item.source === 'profile' && item.field === 'Skill' && item.entryId)
      .map((item) => [item.entryId!, finding.requirement === 'required' ? 9 : 5] as const) : []))
  const jdWords = words(posting.title + '\n' + posting.jd)
  const skillScore = (ids: string[]) => ids.reduce((sum, id) => sum + (matched.get(id) ?? 0), 0)
  const textScore = (text: string) => [...words(text)].reduce((sum, word) =>
    sum + Number(!ignored.has(word) && jdWords.has(word)), 0)
  const facts: RankedFact[] = []
  function add(id: string, section: ResumeFact['section'], text: string, source: string, score = 0) {
    if (clean(text)) facts.push({ id, section, text: clean(text), source, score })
  }
  for (const field of ['name', 'email', 'phone', 'location', 'summary'] as const) {
    add('personal.' + field, field === 'summary' ? 'Summary' : 'Contact', profile.personal[field], 'Personal information · ' + field)
  }
  for (const skill of profile.skills) {
    add('skill.' + skill.id, 'Skills', skill.name, 'Skill · ' + skill.name, skillScore([skill.id]) + textScore(skill.name))
  }
  for (const entry of profile.experiences) {
    const base = 'experience.' + entry.id
    const label = joined(entry.title, entry.company, entry.period)
    const score = skillScore(entry.skillIds) + textScore(entry.title + ' ' + entry.description)
    add(base, 'Experience', label, 'Experience · ' + label, score)
    if (entry.description) add(base + '.description', 'Experience', joined(entry.company, entry.description), 'Description · ' + label, score)
    entry.evidence.forEach(({ outcome }, index) =>
      add(base + '.' + index, 'Experience', joined(entry.company, outcome), 'Outcome ' + (index + 1) + ' · ' + label, score + textScore(outcome)))
  }
  for (const entry of profile.projects) {
    const base = 'project.' + entry.id
    const score = skillScore(entry.skillIds) + textScore(entry.name + ' ' + entry.description)
    add(base, 'Projects', joined(entry.name, entry.description), 'Project · ' + entry.name, score)
    entry.evidence.forEach(({ outcome }, index) =>
      add(base + '.' + index, 'Projects', joined(entry.name, outcome), 'Outcome ' + (index + 1) + ' · ' + entry.name, score + textScore(outcome)))
  }
  for (const entry of profile.education) {
    const label = joined(entry.qualification, entry.institution, entry.period)
    add('education.' + entry.id, 'Education', label, 'Education · ' + label, textScore(entry.qualification))
  }
  return facts.sort((a, b) => resumeSections.indexOf(a.section) - resumeSections.indexOf(b.section) || b.score - a.score)
    .map(({ id, section, text, source }) => ({ id, section, text, source }))
}

export function recommendedFacts(catalog: ResumeFact[]) {
  const limits = { Contact: 4, Summary: 1, Skills: 6, Experience: 4, Projects: 2, Education: 1 }
  let remaining = 26
  return catalog.filter((fact) => {
    // Reserve vertical space for section headings and wrap long selections conservatively.
    const lines = Math.ceil(fact.text.length / (fact.id === nameId ? 25 : 48))
    if (fact.id !== nameId && (lines > 3 || lines > remaining || limits[fact.section] === 0)) return false
    remaining -= lines
    limits[fact.section]--
    return true
  })
}

export const resumeAction = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('generate'), expected: z.int().min(0).max(2147483646),
    jobRevision: z.int().positive().max(2147483647), profileRevision: z.int().positive().max(2147483647),
  }).strict(),
  ...(['save', 'approve'] as const).map((action) => z.object({
    action: z.literal(action), expected: z.int().positive().max(2147483646),
    ids: z.array(z.string().min(1).max(80)).min(1).max(32),
  }).strict()),
])
export type ResumeAction = z.infer<typeof resumeAction>

export function selectedFacts(catalog: ResumeFact[], ids: string[]) {
  const facts = new Map(catalog.map((item) => [item.id, item]))
  if (!ids.includes(nameId) || new Set(ids).size !== ids.length) return null
  const selection = ids.map((id) => facts.get(id))
  return selection.every((fact) => fact !== undefined) ? selection : null
}
