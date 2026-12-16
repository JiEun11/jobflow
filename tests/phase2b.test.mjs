import assert from 'node:assert/strict'
import { test } from 'node:test'
import { postingSignals } from '../packages/core/src/posting.ts'
import { fetchAshbyBoard, fetchLeverBoard } from '../packages/db/src/public-boards.ts'
import { activeRegistrySources, approvedSources, readBoardRegistry } from '../packages/db/src/sources.ts'

const id = (suffix) => 'c0d9fcbe-3311-4c20-b9fa-' + String(suffix).padStart(12, '0')

function lever(i, overrides = {}) {
  return {
    id: id(i), text: 'Product Engineer, Fullstack', country: 'CA',
    categories: { location: 'Vancouver, British Columbia' }, workplaceType: 'hybrid',
    description: '<p>Build with TypeScript and Node.js.</p>',
    lists: [{ text: 'Qualifications', content: '<li>3–5 years of development experience with React.</li>' }],
    applyUrl: 'https://jobs.lever.co/fixture/' + id(i) + '/apply',
    ...overrides,
  }
}

function ashby(i, overrides = {}) {
  return {
    title: 'Intermediate Full Stack Software Engineer', isListed: true, location: 'Canada',
    secondaryLocations: [{ location: 'United States' }], isRemote: true,
    descriptionHtml: '<p>3+ years of professional experience with TypeScript and React.</p>',
    jobUrl: 'https://jobs.ashbyhq.com/fixture.test/' + id(i),
    applyUrl: 'https://jobs.ashbyhq.com/fixture.test/' + id(i) + '/application',
    ...overrides,
  }
}

test('legacy sources remain valid and new sources share the eight-board pilot limit', () => {
  const legacy = '{"evismart":"EviSmart","sharegateen":"ShareGate"}'
  const extra = JSON.stringify([
    { provider: 'lever', token: 'fixture', company: 'Lever Fixture' },
    { provider: 'ashby', token: 'fixture.test', company: 'Ashby Fixture' },
  ])
  assert.deepEqual(approvedSources(legacy).map(({ provider, token }) => [provider, token]),
    [['greenhouse', 'evismart'], ['greenhouse', 'sharegateen']])
  assert.deepEqual(approvedSources(legacy, extra).map(({ provider }) => provider),
    ['greenhouse', 'greenhouse', 'lever', 'ashby'])
  const boards = Array.from({ length: 7 }, (_, i) => ({ provider: 'lever', token: 'board' + i, company: 'Fixture' }))
  assert.equal(approvedSources(legacy, JSON.stringify(boards.slice(0, 6))).length, 8)
  assert.throws(() => approvedSources(legacy, JSON.stringify(boards)))
  assert.throws(() => approvedSources(legacy, JSON.stringify([boards[0], boards[0]])))
  for (const token of ['../outside', 'fixture?redirect', 'fixture..test']) {
    assert.throws(() => approvedSources(legacy, JSON.stringify([{ provider: 'ashby', token, company: 'Fixture' }])))
  }
})

test('registry validates every entry and selects only enabled provider and token pairs', () => {
  const seed = activeRegistrySources(readBoardRegistry())
  assert.deepEqual(seed.map(({ token }) => token), ['evismart', 'sharegateen', 'badge-group', 'super.com', 'quandri', 'waveapps'])
  const board = { provider: 'lever', token: 'fixture', company: 'Fixture', careersUrl: 'https://jobs.lever.co/fixture', enabled: true }
  const disabled = { ...board, token: 'off', enabled: false }
  const sameToken = { ...board, provider: 'ashby', careersUrl: 'https://jobs.ashbyhq.com/fixture' }
  assert.deepEqual(approvedSources('', undefined, JSON.stringify([board, disabled, sameToken])), [board, sameToken])
  assert.throws(() => approvedSources('{"legacy":"Legacy"}', undefined, JSON.stringify([board])), /either/)
  assert.throws(() => activeRegistrySources(JSON.stringify([board, { ...board, enabled: false }])), /duplicate/)
  assert.throws(() => activeRegistrySources(JSON.stringify([disabled])), /one to eight/)
  assert.throws(() => activeRegistrySources(JSON.stringify(Array.from({ length: 9 }, (_, i) =>
    ({ ...board, token: 'fixture' + i })))), /one to eight/)
  for (const invalid of [
    { provider: 'unsupported' }, { enabled: 'true' }, { company: '' }, { token: '../fixture' },
    { careersUrl: 'http://jobs.lever.co/fixture' }, { careersUrl: 'https://user:secret@example.test/' },
    { careersUrl: 'https://127.0.0.1/' }, { active: true },
  ]) {
    assert.throws(() => activeRegistrySources(JSON.stringify([board, { ...disabled, ...invalid }])), /Invalid board registry/)
  }
})

test('Lever paginates, keeps Vancouver BC and Metro distinct from Washington, and normalizes JD and apply URL', async () => {
  const page = Array.from({ length: 100 }, (_, i) => lever(i, { text: 'Sales Specialist' }))
  const calls = []
  const result = await fetchLeverBoard('fixture', async (input, init) => {
    const url = new URL(input)
    assert.equal(url.origin + url.pathname, 'https://api.lever.co/v0/postings/fixture')
    assert.equal(url.searchParams.get('limit'), '100')
    assert.equal(init.redirect, 'error')
    const skip = Number(url.searchParams.get('skip'))
    calls.push(skip)
    return Response.json(skip === 0 ? page : [
      lever(100),
      lever(101, { categories: { location: 'Vancouver, WA' }, country: 'US' }),
      lever(102, { categories: { location: 'Burnaby, BC' }, text: 'Frontend Developer' }),
      lever(103, { categories: { location: 'Vancouver, WA' }, country: 'CA' }),
    ])
  })
  assert.deepEqual(calls, [0, 100])
  assert.deepEqual(result.jobs.map(({ externalId, priority }) => [externalId, Math.floor(priority / 100)]),
    [[id(100), 0], [id(102), 1]])
  assert.match(result.jobs[0].jd, /Qualifications\n3–5 years/)
  assert.equal(result.jobs[0].url, lever(100).applyUrl)
})

test('Lever pagination shares the request and byte budgets and rejects duplicate pages', async () => {
  const page = Array.from({ length: 100 }, (_, i) => lever(i))
  const duplicate = await fetchLeverBoard('fixture', async () => Response.json(page))
  assert.equal(duplicate.error, 'invalid_response')
  assert.equal(duplicate.attempts, 2)

  const full = await fetchLeverBoard('fixture', async (u) => Response.json(
    page.map((entry, i) => ({ ...entry, id: id(Number(new URL(u).searchParams.get('skip')) + i) }))))
  assert.equal(full.error, 'request_budget')
  assert.equal(full.attempts, 3)
  assert.ok(full.bytesRead > 0)

  const padded = await fetchLeverBoard('fixture', async (u) => new Response(
    JSON.stringify(Number(new URL(u).searchParams.get('skip')) ? [] : page) + ' '.repeat(1_100_000)))
  assert.equal(padded.error, 'invalid_response')
  assert.equal(padded.attempts, 2)
})

test('Ashby selects listed Canada roles, preserves posting identity, and keeps out US-only and non-React frontend posts', async () => {
  const result = await fetchAshbyBoard('fixture.test', async (url) => {
    assert.equal(url, 'https://api.ashbyhq.com/posting-api/job-board/fixture.test')
    return Response.json({ jobs: [
      ashby(1),
      ashby(2, { isListed: false }),
      ashby(3, { location: 'United States', descriptionHtml: '<p>We have customers in Canada.</p>' }),
      ashby(4, { title: 'Senior Frontend Engineer' }),
      ashby(5, { title: 'Frontend Engineer', descriptionHtml: '<p>Vue required.</p>' }),
      ashby(6, { location: 'Vancouver, Washington' }),
      ashby(7, { location: 'North Vancouver', address: { postalAddress: { addressCountry: 'CA', addressRegion: 'BC' } } }),
      ashby(8, { location: 'Remote (US)', descriptionHtml: '<p>Remote Canada is covered by another team.</p>' }),
    ] })
  })
  assert.deepEqual(result.jobs.map(({ externalId, priority }) => [externalId, Math.floor(priority / 100)]),
    [[id(1), 2], [id(4), 2], [id(7), 1]])
  assert.equal(result.jobs[0].url, ashby(1).applyUrl)
  assert.equal(postingSignals(result.jobs[0].title, result.jobs[0].jd).seniority, 'Intermediate')
  assert.equal(postingSignals(result.jobs[1].title, result.jobs[1].jd).seniority, 'Senior')
  assert.equal((await fetchAshbyBoard('fixture.test', async () => Response.json({
    jobs: [ashby(1, { jobUrl: 'https://jobs.ashbyhq.com/another/' + id(1) })],
  }))).error, 'invalid_response')
})

test('experience and technology prioritize without inferring authorization or sponsorship', async () => {
  const { jobs } = await fetchAshbyBoard('fixture.test', async () => Response.json({ jobs: [
    ashby(1), ashby(2, { descriptionHtml: '7+ years of experience with React, TypeScript and Node.js.' }),
    ashby(3, { descriptionHtml: '5+ years of experience with React, TypeScript and Node.js.' }),
  ] }))
  assert.ok(jobs[0].priority < jobs[2].priority && jobs[2].priority < jobs[1].priority)
  assert.deepEqual(postingSignals(jobs[0].title, jobs[0].jd), {
    seniority: 'Intermediate', years: 3, skills: ['React', 'TypeScript'],
    workAuthorization: 'unknown', sponsorship: 'unknown',
  })
  const restrictions = postingSignals('Senior Engineer',
    'Must be legally authorized to work in Canada. Visa sponsorship is not available.')
  assert.equal(restrictions.workAuthorization, 'required')
  assert.equal(restrictions.sponsorship, 'not_supported')
})
