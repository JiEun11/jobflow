import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { connectDatabase } from '../../packages/db/src/client.ts'
import { collect } from '../../packages/db/src/collector.ts'
import { greenhouseProgressFile } from '../../packages/db/src/greenhouse-progress.ts'

const databaseUrl = process.env.CHECKPOINT_TEST_DATABASE_URL
const url = new URL(databaseUrl)
assert.match(url.searchParams.get('host'), /^\/(?:.*\/)?jf-checkpoint\.[a-zA-Z0-9]+$/)
assert.equal(url.username, 'checkpoint_test')
assert.equal(url.hostname, 'localhost')
assert.ok(['produce', 'resume'].includes(process.argv[2]))
const producing = process.argv[2] === 'produce'
const { db, pool } = connectDatabase(databaseUrl, 1)
const requireDb = createRequire(new URL('../../packages/db/package.json', import.meta.url))
const { migrate } = requireDb('drizzle-orm/node-postgres/migrator')
const progress = greenhouseProgressFile(process.env.JOBFLOW_GREENHOUSE_PROGRESS_FILE, 'collector')

try {
  if (producing) await migrate(db, { migrationsFolder: 'packages/db/migrations' })
  const postings = [1, 2, 3].map((id) => ({
    id, title: 'Full Stack Engineer', location: { name: 'Remote Canada' },
    absolute_url: 'https://example.test/job/' + id, updated_at: '2026-12-16T00:00:00Z',
  }))
  const calls = []
  const collection = {
    boards: '{"checkpoint-fixture":"Checkpoint Fixture"}', trigger: 'manual', day: '2020-01-07',
    greenhouseListFirst: true, greenhouseProgress: progress,
    request: async (url) => {
      calls.push(url)
      if (url.endsWith('/jobs')) return Response.json({ jobs: postings, meta: { total: 3 } })
      const posting = postings.find(({ id }) => url.endsWith('/' + id))
      assert.ok(posting)
      return Response.json({ ...posting, content: 'React and Node.js.' })
    },
  }
  const count = async (table) =>
    (await pool.query('select count(*)::int as count from jobflow_collection.' + table)).rows[0].count
  assert.equal(await count('job'), producing ? 0 : 2)
  const status = await collect(db, collection)
  assert.deepEqual(calls.map((url) => url.split('/').at(-1)), producing ? ['jobs', '1', '2'] : ['jobs', '3'])
  assert.equal(status, producing ? 'partial' : 'success')
  assert.equal(await count('job'), producing ? 2 : 3)
  assert.equal(await count('job_snapshot'), producing ? 2 : 3)
  if (!producing) {
    assert.equal(await collect(db, {
      ...collection, request: async () => assert.fail('Same date must not query the provider again'),
    }), 'already_collected')
    assert.equal(await count('job_snapshot'), 3)
  }
  console.log(producing ? 'Partial: JD IDs 1 and 2 persisted.' : 'Resumed: only JD ID 3 requested; duplicate blocked.')
  process.exitCode = producing ? 2 : 0
} finally {
  await pool.end()
}
