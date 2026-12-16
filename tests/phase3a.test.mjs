import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeJob, experienceMinimums, experienceMonths } from '../packages/core/src/job-match.ts'
import { blankProfile } from '../packages/core/src/profile.ts'

const asOf = '2026-12-08'
const reactId = '00000000-0000-4000-8000-000000000001'
const entry = (id, period) => ({ id, title: 'Synthetic engineer', period, company: 'Fixture', skillIds: [reactId], evidence: [] })
const profile = { ...blankProfile, skills: [{ id: reactId, name: 'React', category: 'Web' }],
  experiences: [entry('synthetic-a', '2021-01 to 2024-01'), entry('synthetic-b', '2023-01 – 2025-01')],
  preferences: { ...blankProfile.preferences, workMode: 'remote' } }
const job = { title: 'Frontend React Developer', location: 'Remote Canada',
  jd: '4+ years of professional software development experience.' }
const authorizedProfile = { ...profile, preferences: { ...profile.preferences, canadaWorkAuthorization: 'authorized' } }
const confirmedJob = { ...job, jd: job.jd + '\nMust be legally authorized to work in Canada.' }
const finding = (result, label) => result.findings.find((item) => item.label === label)

test('recognizes lower bounds, skips preferred qualifications, and merges overlapping months', () => {
  assert.deepEqual(experienceMinimums('3–5 years of development experience.\n7+ years of engineering experience preferred.\n4+ years of professional experience.')
    .map(({ years }) => years), [3, 4])
  assert.deepEqual(experienceMinimums('5+ years building production web apps.\nPreferred qualifications:\n8 years of engineering experience.')
    .map(({ years }) => years), [5])
  assert.equal(experienceMonths(profile.experiences, asOf).months, 48)
  assert.equal(experienceMonths([entry('synthetic-c', '2023 to 2025')], asOf).complete, false)
  assert.equal(experienceMonths([entry('synthetic-c', '2026-09 – Present')], asOf).months, 3)
  assert.equal(experienceMonths([entry('synthetic-c', '2024-01 – 2028-01')], asOf).months, 0)
})

test('compares documented evidence without inventing missing technologies or scoped tenure', () => {
  const result = analyzeJob(job, profile, asOf)
  assert.equal(result.priority, 'review')
  assert.equal(finding(result, 'Experience').status, 'match')
  assert.ok(finding(result, 'Experience').evidence.some((item) => item.entryId === 'synthetic-a'))
  assert.equal(finding(result, 'React').status, 'match')
  assert.equal(finding(result, 'Visa sponsorship').status, 'unknown')
  const gap = analyzeJob({ ...job, jd: '5+ years of professional experience. TypeScript and Node.js.' }, profile, asOf)
  assert.equal(gap.priority, 'low')
  assert.equal(finding(gap, 'TypeScript').status, 'unknown')
  assert.equal(finding(gap, 'Node.js').status, 'unknown')
  assert.equal(finding(gap, 'TypeScript').evidence.some((item) => item.source === 'profile'), false)
  assert.equal(finding(analyzeJob({ ...job, jd: '4 years of React experience.' }, profile, asOf), 'Experience').status, 'unknown')
})

test('distinguishes Vancouver BC, Washington, Remote Canada, and unspecified remote work', () => {
  assert.equal(finding(analyzeJob({ ...job, location: 'Vancouver, BC' }, profile, asOf), 'Location').status, 'match')
  assert.equal(finding(analyzeJob({ ...job, location: 'Vancouver, WA' }, profile, asOf), 'Location').status, 'mismatch')
  assert.equal(finding(analyzeJob({ ...job, location: 'Remote' }, profile, asOf), 'Location').status, 'unknown')
  assert.equal(finding(analyzeJob({ ...job, location: 'Remote', jd: 'Remote within Canada.' }, profile, asOf), 'Location').status, 'match')
  assert.equal(finding(analyzeJob({ ...job, location: 'Toronto, ON (hybrid)' }, profile, asOf), 'Work arrangement').status, 'mismatch')
})

test('only clear required skills affect priority and stronger evidence wins', () => {
  const posting = { ...job, jd: [
    confirmedJob.jd,
    'Required qualifications',
    '- React',
    '- TypeScript is a plus.',
    'Preferred skills:',
    '- Node.js.',
    'About the team:',
    'We also use AWS.',
  ].join('\n') }
  const result = analyzeJob(posting, authorizedProfile, asOf)
  assert.equal(result.priority, 'priority')
  assert.equal(finding(result, 'React').requirement, 'required')
  assert.equal(finding(result, 'TypeScript').requirement, 'preferred')
  assert.equal(finding(result, 'Node.js').requirement, 'preferred')
  assert.equal(finding(result, 'AWS').requirement, 'mentioned')
  const required = analyzeJob({ ...posting, jd: posting.jd + '\nTypeScript is required.' }, authorizedProfile, asOf)
  assert.equal(required.priority, 'review')
  assert.equal(finding(required, 'TypeScript').requirement, 'required')
  assert.ok(finding(required, 'TypeScript').evidence.some(({ excerpt }) => excerpt.includes('TypeScript is required')))
  const mixed = analyzeJob({ ...confirmedJob, jd: confirmedJob.jd + '\nTypeScript required and Node.js preferred.' }, authorizedProfile, asOf)
  assert.equal(mixed.priority, 'priority')
  assert.equal(finding(mixed, 'TypeScript').requirement, 'mentioned')
  const alternatives = analyzeJob({ ...confirmedJob, jd: confirmedJob.jd + '\nRequired skills:\nReact or TypeScript.' }, authorizedProfile, asOf)
  assert.equal(alternatives.priority, 'priority')
  assert.equal(finding(alternatives, 'TypeScript').requirement, 'mentioned')
})

test('seniority does not block a match and pending authorization is never assumed', () => {
  const senior = { ...confirmedJob, title: 'Senior Frontend React Developer' }
  assert.equal(analyzeJob(senior, authorizedProfile, asOf).priority, 'priority')
  assert.equal(analyzeJob(senior, profile, asOf).priority, 'review')
  const pending = { ...profile, preferences: { ...profile.preferences, canadaWorkAuthorization: 'not-authorized' } }
  assert.equal(analyzeJob(senior, pending, asOf).priority, 'low')
  assert.equal(analyzeJob({ ...senior, jd: job.jd }, pending, asOf).priority, 'review')
  const django = { ...senior, jd: senior.jd + '\nWhat we need:\nExperience with Django.' }
  const result = analyzeJob(django, authorizedProfile, asOf)
  assert.equal(finding(result, 'Django').requirement, 'required')
  assert.equal(result.priority, 'review')
})

test('requires JD and owner evidence for authorization and sponsorship judgments', () => {
  const posting = { ...job, jd: 'Must be legally authorized to work in Canada. Visa sponsorship is not available.' }
  const absent = analyzeJob(posting, profile, asOf)
  assert.equal(finding(absent, 'Work authorization').status, 'unknown')
  assert.equal(finding(absent, 'Visa sponsorship').status, 'unknown')
  const declared = { ...profile, preferences: { ...profile.preferences, canadaWorkAuthorization: 'authorized', sponsorship: 'needed' } }
  const result = analyzeJob(posting, declared, asOf)
  assert.equal(finding(result, 'Work authorization').status, 'match')
  assert.equal(finding(result, 'Visa sponsorship').status, 'mismatch')
  assert.ok(finding(result, 'Visa sponsorship').evidence.some((item) => item.source === 'jd' && /not available/.test(item.excerpt)))
  const conditional = analyzeJob({ ...job, jd: 'We provide visa sponsorship for certain roles.' }, declared, asOf)
  assert.equal(finding(conditional, 'Visa sponsorship').status, 'unknown')
})
