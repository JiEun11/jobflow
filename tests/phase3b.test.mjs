import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeJob } from '../packages/core/src/job-match.ts'
import { blankProfile } from '../packages/core/src/profile.ts'
import { recommendedFacts, resumeAction, resumeCatalog, selectedFacts } from '../packages/core/src/resume-draft.ts'
import { renderResume } from '../apps/web/src/server/resume-pdf.ts'

const react = '00000000-0000-4000-8000-000000000001'
const math = '00000000-0000-4000-8000-000000000002'
const older = '00000000-0000-4000-8000-000000000003'
const related = '00000000-0000-4000-8000-000000000004'
const profile = {
  ...blankProfile,
  personal: { ...blankProfile.personal, name: 'Synthetic Candidate' },
  skills: [{ id: math, name: 'Mathematics', category: '' }, { id: react, name: 'React', category: '' }],
  experiences: [
    { id: older, title: 'Math Tutor', company: 'Sample Studio', period: '', description: '', skillIds: [math], evidence: [] },
    { id: related, title: 'Frontend Developer', company: 'Fixture Apps', period: '2021-01 to 2025-01',
      description: 'Built a React calendar.', skillIds: [react],
      evidence: [{ outcome: 'Shipped an accessible calendar.', source: 'Private proof note' }] },
  ],
}
const jd = { title: 'React Developer', location: 'Remote Canada',
  jd: 'Required skills:\nReact\nWe use AWS. Improve conversion by 40%.' }

function catalog() {
  return resumeCatalog(profile, jd, analyzeJob(jd, profile, '2026-12-08'))
}

test('Resume selection favors linked experience and copies only profile facts with references', () => {
  const facts = catalog()
  const recommended = recommendedFacts(facts)
  assert.equal(recommended.find(({ section }) => section === 'Skills').id, 'skill.' + react)
  assert.ok(recommended.find(({ section }) => section === 'Experience').id.startsWith('experience.' + related))
  assert.equal(facts.find(({ id }) => id === 'experience.' + related + '.0').text, 'Fixture Apps | Shipped an accessible calendar.')
  assert.ok(facts.every(({ source }) => source.length > 0))
  assert.doesNotMatch(JSON.stringify(facts), /AWS|40%|Private proof note/)
  assert.equal(selectedFacts(facts, ['personal.name', 'invented']), null)
  assert.equal(selectedFacts(facts, ['personal.name', 'personal.name']), null)
  assert.equal(resumeAction.safeParse({ action: 'approve', expected: 1, ids: ['personal.name'], wording: 'Changed metric' }).success, false)
})

test('One-page renderer rejects overflow and unsupported glyphs without silently dropping content', async () => {
  const facts = recommendedFacts(catalog())
  assert.ok((await renderResume(facts)).bytes?.byteLength > 1000)
  const overflowing = facts.map((item) => item.section === 'Experience'
    ? { ...item, text: 'Synthetic description. '.repeat(150) } : item)
  assert.match((await renderResume(overflowing)).error, /one-page/)
  const unsupported = facts.map((item) => item.id === 'personal.name' ? { ...item, text: '합성 이름' } : item)
  assert.match((await renderResume(unsupported)).error, /characters/)
})
