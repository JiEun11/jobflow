import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { syntheticMasterPdf, syntheticDocx } from './fixtures/master-resume.mjs'
import { connectDatabase } from '../packages/db/src/client.ts'
import { collect } from '../packages/db/src/collector.ts'
import { greenhouseProgressFile } from '../packages/db/src/greenhouse-progress.ts'
import { submissionDate } from '../packages/core/src/applications.ts'

const web = resolve('apps/web')
const db = resolve('packages/db')
const webRequire = createRequire(join(web, 'package.json'))
const { PDFDocument } = webRequire('pdf-lib')
const dbRequire = createRequire(join(db, 'package.json'))
const { migrate: applyMigrations } = dbRequire('drizzle-orm/node-postgres/migrator')
const pgBin = process.env.JOBFLOW_TEST_PG_BIN ?? ''
const email = 'synthetic@example.test'
const password = 'synthetic-' + randomBytes(24).toString('hex')

function postgres(command, args) {
  return execFileSync(pgBin ? join(pgBin, command) : command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

async function availablePort() {
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  await new Promise((done) => socket.close(done))
  return port
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const closed = once(child, 'exit')
  child.kill('SIGTERM')
  await closed
}

test('Jobflow against a fresh local PostgreSQL and the production server', { timeout: 90_000 }, async (t) => {
  const temp = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'jf-'))
  const data = join(temp, 'postgres')
  const socket = join(temp, 'socket')
  const uploads = join(temp, 'uploads')
  const port = await availablePort()
  const origin = 'http://127.0.0.1:' + port
  const env = {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: '1',
    JOBFLOW_RESUME_FILE_KEY: randomBytes(32).toString('base64'),
    DATABASE_URL: 'postgresql://jobflow_test@localhost/postgres?host=' + encodeURIComponent(socket),
    BETTER_AUTH_SECRET: randomBytes(48).toString('hex'),
    JOBFLOW_APP_URL: origin,
    JOBFLOW_DATA_DIR: uploads,
  }
  let app
  let pgStarted = false
  let serverLog = ''
  let cookie
  let resume
  let bytes

  async function startApp(overrides = {}) {
    app = spawn(process.execPath, [webRequire.resolve('next/dist/bin/next'), 'start',
      '--hostname', '127.0.0.1', '--port', String(port)], { cwd: web, env: { ...env, ...overrides } })
    app.stdout.on('data', (chunk) => { serverLog += chunk })
    app.stderr.on('data', (chunk) => { serverLog += chunk })
    for (let attempt = 0; attempt < 60; attempt++) {
      if (app.exitCode !== null) throw new Error('Next.js exited during startup: ' + serverLog)
      try { await request('/login'); return } catch { await delay(100) }
    }
    throw new Error('Local web server did not start.')
  }

  function request(path, options = {}) {
    const { session, json, headers, ...rest } = options
    return fetch(origin + path, {
      redirect: 'manual',
      ...rest,
      headers: {
        ...(rest.method ? { Origin: origin } : {}),
        ...(session ? { Cookie: session } : {}),
        ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    }).catch((cause) => { throw new Error('HTTP request failed: ' + (rest.method ?? 'GET') + ' ' + path, { cause }) })
  }

  function sql(text, role = 'jobflow_test') {
    return postgres('psql', ['-XAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-U', role, '-d', 'postgres', '-c', text]).trim()
  }

  async function expectStatus(response, status) {
    if (response.status !== status) {
      const error = await response.text()
      assert.fail('Expected ' + status + ', got ' + response.status + ' (' + error.slice(0, 240) + ')')
    }
    return response
  }

  function bootstrap() {
    const child = spawn(process.execPath, ['scripts/owner-init.ts'], { cwd: web, env, stdio: ['pipe', 'ignore', 'ignore'] })
    child.stdin.end(email + '\n' + password + '\n')
    return once(child, 'exit').then(([code]) => code)
  }

  const signIn = (ownerEmail) => request('/api/auth/sign-in/email', { method: 'POST', json: { email: ownerEmail, password } })
  const change = (json) => request('/api/profile', { method: 'POST', session: cookie, json })
  const upload = (body, filename = 'synthetic.pdf', session = cookie) => request('/api/resumes', {
    method: 'POST', session, body,
    headers: { 'Content-Type': 'application/pdf', 'X-Jobflow-Filename': encodeURIComponent(filename) },
  })

  try {
    await mkdir(socket, { mode: 0o700 })
    postgres('initdb', ['-D', data, '-U', 'jobflow_test', '--auth=trust', '--no-locale', '--encoding=UTF8'])
    // Trust authentication is confined to the private test socket; TCP is disabled.
    postgres('pg_ctl', ['-D', data, '-l', join(temp, 'postgres.log'), '-o',
      "-c listen_addresses='' -c unix_socket_directories='" + socket + "'", '-w', 'start'])
    pgStarted = true
    const migrate = () => execFileSync(process.execPath, ['src/migrate.ts'], { cwd: db, env, encoding: 'utf8' })
    const baseline = join(temp, 'previous-migrations')
    const journal = JSON.parse(await readFile(join(db, 'migrations/meta/_journal.json'), 'utf8'))
    const previous = journal.entries.slice(0, -1)
    await mkdir(join(baseline, 'meta'), { recursive: true })
    for (const migration of previous) {
      await copyFile(join(db, 'migrations', migration.tag + '.sql'), join(baseline, migration.tag + '.sql'))
    }
    await writeFile(join(baseline, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: previous }))
    const admin = connectDatabase(env.DATABASE_URL)
    try {
      await applyMigrations(admin.db, { migrationsFolder: baseline })
    } finally {
      await admin.pool.end()
    }
    sql("insert into public.auth_user (id,name,email) values ('migration-fixture','Fixture','migration@example.test')")
    sql(`
      insert into public.owner (user_id) values ('migration-fixture');
      insert into public.application (id, owner_id, company, title, jd_url, apply_url, jd_key, apply_key, stage, submitted_at)
      values ('00000000-0000-4000-8000-000000000004','migration-fixture','Fixture','Role',
        'https://example.test','https://example.test','fixture','fixture','applied','2026-12-13 16:00:00+00');
      insert into public.application_event (owner_id, application_id, revision, stage, submission)
      values ('migration-fixture','00000000-0000-4000-8000-000000000004',1,'applied',
        '{"at":"2026-12-13T16:00:00.000Z","timezone":"Asia/Seoul"}');
    `)
    migrate()
    migrate()
    assert.equal(sql("select count(*) from public.auth_user where id = 'migration-fixture'"), '1')
    assert.equal(sql("select submitted_date || '|' || extract(epoch from submitted_at)::bigint from public.application"), '2026-12-14|1797177600')
    assert.equal(sql("select submission->>'at' from public.application_event"), '2026-12-13T16:00:00.000Z')
    sql("delete from public.application_event; delete from public.application; delete from public.owner where user_id = 'migration-fixture'")
    sql("delete from public.auth_user where id = 'migration-fixture'")
    await startApp()

    await t.test('anonymous requests and HTTP signup are blocked on an empty database', async () => {
      for (const path of ['/', '/profile']) {
        const response = await expectStatus(await request(path), 307)
        assert.equal(response.headers.get('location'), '/login')
      }
      for (const path of ['/api/profile', '/api/resumes', '/api/resumes/' + randomUUID()]) {
        await expectStatus(await request(path), 401)
      }
      await expectStatus(await request('/api/auth/sign-up/email', { method: 'POST', json: { email, password, name: 'Synthetic' } }), 404)
      assert.equal(sql('select count(*) from auth_user'), '0')
    })

    await t.test('exactly one concurrent CLI bootstrap succeeds, and login creates an owner session', async () => {
      assert.deepEqual((await Promise.all([bootstrap(), bootstrap()])).sort(), [0, 1])
      assert.equal(sql('select count(*) from auth_user'), '1')
      assert.equal(sql('select count(*) from auth_account'), '1')
      assert.equal(sql('select count(*) from owner'), '1')
      const signedIn = await expectStatus(await signIn(email), 200)
      const tokens = signedIn.headers.getSetCookie()
      assert.ok(tokens.some((entry) => /httponly/i.test(entry)))
      cookie = tokens.map((value) => value.split(';')[0]).join('; ')
      const session = await (await expectStatus(await request('/api/auth/get-session', { session: cookie }), 200)).json()
      assert.equal(session.user.email, email)
    })

    await t.test('a different user, spoofed owner ID, and foreign-origin mutation cannot access owner data', async () => {
      sql("insert into auth_user (id, name, email) values ('other-test-id', 'Other', 'other@example.test')")
      sql("insert into auth_account (id, account_id, provider_id, user_id, password) select 'other-account', 'other-test-id', 'credential', 'other-test-id', password from auth_account limit 1")
      assert.ok((await signIn('other@example.test')).status >= 400)
      assert.equal(sql("select count(*) from auth_session where user_id = 'other-test-id'"), '0')
      sql("delete from auth_user where id = 'other-test-id'")
      await expectStatus(await request('/api/profile?ownerId=other-test-id', { headers: { 'X-Owner-Id': 'owner' } }), 401)
      await expectStatus(await request('/api/profile', {
        method: 'POST', session: cookie, json: { kind: 'archive' }, headers: { Origin: 'https://foreign.example.test' },
      }), 403)
    })

    await t.test('private application tracking requires confirmation, prevents duplicates and keeps history', async () => {
      assert.equal((await request('/applications')).status, 307)
      const url = 'https://jobs.lever.co/fixture/fixture-posting'
      const input = { kind: 'manual', company: 'Synthetic Studio', title: 'Synthetic Engineer', jdUrl: url }
      const create = (json, session) => request('/api/applications', { method: 'POST', session, json })
      await expectStatus(await create(input), 401)
      const attempts = await Promise.all([create(input, cookie), create({
        ...input, jdUrl: url + '/apply?utm_source=test',
      }, cookie)])
      assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 409])
      const { id } = await attempts.find((r) => r.status === 201).json()
      assert.equal((await attempts.find((r) => r.status === 409).json()).id, id)
      const path = '/applications/' + id
      const edit = (json, session = cookie) => request('/api' + path, { method: 'POST', session, json })
      await expectStatus(await request(path), 307)
      const common = { expectedRevision: 1, stage: 'applied', nextAction: 'Follow up', followUpOn: '2027-01-01', notes: '' }
      await expectStatus(await edit(common, ''), 401)
      await expectStatus(await edit(common), 422)
      const submission = { at: new Date(Date.now() - 1000).toISOString(), timezone: 'Asia/Seoul', resumeFilename: 'fixture.pdf',
        resumeVersion: 'v1', coverLetterUsed: false, coverLetterVersion: '', answers: 'Synthetic answer snapshot' }
      await expectStatus(await edit({ ...common, submission }), 200)
      await expectStatus(await edit({ ...common, submission }), 409)
      await expectStatus(await edit({ ...common, expectedRevision: 2, stage: 'interview' }), 200)
      await expectStatus(await edit({ ...common, expectedRevision: 3, submission }), 422)
      const detail = await (await expectStatus(await request(path, { session: cookie }), 200)).text()
      for (const value of ['fixture.pdf', 'Synthetic answer snapshot', 'Status history', 'Interview']) assert.ok(detail.includes(value), value)
      const overview = await (await expectStatus(await request('/applications', { session: cookie }), 200)).text()
      assert.match(overview, /100%/)
      assert.doesNotMatch(overview, /Synthetic answer snapshot/)
    })

    await t.test('date-only confirmed submissions preserve unknown time and count in all calendar periods', async () => {
      const getCounts = async () => {
        const html = await (await expectStatus(await request('/applications', { session: cookie }), 200)).text()
        return ['day', 'week', 'month'].map((period) => {
          const row = html.match(new RegExp('<th[^>]*>' + period + '</th><td[^>]*>([0-9]+)</td>'))
          assert.ok(row, 'Missing ' + period + ' submission total')
          return Number(row[1])
        })
      }
      const before = await getCounts()
      const posting = { kind: 'manual', company: 'Date fixture', title: 'Engineer', jdUrl: 'https://example.test/date-only' }
      const track = () => request('/api/applications', { method: 'POST', session: cookie, json: posting })
      const { id } = await (await expectStatus(await track(), 201)).json()
      const path = '/applications/' + id
      const edit = (json) => request('/api' + path, { method: 'POST', session: cookie, json })
      const fields = { expectedRevision: 1, stage: 'applied', nextAction: '', followUpOn: '', notes: '' }
      const timezone = 'Asia/Seoul'
      const date = submissionDate(new Date(), timezone)
      const materials = { timezone, resumeFilename: 'date-only.pdf', resumeVersion: 'v1', coverLetterUsed: false,
        coverLetterVersion: '', answers: '' }
      await expectStatus(await edit({ ...fields, submission: { ...materials, at: null } }), 400)
      await expectStatus(await edit({ ...fields, submission: { ...materials, date: '2099-01-01', at: null } }), 422)
      await expectStatus(await edit({ ...fields, submission: { ...materials, date, at: null } }), 200)
      assert.equal(sql("select submitted_date || '|' || (submitted_at is null) from public.application where id = '" + id + "'"), date + '|true')
      const duplicate = await (await expectStatus(await track(), 409)).json()
      assert.equal(duplicate.id, id)
      assert.match(duplicate.error, /already submitted/)
      await expectStatus(await edit({ ...fields, expectedRevision: 2, stage: 'interview' }), 200)
      const detail = await (await expectStatus(await request(path, { session: cookie }), 200)).text()
      assert.match(detail, /time unknown/)
      assert.ok(detail.includes(date))
      assert.match(detail, /Interview/)
      assert.deepEqual(await getCounts(), before.map((count) => count + 1))
    })

    await t.test('structured profile CRUD, concurrent edit protection, immutable versions and restore', async () => {
      const skill = { id: randomUUID(), name: 'React', category: 'Frontend' }
      const evidence = { outcome: 'Reduced synthetic processing time by 30%', source: 'Synthetic benchmark' }
      const profile = {
        personal: { name: 'Synthetic Candidate', email: '', phone: '', location: '', summary: '' },
        skills: [skill],
        experiences: [{ id: randomUUID(), company: 'Synthetic Studio', title: 'Developer', period: '2023–2025',
          description: 'Built a test project', skillIds: [skill.id], evidence: [evidence] }],
        projects: [{ id: randomUUID(), name: 'Synthetic Project', description: '', skillIds: [skill.id], evidence: [evidence] }],
        education: [{ id: randomUUID(), institution: 'Synthetic University', qualification: 'BSc', period: '' }],
        preferences: { country: 'Canada', priorityLocation: 'Vancouver, British Columbia',
          roles: ['Full Stack Developer', 'Frontend / React Developer'], collectionTime: '09:00', timezone: 'Asia/Seoul' },
      }
      await expectStatus(await change({ kind: 'save', expectedRevision: 0,
        profile: { ...profile, skills: [] } }), 400)
      await expectStatus(await change({ kind: 'save', expectedRevision: 0, profile }), 200)
      const updated = { ...profile, personal: { ...profile.personal, name: 'Updated Synthetic Candidate' } }
      const competing = await Promise.all([change({ kind: 'save', expectedRevision: 1, profile: updated }),
        change({ kind: 'save', expectedRevision: 1, profile: updated })])
      assert.deepEqual(competing.map((response) => response.status).sort(), [200, 409])
      const first = await (await request('/api/profile?version=1', { session: cookie })).json()
      assert.deepEqual(first.profile.experiences, profile.experiences)
      assert.equal(first.profile.personal.name, profile.personal.name)
      assert.throws(() => sql("update profile_version set archived = true where revision = 1"), /append-only/)
      assert.throws(() => sql('delete from profile_version where revision = 1'), /append-only/)
      await expectStatus(await change({ kind: 'archive', expectedRevision: 2 }), 200)
      assert.equal((await (await request('/api/profile', { session: cookie })).json()).profile.archived, true)
      await expectStatus(await change({ kind: 'restore', expectedRevision: 3, revision: 1 }), 200)
      const restored = await (await request('/api/profile', { session: cookie })).json()
      assert.equal(restored.profile.restoredFrom, 1)
      assert.equal(restored.profile.personal.name, profile.personal.name)
      assert.deepEqual(restored.versions.map(({ revision }) => revision), [4, 3, 2, 1])
      assert.match(await (await request('/profile?version=1', { session: cookie })).text(), /Viewing version/)
    })

    await t.test('valid PDF is private; fake PDFs, oversized requests and unauthorized access fail', async () => {
      const pdf = await PDFDocument.create()
      pdf.addPage().drawText('Synthetic PDF only')
      bytes = await pdf.save()
      await expectStatus(await upload(Buffer.from('fake')), 415)
      await expectStatus(await upload(Buffer.from('%PDF-1.7\nnot actual objects\n%%EOF')), 415)
      await expectStatus(await upload(Buffer.alloc(5 * 1024 * 1024 + 1)), 413)
      const chunked = async function* () {
        for (let i = 0; i < 6; i++) yield Buffer.alloc(1024 * 1024)
      }
      await expectStatus(await request('/api/resumes', { method: 'POST', session: cookie, duplex: 'half',
        body: chunked(), headers: { 'Content-Type': 'application/pdf' } }), 413)
      await expectStatus(await upload(bytes, 'synthetic.pdf', ''), 401)
      resume = await (await expectStatus(await upload(bytes, '../경력.pdf'), 201)).json()
      assert.equal(resume.filename, '경력.pdf')
      assert.deepEqual(await readdir(uploads), [resume.id + '.pdf'])
      assert.deepEqual(new Uint8Array(await readFile(join(uploads, resume.id + '.pdf'))), bytes)
      const path = '/api/resumes/' + resume.id
      await expectStatus(await request(path), 401)
      await expectStatus(await request('/api/resumes/' + randomUUID(), { session: cookie }), 404)
      const downloaded = await expectStatus(await request(path, { session: cookie }), 200)
      assert.match(downloaded.headers.get('content-disposition'), /^attachment; filename=resume.pdf; filename\*=UTF-8''%/)
      assert.equal(downloaded.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), bytes)
      const html = await (await request('/', { session: cookie })).text()
      for (const content of ['Master Career Profile', 'Synthetic Studio', 'React', 'Vancouver', '경력.pdf', 'Last modified']) {
        assert.ok(html.includes(content), content)
      }
    })

    await t.test('a persisted non-owner session cannot list, download, or delete an existing resume', async () => {
      const path = '/api/resumes/' + resume.id
      const headers = { 'X-Owner-Id': sql('select user_id from owner') }
      sql("insert into auth_user (id, name, email) values ('resume-non-owner', 'Other', 'other@example.test')")
      try {
        // Retain the signed cookie but associate it with a non-owner in the disposable DB.
        assert.equal(sql("with reassigned as (update auth_session set user_id = 'resume-non-owner' where user_id = (select user_id from owner) returning 1) select count(*) from reassigned"), '1')
        await expectStatus(await request('/api/resumes', { session: cookie, headers }), 401)
        await expectStatus(await request(path, { session: cookie, headers }), 401)
        await expectStatus(await request(path, { method: 'DELETE', session: cookie, headers }), 401)
      } finally {
        sql("update auth_session set user_id = (select user_id from owner) where user_id = 'resume-non-owner'")
        sql("delete from auth_user where id = 'resume-non-owner'")
      }
      await expectStatus(await request(path, { session: cookie }), 200)
    })

    await t.test('profile, file, and session survive app and PostgreSQL restarts; deletion retries safely', async () => {
      await stop(app)
      postgres('pg_ctl', ['-D', data, '-l', join(temp, 'postgres.log'), '-m', 'fast', '-w', 'restart'])
      await startApp()
      const profile = await (await expectStatus(await request('/api/profile', { session: cookie }), 200)).json()
      assert.equal(profile.profile.revision, 4)
      const path = '/api/resumes/' + resume.id
      const response = await expectStatus(await request(path, { session: cookie }), 200)
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
      await rename(uploads, uploads + '-moved')
      // Point the original location at an unsuitable existing entry so deletion fails after the DB marker.
      await mkdir(uploads, { mode: 0o755 })
      await expectStatus(await request(path, { method: 'DELETE', session: cookie }), 500)
      await expectStatus(await request(path, { session: cookie }), 404)
      assert.equal((await (await request('/api/resumes', { session: cookie })).json())[0].deleting, true)
      await rm(uploads, { recursive: true })
      await rename(uploads + '-moved', uploads)
      await expectStatus(await request(path, { method: 'DELETE', session: cookie }), 200)
      assert.deepEqual(await readdir(uploads), [])
      assert.deepEqual(await (await request('/api/resumes', { session: cookie })).json(), [])
    })

    await t.test('logout revokes the session and cannot reopen registration', async () => {
      await expectStatus(await request('/api/auth/sign-out', { method: 'POST', session: cookie, json: {} }), 200)
      await expectStatus(await request('/api/profile', { session: cookie }), 401)
      await expectStatus(await request('/api/auth/sign-up/email', { method: 'POST', json: { email, password, name: 'Synthetic' } }), 404)
      assert.ok(!serverLog.includes(password) && !serverLog.includes(email) && !serverLog.includes('경력.pdf'))
    })
    await t.test('desktop and mobile complete the real browser workflow', async () => {
      sql('delete from public.auth_rate_limit')
      const browser = await chromium.launch()
      try {
        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
          const page = await browser.newPage({ viewport, isMobile: viewport.width === 390, hasTouch: viewport.width === 390 })
          try {
            await page.goto(origin)
            await page.getByLabel('Email', { exact: true }).fill(email)
            await page.getByLabel('Password', { exact: true }).fill(password)
            await page.getByRole('button', { name: 'Sign in', exact: true }).click()
            await page.getByRole('heading', { name: 'Today', exact: true }).waitFor()
            await page.getByRole('link', { name: 'Edit profile' }).click()
            await page.getByRole('heading', { name: 'Master Career Profile' }).waitFor()
            const name = 'Browser Candidate ' + viewport.width
            await page.getByLabel('Full name').fill(name)
            await page.getByRole('button', { name: 'Save profile' }).click()
            await page.getByText('Current version ' + (viewport.width === 1440 ? 5 : 6)).waitFor()
            await page.getByRole('link', { name: 'Today', exact: true }).click()
            await page.getByRole('heading', { name: 'Today', exact: true }).waitFor()
            const filename = 'browser-' + viewport.width + '.pdf'
            await page.getByLabel('PDF file').setInputFiles({
              name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes),
            })
            await page.getByRole('button', { name: 'Upload PDF' }).click()
            const row = page.getByRole('listitem').filter({ hasText: filename })
            await row.waitFor()
            const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('link', { name: 'Download' }).click()])
            assert.equal(download.suggestedFilename(), filename)
            assert.deepEqual(new Uint8Array(await readFile(await download.path())), bytes)
            await page.reload()
            await row.waitFor()
            assert.equal(await page.evaluate(() =>
              document.documentElement.scrollWidth <= document.documentElement.clientWidth), true)
            await page.getByRole('link', { name: 'Applications', exact: true }).click()
            await page.getByLabel('Company', { exact: true }).fill('Browser fixture')
            await page.getByLabel('Position', { exact: true }).fill('UI role ' + viewport.width)
            await page.getByLabel('Official posting URL').fill('https://example.test/jobs/' + viewport.width)
            await page.getByRole('button', { name: 'Add application' }).click()
            await page.getByRole('heading', { name: 'Browser fixture · UI role ' + viewport.width }).waitFor()
            await page.getByLabel('Next action').fill('Follow up after reviewing the posting')
            await page.getByRole('button', { name: 'Save application' }).click()
            await page.getByRole('status').getByText('Saved.').waitFor()
            await page.reload()
            assert.equal(await page.getByLabel('Next action').inputValue(), 'Follow up after reviewing the posting')
            await page.getByRole('combobox').selectOption('applied')
            await page.getByLabel('I submitted this application').check()
            await page.getByLabel('Actual submission date').fill('2025-01-02')
            await page.getByLabel('Resume filename').fill('synthetic-browser.pdf')
            await page.getByLabel('Resume version').fill('v1')
            assert.equal(await page.getByLabel('Actual submission time').inputValue(), '')
            await page.getByRole('button', { name: 'Save application' }).click()
            await page.getByText('2025-01-02 · time unknown', { exact: false }).waitFor()
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true)
            await page.getByRole('button', { name: 'Sign out' }).click()
            await page.getByRole('heading', { name: 'Sign in' }).waitFor()
          } finally {
            await page.close()
          }
        }
      } finally {
        await browser.close()
      }
    })
    await t.test('collector logs partial failures, retries safely, and fences concurrent deliveries', async () => {
      sql('create role jobflow_collector login; create role jobflow_web login;')
      postgres('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-U', 'jobflow_test', '-d', 'postgres',
        '-f', resolve('ops/neon/grants.sql')])
      assert.throws(() => sql('select email from public.auth_user', 'jobflow_collector'), /permission denied/)
      assert.throws(() => sql('select filename from public.resume', 'jobflow_collector'), /permission denied/)
      assert.throws(() => sql('update jobflow_collection.run set attempt = 123', 'jobflow_web'), /permission denied/)

      const connection = connectDatabase(env.DATABASE_URL.replace('jobflow_test@', 'jobflow_collector@'), 1)
      const boardConfig = '{"fixture":"Fixture Studio","other":"Other Studio"}'
      const newRevision = (description, board = 'fixture') => Response.json({
        jobs: [{
          id: 1, title: 'Full Stack Engineer', location: { name: 'Vancouver, BC' },
          absolute_url: 'https://example.test/' + board + '/1', content: '<p>' + description + '</p>',
        }], meta: { total: 1 },
      })
      try {
        const part = await collect(connection.db, { boards: boardConfig, trigger: 'manual', day: '2020-01-01',
          request: async (url) => url.includes('/other/') ? new Response(null, { status: 404 }) : newRevision('First JD'),
        })
        assert.equal(part, 'partial')
        assert.equal(sql("select status from jobflow_collection.attempt where day = '2020-01-01'"), 'partial')
        assert.equal(sql("select error from jobflow_collection.board_result where board = 'other'"), 'board_rejected')
        assert.equal(sql('select count(*) from jobflow_collection.job'), '1')
        const replay = await collect(connection.db, { boards: boardConfig, trigger: 'manual', day: '2020-01-01',
          request: async (url) => url.includes('/other/') ? newRevision('Other JD', 'other') : newRevision('Changed JD'),
        })
        assert.equal(replay, 'success')
        assert.equal(sql("select string_agg(status::text, ',' order by attempt) from jobflow_collection.attempt where day = '2020-01-01'"),
          'partial,success')
        assert.equal(sql('select count(*) from jobflow_collection.job'), '2')
        assert.equal(sql('select count(*) from jobflow_collection.job_snapshot'), '3')
        assert.equal(await collect(connection.db, { boards: boardConfig, trigger: 'manual', day: '2020-01-01',
          request: async () => { assert.fail('successful occurrence must not fetch again') } }), 'already_collected')

        const entered = Promise.withResolvers()
        const release = Promise.withResolvers()
        const scheduled = { boards: '{"fixture":"Fixture Studio"}', trigger: 'schedule' }
        const active = collect(connection.db, { ...scheduled,
          request: async () => { entered.resolve(); await release.promise; return newRevision('First JD') },
        })
        try {
          await Promise.race([entered.promise, active.then(() => assert.fail('expected scheduled request'))])
          assert.equal(await collect(connection.db, { ...scheduled,
            request: async () => { assert.fail('concurrent occurrence must not fetch') } }), 'busy')
        } finally {
          release.resolve()
          assert.equal(await active, 'success')
        }
        assert.equal(await collect(connection.db, { ...scheduled,
          request: async () => { assert.fail('duplicate schedule delivery must not fetch') } }), 'already_collected')
        assert.equal(sql("select string_agg(jd, ',' order by s.revision) from jobflow_collection.job_snapshot s join jobflow_collection.job j on j.id = s.job_id where j.board = 'fixture'"),
          'First JD,Changed JD,First JD')
        assert.throws(() => sql("update jobflow_collection.job_snapshot set jd = 'altered'"), /append-only/)
        assert.throws(() => sql("update jobflow_collection.job_snapshot set jd = 'altered'", 'jobflow_collector'), /permission denied/)

        assert.equal(await collect(connection.db, { ...scheduled, trigger: 'manual', day: '2020-01-02',
          request: async () => newRevision('First JD') }), 'success')
        assert.equal(sql('select count(*) from jobflow_collection.job_snapshot'), '4')
        sql("insert into jobflow_collection.run values ('2020-01-03', 1, 'running', now(), null, now() - interval '1 hour')")
        sql("insert into jobflow_collection.attempt (day, attempt, trigger, status, started_at) values ('2020-01-03', 1, 'schedule', 'running', now())")
        assert.equal(await collect(connection.db, { ...scheduled, trigger: 'manual', day: '2020-01-03',
          request: async () => newRevision('First JD') }), 'success')
        assert.equal(sql("select error from jobflow_collection.attempt where day = '2020-01-03' and attempt = 1"), 'lease_expired')
      } finally {
        await connection.pool.end()
      }
    })

    await t.test('provider-specific identities and board failures share safe replay and snapshots', async () => {
      const connection = connectDatabase(env.DATABASE_URL.replace('jobflow_test@', 'jobflow_collector@'), 1)
      const externalId = 'c0d9fcbe-3311-4c20-b9fa-000000000004'
      const scope = { boards: '', trigger: 'manual', day: '2020-01-04', additionalBoards: JSON.stringify([
        { provider: 'lever', token: 'shared', company: 'Lever Fixture' },
        { provider: 'ashby', token: 'shared', company: 'Ashby Fixture' },
      ]) }
      const fixture = (change, fail) => async (url) => {
        const endpoint = new URL(url)
        if (endpoint.hostname === 'api.lever.co') return Response.json([{
          id: externalId, text: 'Full Stack Engineer', categories: { location: 'Vancouver, BC' },
          descriptionPlain: change ? 'Updated JD' : 'Original JD',
          applyUrl: 'https://jobs.lever.co/shared/' + externalId + '/apply',
        }])
        assert.equal(endpoint.hostname, 'api.ashbyhq.com')
        if (fail) return new Response(null, { status: 404 })
        return Response.json({ jobs: [{
          title: 'Senior Full Stack Engineer', location: 'Remote Canada', isListed: true,
          descriptionPlain: 'Same external ID on another provider',
          jobUrl: 'https://jobs.ashbyhq.com/shared/' + externalId,
          applyUrl: 'https://jobs.ashbyhq.com/shared/' + externalId + '/application',
        }] })
      }
      try {
        assert.equal(await collect(connection.db, { ...scope, request: fixture(false, true) }), 'partial')
        assert.equal(sql("select error from jobflow_collection.board_result where board = 'ashby:shared'"), 'board_rejected')
        assert.equal(await collect(connection.db, { ...scope, request: fixture(true, false) }), 'success')
        assert.equal(sql("select count(*) from jobflow_collection.job where board = 'shared'"), '2')
        assert.equal(sql("select count(*) from jobflow_collection.job_snapshot s join jobflow_collection.job j on j.id=s.job_id where board = 'shared'"), '3')
        assert.equal(sql("select string_agg(board, ',' order by board) from jobflow_collection.board_result where day = '2020-01-04' and attempt = 2"),
          'ashby:shared,lever:shared')
        assert.equal(await collect(connection.db, { ...scope,
          request: async () => { assert.fail('successful occurrence must not fetch again') },
        }), 'already_collected')

        const measurements = []
        const registry = ['pilot-one', 'pilot-off', 'pilot-two'].map((token) => ({
          provider: 'lever', token, company: 'Pilot Fixture',
          careersUrl: 'https://jobs.lever.co/' + token, enabled: token !== 'pilot-off',
        }))
        const duplicateScope = {
          boards: '', trigger: 'manual', day: '2020-01-05', registry: JSON.stringify(registry),
        }
        const samePosting = async (url) => Response.json([{
          id: url.includes('/pilot-one/') ? externalId : 'c0d9fcbe-3311-4c20-b9fa-000000000005',
          text: 'Full Stack Engineer', categories: { location: 'Vancouver, BC' },
          descriptionPlain: 'Duplicate posting fixture',
          applyUrl: 'https://jobs.lever.co/pilot-one/' + externalId + '/apply?utm_source=fixture',
        }])
        assert.equal(await collect(connection.db, { ...duplicateScope, request: samePosting,
          onBoard: (measurement) => measurements.push(measurement),
        }), 'success')
        assert.deepEqual(measurements.map(({ listed, matched, added, duplicateUrls, unchanged }) =>
          [listed, matched, added, duplicateUrls, unchanged]), [[1, 1, 1, 0, 0], [1, 1, 0, 1, 0]])
        assert.deepEqual(measurements.map(({ board }) => board), ['pilot-one', 'pilot-two'])
        assert.ok(measurements.every(({ attempts, bytesRead }) => attempts === 1 && bytesRead > 0))
        assert.equal(sql("select count(*) from jobflow_collection.job where board in ('pilot-one','pilot-two')"), '1')
        assert.equal(await collect(connection.db, { ...duplicateScope, request: async () => {
          assert.fail('registry replay must not make any requests')
        } }), 'already_collected')
      } finally {
        await connection.pool.end()
      }
    })

    await t.test('large Greenhouse partial collection stores verified JDs without duplicates on replay', async () => {
      const connection = connectDatabase(env.DATABASE_URL.replace('jobflow_test@', 'jobflow_collector@'), 1)
      const postings = [1, 2, 3].map((id) => ({
        id, title: 'Full Stack Engineer', location: { name: 'Remote Canada' },
        absolute_url: 'https://example.test/large-fixture/' + id,
      }))
      const metrics = []
      const options = {
        boards: '{"large-fixture":"Large Fixture"}', trigger: 'manual', day: '2020-01-06',
        greenhouseListFirst: true, onBoard: (result) => metrics.push(result),
        request: async (url) => {
          if (url.endsWith('/jobs')) return Response.json({ jobs: postings, meta: { total: 3 } })
          if (url.endsWith('/2')) return new Response(null, { status: 404 })
          assert.ok(url.endsWith('/1'))
          return Response.json({ ...postings[0], content: 'React and Node.js.' })
        },
      }
      try {
        assert.equal(await collect(connection.db, options), 'partial')
        assert.equal(await collect(connection.db, options), 'partial')
        assert.deepEqual(metrics.map(({ status, added, details, unchanged }) => [status, added, details.unqueried, unchanged]),
          [['partial', 1, 1, 0], ['partial', 0, 1, 1]])
        assert.equal(sql("select count(*) from jobflow_collection.job where board = 'large-fixture'"), '1')
        assert.equal(sql("select count(*) from jobflow_collection.job_snapshot s join jobflow_collection.job j on j.id=s.job_id where j.board = 'large-fixture'"), '1')
        assert.equal(sql("select count(*) from jobflow_collection.board_result where board = 'large-fixture' and status = 'partial' and matched = 1"), '2')

        const firstRunner = join(temp, 'runner-one')
        const secondRunner = join(temp, 'runner-two')
        await mkdir(firstRunner)
        await mkdir(secondRunner)
        const firstCheckpoint = join(firstRunner, 'greenhouse-progress.json')
        const secondCheckpoint = join(secondRunner, 'greenhouse-progress.json')
        const resumeJobs = postings.map((job) => ({
          ...job, absolute_url: 'https://example.test/resume-fixture/' + job.id, updated_at: '2026-12-16T00:00:00Z',
        }))
        const calls = []
        const resumable = {
          ...options, boards: '{"resume-fixture":"Resume Fixture"}', day: '2020-01-07',
          request: async (url) => {
            if (url.endsWith('/jobs')) return Response.json({ jobs: resumeJobs, meta: { total: 3 } })
            const id = Number(url.split('/').at(-1))
            calls.push(id)
            return Response.json({ ...resumeJobs.find((job) => job.id === id), content: 'React and Node.js.' })
          },
        }
        assert.equal(await collect(connection.db, {
          ...resumable, greenhouseProgress: greenhouseProgressFile(firstCheckpoint, 'collector'),
        }), 'partial')
        await copyFile(firstCheckpoint, secondCheckpoint)
        await rm(firstRunner, { recursive: true })
        const resumed = { ...resumable, greenhouseProgress: greenhouseProgressFile(secondCheckpoint, 'collector') }
        assert.equal(await collect(connection.db, resumed), 'success')
        assert.equal(await collect(connection.db, resumed), 'already_collected')
        assert.deepEqual(calls, [1, 2, 3])
        assert.equal(sql("select count(*) from jobflow_collection.job where board = 'resume-fixture'"), '3')
      } finally {
        await connection.pool.end()
      }
    })

    await t.test('restricted web role serves protected collected jobs and keeps PDF unavailable', async () => {
      await stop(app)
      await startApp({ DATABASE_URL: env.DATABASE_URL.replace('jobflow_test@', 'jobflow_web@'), JOBFLOW_DISABLE_PDF: '1' })
      const id = sql("select id from jobflow_collection.job where board = 'fixture'")
      const path = '/jobs/' + id
      for (const route of ['/', path]) {
        assert.equal((await expectStatus(await request(route), 307)).headers.get('location'), '/login')
      }
      const health = await expectStatus(await request('/api/health'), 200)
      assert.deepEqual(await health.json(), { status: 'ok' })
      const login = await expectStatus(await signIn(email), 200)
      const session = login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
      assert.match(await (await expectStatus(await request('/', { session }), 200)).text(), /Fixture Studio/)
      assert.match(await (await expectStatus(await request(path, { session }), 200)).text(), /First JD/)
      const tracking = await (await expectStatus(await request('/api/applications', {
        method: 'POST', session, json: { kind: 'collected', jobId: id },
      }), 201)).json()
      assert.match((await (await expectStatus(await request(path, { session }), 200)).text()).replaceAll(/<!--.*?-->/g, ''), /Application · Preparing/)
      await expectStatus(await request('/api/applications/' + tracking.id, { method: 'POST', session,
        json: { expectedRevision: 1, stage: 'on_hold', nextAction: '', followUpOn: '', notes: '' } }), 200)
      assert.throws(() => sql('select * from public.application', 'jobflow_collector'), /permission denied/)
      assert.throws(() => sql('select * from public.application_event', 'jobflow_collector'), /permission denied/)
      assert.throws(() => sql("update public.application_event set stage = 'applied'", 'jobflow_web'), /permission denied/)
      assert.match(await (await expectStatus(await request('/', { session }), 200)).text(), /PDF storage is unavailable/)
      sql("insert into jobflow_collection.job_snapshot " +
        "select s.job_id,s.revision+1,s.digest,'Full Stack React Engineer',s.company,s.location,s.url,s.jd,s.priority,now() " +
        "from jobflow_collection.job_snapshot s join jobflow_collection.job j on j.id=s.job_id and j.revision=s.revision " +
        "where j.id='" + id + "'")
      sql("update jobflow_collection.job set revision=revision+1 where id='" + id + "'")
      const endpoint = '/api/jobs/' + id + '/match'
      const version = await (await request('/api/profile', { session })).json()
      const jobRevision = Number(sql("select revision from jobflow_collection.job where board = 'fixture'"))
      const revisions = { jobRevision, profileRevision: version.profile.revision }
      const analyze = (input = revisions) => request(endpoint, { method: 'POST', session, json: input })
      await expectStatus(await request(endpoint, { method: 'POST', json: revisions }), 401)
      await expectStatus(await analyze({ ...revisions, profileRevision: 999 }), 409)
      await expectStatus(await analyze(), 200)
      await expectStatus(await analyze(), 200)
      assert.equal(sql('select count(*) from public.job_match'), '1')
      assert.throws(() => sql('select * from public.job_match', 'jobflow_collector'), /permission denied/)
      assert.throws(() => sql('update public.job_match set rule_version = 2', 'jobflow_web'), /permission denied/)
      const matchPage = await (await request(path, { session })).text()
      assert.match(matchPage, /Career match/)
      assert.match(matchPage, /Work authorization.*Needs confirmation/)
      assert.match(matchPage, /Visa sponsorship.*Needs confirmation/)
      assert.match(matchPage, /self-reported answers/)
      assert.doesNotMatch(matchPage, /Stale analysis/)
      const resumePage = path + '/resume'
      const resumeApi = '/api/jobs/' + id + '/resume'
      const action = (data, currentSession = session) => request(resumeApi, { method: 'POST', session: currentSession, json: data })
      const masterApi = '/api/master-resumes'
      const masterPdf = await syntheticMasterPdf()
      const docx = syntheticDocx()
      const register = (pdf = masterPdf, companion, currentSession = session) => {
        const body = new FormData()
        body.set('pdf', new Blob([pdf], { type: 'application/pdf' }), 'synthetic.pdf')
        if (companion) body.set('docx', new Blob([companion]), 'synthetic.docx')
        return request(masterApi, { method: 'POST', session: currentSession, body })
      }
      const initialAssets = Number(sql('select count(*) from public.resume_asset'))
      await expectStatus(await register(masterPdf, docx, null), 401)
      await expectStatus(await register(Buffer.from('%PDF-1.7\n%%EOF')), 415)
      await expectStatus(await register(masterPdf, Buffer.from([1])), 415)
      await expectStatus(await register(Buffer.alloc(2 * 1024 * 1024 + 1)), 413)
      await expectStatus(await register(await syntheticMasterPdf({ pages: 2 })), 422)
      assert.equal(Number(sql('select count(*) from public.resume_asset')), initialAssets)
      const { revision: masterRevision } = await (await expectStatus(await register(masterPdf, docx), 201)).json()
      const masterPath = masterApi + '/' + masterRevision
      const sha = createHash('sha256').update(masterPdf).digest('hex')
      assert.equal(sql("select digest from public.resume_asset where format='pdf'"), sha)
      assert.equal(sql("select count(*) from public.resume_asset where substring(ciphertext for 4) = convert_to('%PDF','UTF8')"), '0')
      assert.throws(() => sql('select ciphertext from public.resume_asset', 'jobflow_collector'), /permission denied/)
      await expectStatus(await request(masterPath + '/pdf'), 401)
      const downloadMaster = await expectStatus(await request(masterPath + '/pdf', { session }), 200)
      assert.equal(downloadMaster.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(Buffer.from(await downloadMaster.arrayBuffer()), Buffer.from(masterPdf))
      assert.deepEqual(Buffer.from(await (await expectStatus(await request(masterPath + '/docx', { session }), 200)).arrayBuffer()), docx)
      sql("update public.resume_asset set ciphertext=set_byte(ciphertext,0,get_byte(ciphertext,0)#1) where digest='" + sha + "'")
      try {
        await expectStatus(await request(masterPath + '/pdf', { session }), 422)
      } finally {
        sql("update public.resume_asset set ciphertext=set_byte(ciphertext,0,get_byte(ciphertext,0)#1) where digest='" + sha + "'")
      }
      const quotaDigest = 'f'.repeat(64)
      sql("insert into public.resume_asset (owner_id,id,format,size,digest,ciphertext) " +
        "select user_id,gen_random_uuid(),'pdf',size,'" + quotaDigest + "',decode(repeat('00',size+28),'hex') " +
        "from public.owner cross join (select 2097152 as size from generate_series(1,12) union all select 1048576) q")
      try {
        await expectStatus(await register(), 413)
        assert.equal(sql('select count(*) from public.master_resume'), '1')
      } finally {
        sql("delete from public.resume_asset where digest='" + quotaDigest + "'")
      }
      assert.match(await (await expectStatus(await request('/master-resume', { session }), 200)).text(), /Master Resume/)
      const generate = { action: 'generate', expected: 0, masterRevision, ...revisions }
      assert.equal((await expectStatus(await request(resumePage), 307)).headers.get('location'), '/login')
      await expectStatus(await action(generate, null), 401)
      await expectStatus(await action({ ...generate, jobRevision: 999 }), 409)
      const parallel = await Promise.all([action(generate), action(generate)])
      assert.deepEqual(parallel.map((response) => response.status).sort(), [201, 409])
      const draft = await (await expectStatus(await request(resumePage, { session }), 200)).text()
      for (const content of ['Review changes', 'Original', 'Proposed', 'Lead with the existing sentence', 'Profile']) assert.ok(draft.includes(content), content)
      await expectStatus(await request(resumeApi + '/1', { session }), 404)
      await expectStatus(await action({ action: 'review', expected: 1, accepted: ['skills'] }), 400)
      await expectStatus(await action({ action: 'approve', expected: 1 }), 409)
      await expectStatus(await action({ action: 'review', expected: 1, accepted: [] }), 201)
      await expectStatus(await action({ action: 'approve', expected: 2 }), 201)
      const unchanged = await expectStatus(await request(resumeApi + '/3', { session }), 200)
      assert.equal(unchanged.headers.get('content-disposition'), 'attachment; filename="resume.pdf"')
      assert.deepEqual(Buffer.from(await unchanged.arrayBuffer()), Buffer.from(masterPdf))
      assert.equal(Number(sql('select count(*) from public.resume_asset')), initialAssets + 2)
      await expectStatus(await action({ ...generate, expected: 3 }), 201)

      const browser = await chromium.launch()
      try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
        await context.addCookies(session.split('; ').map((pair) => {
          const delimiter = pair.indexOf('=')
          return { name: pair.slice(0, delimiter), value: pair.slice(delimiter + 1), url: origin }
        }))
        const page = await context.newPage()
        await page.goto(origin + resumePage + '?version=4')
        await page.getByRole('heading', { name: 'Review changes' }).waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true)
        await page.getByRole('checkbox', { name: 'Accept this change' }).check()
        await page.getByRole('button', { name: 'Save review' }).click()
        await page.getByRole('button', { name: 'Upload and approve final PDF' }).waitFor({ timeout: 10000 })
      } finally {
        await browser.close()
      }
      const final = (pdf) => request(resumeApi + '/5', { method: 'POST', session, body: Buffer.from(pdf),
        headers: { 'Content-Type': 'application/pdf' } })
      await expectStatus(await action({ action: 'approve', expected: 5 }), 409)
      await expectStatus(await final(masterPdf), 422)
      await expectStatus(await final(await syntheticMasterPdf({ tailored: true, link: 'https://changed.example.test/' })), 422)
      await expectStatus(await final(await syntheticMasterPdf({ tailored: true, extra: 'Invented score 100%' })), 422)
      assert.equal(Number(sql('select count(*) from public.resume_asset')), initialAssets + 2)
      const finalPdf = await syntheticMasterPdf({ tailored: true })
      await expectStatus(await final(finalPdf), 201)
      const approved = await expectStatus(await request(resumeApi + '/6', { session }), 200)
      assert.equal(approved.headers.get('cache-control'), 'private, no-store')
      const approvedBytes = Buffer.from(await approved.arrayBuffer())
      assert.deepEqual(approvedBytes, Buffer.from(finalPdf))
      const approvedPage = (await PDFDocument.load(approvedBytes)).getPage(0)
      assert.equal(approvedPage.node.Annots().size(), 1)
      await expectStatus(await request(resumeApi + '/6'), 401)
      sql("insert into auth_user (id, name, email) values ('draft-non-owner', 'Other', 'draft-other@example.test')")
      try {
        sql("update auth_session set user_id = 'draft-non-owner' where user_id = (select user_id from owner)")
        await expectStatus(await request(resumeApi + '/6', { session }), 401)
        await expectStatus(await request(masterPath + '/pdf', { session }), 401)
      } finally {
        sql("update auth_session set user_id = (select user_id from owner) where user_id = 'draft-non-owner'")
        sql("delete from auth_user where id = 'draft-non-owner'")
      }
      assert.throws(() => sql('update public.resume_revision set approved = true', 'jobflow_web'), /permission denied/)
      assert.throws(() => sql('select changes from public.resume_revision', 'jobflow_collector'), /permission denied/)
      await expectStatus(await request(masterPath + '/pdf', { method: 'DELETE', session }), 409)
      const { revision: nextMaster } = await (await expectStatus(await register(), 201)).json()
      assert.match(await (await request(resumePage + '?version=6', { session })).text(), /Approved · Stale/)
      await expectStatus(await request(resumeApi + '/6', { session }), 200)
      await expectStatus(await request(masterApi + '/' + nextMaster + '/pdf', { method: 'DELETE', session }), 204)
      assert.equal(Number(sql('select count(*) from public.resume_asset')), initialAssets + 3)

      await expectStatus(await request('/api/profile', { method: 'POST', session,
        json: { kind: 'save', expectedRevision: revisions.profileRevision, profile: version.profile } }), 200)
      assert.match(await (await request(path, { session })).text(), /Stale analysis/)
      assert.match(await (await request(resumePage + '?version=6', { session })).text(), /Approved · Stale/)
      await expectStatus(await analyze(), 409)
      await expectStatus(await analyze({ ...revisions, profileRevision: revisions.profileRevision + 1 }), 200)
      assert.doesNotMatch(await (await request(path, { session })).text(), /Stale analysis/)
      await expectStatus(await action({ ...generate, expected: 6, profileRevision: revisions.profileRevision + 1 }), 201)
      sql("insert into jobflow_collection.job_snapshot " +
        "select job_id, revision + 1, digest, title, company, location, url, jd || ' Changed fixture.', priority, now() " +
        "from jobflow_collection.job_snapshot where job_id = '" + id + "' and revision = " + jobRevision)
      sql("update jobflow_collection.job set revision = revision + 1 where id = '" + id + "'")
      assert.match(await (await request(path, { session })).text(), /Stale analysis/)
      assert.equal(sql('select count(*) from public.job_match'), '2')
      assert.match(await (await request(resumePage, { session })).text(), /Draft · Stale/)
      await expectStatus(await action({ action: 'review', expected: 7, accepted: [] }), 409)
      await expectStatus(await request('/api/resumes', { session }), 404)
      await expectStatus(await upload(bytes, 'disabled.pdf', session), 404)
      await expectStatus(await request('/api/resumes/' + randomUUID(), { session }), 404)
      await expectStatus(await request('/api/auth/sign-out', { method: 'POST', session, json: {} }), 200)
    })

    await t.test('database authentication throttle persists across application restarts', async () => {
      sql('delete from public.auth_rate_limit')
      for (let attempt = 0; attempt < 3; attempt++) {
        await expectStatus(await signIn('unknown@example.test'), 401)
      }
      await stop(app)
      await startApp({ DATABASE_URL: env.DATABASE_URL.replace('jobflow_test@', 'jobflow_web@'), JOBFLOW_DISABLE_PDF: '1' })
      await expectStatus(await signIn('unknown@example.test'), 429)
    })

    await t.test('Preview fails closed even when configured with a working database URL', async () => {
      await stop(app)
      const before = sql('select count(*) from public.auth_session')
      await startApp({ VERCEL: '1', VERCEL_ENV: 'preview' })
      await expectStatus(await request('/api/health'), 503)
      await expectStatus(await signIn(email), 503)
      assert.equal((await expectStatus(await request('/'), 307)).headers.get('location'), '/login')
      assert.match(await (await request('/login')).text(), /Sign-in is disabled/)
      assert.equal(sql('select count(*) from public.auth_session'), before)
    })
  } finally {
    await stop(app)
    if (pgStarted) postgres('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'])
    await rm(temp, { recursive: true, force: true })
  }
})
