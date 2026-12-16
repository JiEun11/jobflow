import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webEnvironment, pdfEnabled } from '../apps/web/src/server/environment.ts'
import { neonConnectionString } from '../packages/db/src/neon.ts'
import { approvedBoards, fetchGreenhouseBoard } from '../packages/db/src/greenhouse.ts'
import { greenhouseProgressFile } from '../packages/db/src/greenhouse-progress.ts'
import { collectionDay, seoulDay } from '../packages/db/src/collector.ts'
import { matchPosting } from '../packages/core/src/greenhouse.ts'

const pooled = 'postgresql://jobflow_web:example@ep-fixture-pooler.us-east-2.aws.neon.tech/jobflow?sslmode=verify-full'

test('cloud configuration rejects insecure credentials, bad origins, and Preview', () => {
  const good = { VERCEL: '1', VERCEL_ENV: 'production', JOBFLOW_APP_URL: 'https://jobflow.example.test',
    BETTER_AUTH_SECRET: 'synthetic-build-secret-1234567890-abc', DATABASE_URL: pooled }
  assert.equal(webEnvironment(good).origin, 'https://jobflow.example.test')
  assert.equal(pdfEnabled(good), false)
  assert.equal(pdfEnabled({ JOBFLOW_DISABLE_PDF: '1' }), false)
  assert.equal(pdfEnabled({}), true)
  for (const wrong of [
    { JOBFLOW_APP_URL: 'http://jobflow.example.test' },
    { JOBFLOW_APP_URL: 'https://127.0.0.1' },
    { JOBFLOW_APP_URL: 'https://jobflow.example.test/path' },
    { DATABASE_URL: pooled.replace('-pooler', '') },
    { DATABASE_URL: pooled.replace('sslmode=verify-full', 'sslmode=require') },
    { DATABASE_URL: pooled + '&host=evil.example.test' },
    { DATABASE_URL: pooled.replace('jobflow_web', 'jobflow_collector') },
    { BETTER_AUTH_SECRET: 'a'.repeat(48) },
    { VERCEL_ENV: 'preview' },
    { VERCEL: undefined, VERCEL_ENV: undefined, JOBFLOW_APP_URL: 'http://127.0.0.1:3000' },
  ]) assert.throws(() => webEnvironment({ ...good, ...wrong }))
  assert.doesNotThrow(() => neonConnectionString(pooled.replace('-pooler', ''), 'direct'))
  assert.throws(() => neonConnectionString(pooled, 'direct'))
})

test('Seoul occurrence and manual replay dates are deterministic', () => {
  const now = new Date('2026-11-25T15:00:00Z')
  assert.equal(seoulDay(now), '2026-11-26')
  assert.equal(collectionDay(undefined, 'schedule', now), '2026-11-25')
  assert.equal(collectionDay(undefined, 'manual', now), '2026-11-26')
  assert.equal(collectionDay('2026-11-25', 'manual', now), '2026-11-25')
  assert.throws(() => collectionDay('2026-11-25', 'schedule', now))
  assert.throws(() => collectionDay('2026-11-27', 'manual', now))
  assert.throws(() => collectionDay('2026-02-30', 'manual', now))
})

test('Canada and target role evidence produce stable Vancouver priorities', () => {
  assert.equal(matchPosting('Full-Stack Engineer', 'Vancouver, BC', ''), 0)
  assert.equal(matchPosting('Front End Engineer', 'Metro Vancouver, BC', 'React required'), 1)
  assert.equal(matchPosting('Frontend Developer', 'Toronto, ON', 'React.js required'), 2)
  assert.equal(matchPosting('Full Stack', 'Remote', 'Must reside in Canada.'), 2)
  assert.equal(matchPosting('Full Stack', 'Vancouver, WA', ''), null)
  assert.equal(matchPosting('Full Stack', 'Remote', 'Canada is one of our markets.'), null)
  assert.equal(matchPosting('Backend Developer', 'Vancouver, BC', 'React required'), null)
  assert.equal(matchPosting('Frontend Developer', 'Vancouver, BC', 'Vue required'), null)
  assert.equal(matchPosting('Software Engineer II', 'Remote Canada', 'Build web features with React and TypeScript.'), 2)
  assert.equal(matchPosting('Software Engineer', 'Remote Canada', 'React Native and TypeScript.'), null)
  assert.equal(matchPosting('Software Engineer, Backend', 'Remote Canada', 'React and TypeScript are other teams’ tools.'), null)
})

test('Greenhouse retries bounded transient failures and sanitizes accepted fixtures', async () => {
  assert.throws(() => approvedBoards('{"some/path":"Unsafe"}'))
  assert.deepEqual(approvedBoards('{"fixture":"Fixture Company"}'), [{ token: 'fixture', company: 'Fixture Company' }])
  const wait = []
  let calls = 0
  const payload = { jobs: [{ id: 1, title: 'Frontend Engineer', absolute_url: 'https://example.test/job/1',
    content: '&lt;p&gt;React &amp;amp; TypeScript&lt;/p&gt;&lt;script&gt;discard()&lt;/script&gt;',
    location: { name: 'Vancouver, BC' } }], meta: { total: 1 } }
  const result = await fetchGreenhouseBoard('fixture', async (url, init) => {
    assert.equal(url, 'https://boards-api.greenhouse.io/v1/boards/fixture/jobs?content=true')
    assert.equal(init.redirect, 'error')
    calls++
    return calls === 1 ? new Response(null, { status: 429, headers: { 'Retry-After': '1' } }) : Response.json(payload)
  }, async (ms) => { wait.push(ms) })
  assert.deepEqual(wait, [1000])
  assert.equal(result.attempts, 2)
  assert.equal(result.jobs[0].jd, 'React & TypeScript')
  assert.equal(result.jobs[0].priority, 1022)

  const exhausted = await fetchGreenhouseBoard('fixture', async () =>
    new Response(null, { status: 503 }), async () => {})
  assert.deepEqual(exhausted, { board: 'fixture', attempts: 3, bytesRead: 0, error: 'provider_error' })
  const delayed = await fetchGreenhouseBoard('fixture', async () =>
    new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  assert.deepEqual(delayed, { board: 'fixture', attempts: 1, bytesRead: 0, error: 'rate_limit' })
  const invalid = await fetchGreenhouseBoard('fixture', async () =>
    Response.json({ ...payload, meta: { total: 2 } }))
  assert.equal(invalid.error, 'invalid_response')
  const oversized = await fetchGreenhouseBoard('fixture', async () =>
    new Response('ignored', { headers: { 'Content-Length': '3000000' } }))
  assert.equal(oversized.error, 'invalid_response')
})

test('Greenhouse ranks senior roles in the target experience range ahead of higher requirements', async () => {
  const jobs = [8, 6, 3].map((years, index) => ({
    id: index + 1, title: 'Senior Full Stack Engineer', location: { name: 'Vancouver, BC' },
    absolute_url: 'https://example.test/job/' + index,
    content: '<p>' + years + '+ years building production apps using React and Node.js.</p>',
  }))
  const result = await fetchGreenhouseBoard('fixture', async () => Response.json({ jobs, meta: { total: jobs.length } }))
  assert.deepEqual(result.jobs.sort((a, b) => a.priority - b.priority).map(({ externalId }) => externalId), ['3', '2', '1'])
})

const lightweightJob = (id, title, location) => ({
  id, title, location: { name: location }, absolute_url: 'https://example.test/jobs/' + id,
})

test('large Greenhouse boards prioritize Canadian details within the shared three-request budget', async () => {
  const jobs = [
    lightweightJob(1, 'Full Stack Engineer', 'Vancouver, WA'),
    lightweightJob(2, 'Full Stack Engineer', 'Toronto, ON'),
    lightweightJob(3, 'Full Stack Engineer', 'Canada Remote'),
    lightweightJob(4, 'Frontend Engineer', 'Vancouver, BC'),
    lightweightJob(5, 'Staff Full Stack Engineer', 'Remote Canada'),
    ...Array.from({ length: 215 }, (_, i) => lightweightJob(i + 6, 'Sales Associate', 'Canada Remote')),
  ]
  const calls = []
  const actual = await fetchGreenhouseBoard('fixture', async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal)
    const path = new URL(url)
    assert.equal(path.search, '')
    calls.push(path.pathname.split('/').at(-1))
    if (calls.length === 1) return Response.json({ jobs, meta: { total: 220 } })
    const job = jobs.find(({ id }) => String(id) === calls.at(-1))
    return Response.json({ ...job, content: 'React and TypeScript, 4+ years building web apps.' })
  }, undefined, true)
  assert.deepEqual(calls, ['jobs', '4', '3'])
  assert.equal(actual.listed, 220)
  assert.equal(actual.attempts, 3)
  assert.equal(actual.error, 'request_budget')
  assert.deepEqual(actual.details, { candidates: 4, jdFetched: 2, detailFailures: 0, unqueried: 2 })
  assert.deepEqual(actual.jobs.map(({ externalId }) => externalId), ['4', '3'])
})

test('large Greenhouse boards separate broken or missing JD details from final nonmatches', async () => {
  const jobs = [lightweightJob(1, 'Frontend Engineer', 'Vancouver, BC'), lightweightJob(2, 'Full Stack Engineer', 'Remote Canada')]
  for (const firstDetail of [Response.json({ ...jobs[0], content: '<p> </p>' }), new Response(null, { status: 404 }),
    Response.json({ ...jobs[0], id: 999, content: 'React' })]) {
    const result = await fetchGreenhouseBoard('fixture', async (url) => {
      if (url.endsWith('/jobs')) return Response.json({ jobs, meta: { total: jobs.length } })
      if (url.endsWith('/1')) return firstDetail
      return Response.json({ ...jobs[1], content: 'Build APIs with Node.js.' })
    }, undefined, true)
    assert.equal(result.jobs.length, 1)
    assert.deepEqual(result.details, { candidates: 2, jdFetched: 1, detailFailures: 1, unqueried: 0 })
    assert.ok(['invalid_response', 'board_rejected'].includes(result.error))
  }
  const nonmatch = await fetchGreenhouseBoard('fixture', async (url) => url.endsWith('/jobs')
    ? Response.json({ jobs: [jobs[0]], meta: { total: 1 } })
    : Response.json({ ...jobs[0], content: 'Vue only.' }), undefined, true)
  assert.deepEqual(nonmatch.jobs, [])
  assert.equal(nonmatch.details.jdFetched, 1)
  assert.equal(nonmatch.error, undefined)
})

test('large Greenhouse boards share the byte cap and stop after a long Retry-After', async () => {
  const jobs = [lightweightJob(1, 'Full Stack Engineer', 'Vancouver, BC'), lightweightJob(2, 'Full Stack Engineer', 'Remote Canada')]
  const listing = { jobs, meta: { total: jobs.length } }
  const bytes = await fetchGreenhouseBoard('fixture', async (url) => {
    if (url.endsWith('/jobs')) return Response.json({ ...listing, padding: ' '.repeat(2 * 1024 * 1024 - 1_500) })
    assert.ok(url.endsWith('/1'))
    return Response.json({ ...jobs[0], content: 'a'.repeat(2_000) })
  }, undefined, true)
  assert.equal(bytes.attempts, 2)
  assert.equal(bytes.error, 'invalid_response')
  assert.equal(bytes.details.unqueried, 1)
  assert.equal('jobs' in bytes, false)

  const rateLimited = await fetchGreenhouseBoard('fixture', async (url) => {
    if (url.endsWith('/jobs')) return Response.json(listing)
    assert.ok(url.endsWith('/1'))
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
  }, undefined, true)
  assert.equal(rateLimited.error, 'rate_limit')
  assert.equal(rateLimited.attempts, 2)
  assert.equal(rateLimited.details.unqueried, 1)
})

test('Greenhouse Probe checkpoints process new and unqueried IDs ahead of old failures', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jobflow-greenhouse-progress-'))
  const path = join(directory, 'progress.json')
  const firstVersion = '2026-12-16T00:00:00Z'
  const posting = (id, updated_at = firstVersion) =>
    ({ ...lightweightJob(id, 'Full Stack Engineer', 'Remote Canada'), updated_at })
  const run = async (jobs, failed = []) => {
    const store = greenhouseProgressFile(path, 'probe')
    const progress = store.load('fixture')
    const calls = []
    const result = await fetchGreenhouseBoard('fixture', async (url) => {
      if (url.endsWith('/jobs')) return Response.json({ jobs, meta: { total: jobs.length } })
      const id = Number(url.split('/').at(-1))
      calls.push(id)
      if (failed.includes(id)) return new Response(null, { status: 404 })
      return Response.json({ ...jobs.find((job) => job.id === id), content: 'React and Node.js.' })
    }, undefined, true, progress)
    store.save('fixture', progress)
    return { result, calls }
  }
  try {
    const first = await run([posting(4), posting(3), posting(2)], [2])
    assert.deepEqual(first.calls, [2, 3])
    assert.equal(first.result.error, 'board_rejected')
    assert.deepEqual(first.result.details, { candidates: 3, jdFetched: 1, detailFailures: 1, unqueried: 1, alreadyFetched: 0 })
    assert.throws(() => greenhouseProgressFile(path, 'collector'), /separate progress file/)

    const second = await run([posting(2), posting(4), posting(1), posting(3)])
    assert.deepEqual(second.calls, [1, 4])
    assert.equal(second.result.error, 'request_budget')
    assert.equal(second.result.details.alreadyFetched, 1)

    const third = await run([posting(4), posting(3, '2026-12-16T01:00:00Z'), posting(1), posting(2)])
    assert.deepEqual(third.calls, [3, 2])
    assert.equal(third.result.error, undefined)
    const complete = await run([posting(4), posting(1), posting(2), posting(3, '2026-12-16T01:00:00Z')])
    assert.deepEqual(complete.calls, [])
    assert.equal(complete.result.attempts, 1)
    assert.equal(complete.result.details.alreadyFetched, 4)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Greenhouse checkpoints bootstrap when absent and preserve corrupt input for diagnosis', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jobflow-greenhouse-corrupt-'))
  const path = join(directory, 'progress.json')
  try {
    assert.equal(greenhouseProgressFile(path, 'collector').load('fixture').size, 0)
    for (const invalid of [
      '{"format":',
      JSON.stringify({ format: 1, mode: 'collector', boards: [['fixture', [[1, { version: 'old', failures: -1 }]]]] }),
    ]) {
      writeFileSync(path, invalid)
      assert.throws(() => greenhouseProgressFile(path, 'collector'))
      assert.equal(readFileSync(path, 'utf8'), invalid)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
