import { z } from 'zod'
import type { JobMatch } from './job-match.ts'

export type ResumeChange = {
  id: 'summary' | 'skills' | 'experience'
  before: string
  after: string
  reason: string
  label: string
  evidence: JobMatch['findings'][number]['evidence']
}

const clean = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim()
export const comparableResumeText = clean
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const heading = /^(?:(?:professional|technical|work|core|key|relevant|selected) )?(?:summary|profile|skills|technologies|experience|education|projects|certifications)\s*:?$/i
const bullet = /^\s*[•●◦▪‣–-]\s+/

export function proposedChanges(text: string, match: JobMatch): ResumeChange[] {
  const skills = match.findings.filter((finding) => finding.status === 'match' &&
    finding.evidence.some(({ source, field }) => source === 'profile' && field === 'Skill') &&
    finding.evidence.some(({ source }) => source === 'jd'))
    .map((finding) => ({ ...finding, pattern: new RegExp('(?:^|[^\\p{L}\\p{N}])' + escape(finding.label) + '(?=$|[^\\p{L}\\p{N}])', 'iu') }))
  const lines = text.split('\n').map(clean).filter(Boolean)
  const result: ResumeChange[] = []
  const related = (value: string) => skills.filter(({ pattern }) => pattern.test(value))
  const weight = (value: string) => related(value).reduce((score, item) => score + (item.requirement === 'required' ? 3 : 1), 0)
  function suggest(id: ResumeChange['id'], label: string, parts: string[], separator: string, reason: string) {
    const before = clean(parts.join(separator))
    const after = clean([...parts].sort((a, b) => weight(b) - weight(a)).join(separator))
    const master = clean(text)
    const offset = master.indexOf(before)
    if (before === after || offset < 0 || master.indexOf(before, offset + 1) >= 0) return
    const evidence = related(after).slice(0, 4).flatMap((item) => item.evidence.slice(0, 4))
    if (evidence.length) result.push({ id, label, before, after, reason, evidence })
  }
  const summary = lines.findIndex((line) => /^(?:professional )?(?:summary|profile)\s*:?$/i.test(line))
  if (summary >= 0) {
    const content: string[] = []
    for (const line of lines.slice(summary + 1)) {
      if (heading.test(line) || bullet.test(line) || content.length >= 5) break
      content.push(line)
    }
    const sentences = clean(content.join(' ')).split(/(?<=[.!?]) (?=[A-Z])/)
    // A heading or a partial sentence is never moved as summary text.
    if (sentences.length >= 2 && sentences.every((sentence) => /[.!?]$/.test(sentence))) {
      suggest('summary', 'Summary', sentences, ' ', 'Lead with the existing sentence that best supports the posting.')
    }
  }
  const skillsHeading = lines.findIndex((line) => /^(?:technical |core |key )?(?:skills|technologies)\s*:?$/i.test(line))
  const skillLine = lines[skillsHeading + 1]
  if (skillsHeading >= 0 && skillLine && !heading.test(skillLine)) {
    const separator = skillLine.includes(' | ') ? ' | ' : ', '
    const parts = skillLine.split(separator)
    if (parts.length >= 2 && parts.every((part) => part.length < 42)) {
      suggest('skills', 'Skills', parts, separator, 'Place existing skills supported by the match first.')
    }
  }
  const experience = lines.findIndex((line) => /^(?:professional |work |relevant )?(?:experience|employment history)\s*:?$/i.test(line))
  if (experience >= 0) {
    for (let i = experience + 1; i + 1 < lines.length && !heading.test(lines[i]); i++) {
      const [first, second] = lines.slice(i, i + 2)
      // Restrict automatic proposals to adjacent complete bullets in the same uninterrupted list.
      const end = !lines[i + 2] || bullet.test(lines[i + 2]) || heading.test(lines[i + 2])
      if (end && [first, second].every((line) => bullet.test(line) && /[.!?]$/.test(line))) {
        suggest('experience', 'Experience bullets', [first, second], ' ', 'Move the existing, more relevant bullet ahead of its neighbor.')
        if (result.some(({ id }) => id === 'experience')) break
      }
    }
  }
  return result
}

export function tailoredText(master: string, changes: ResumeChange[]) {
  const text = clean(master)
  const edits = changes.map(({ before, after }) => ({ before, after, start: text.indexOf(before) }))
    .sort((a, b) => a.start - b.start)
  let result = ''
  let cursor = 0
  for (const { before, after, start } of edits) {
    if (start < cursor || text.indexOf(before, start + 1) >= 0) return null
    result += text.slice(cursor, start) + after
    cursor = start + before.length
  }
  return result + text.slice(cursor)
}

const revision = z.int().positive().max(2147483647)
export const masterAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('generate'), expected: z.int().min(0).max(2147483646), masterRevision: revision,
    jobRevision: revision, profileRevision: revision }).strict(),
  z.object({ action: z.literal('review'), expected: revision.max(2147483646),
    accepted: z.array(z.enum(['summary', 'skills', 'experience'])).max(3) }).strict(),
  z.object({ action: z.literal('approve'), expected: revision.max(2147483646) }).strict(),
])
export type MasterAction = z.infer<typeof masterAction>
