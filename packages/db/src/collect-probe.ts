import { postingIdentity } from '@jobflow/core/applications'
import { postingSignals } from '@jobflow/core/posting'
import { adapters, approvedSources, readBoardRegistry } from './sources.ts'

// Fetch the same bounded public endpoints as the collector, without opening a database connection.
async function run() {
  const greenhouse = process.env.JOBFLOW_GREENHOUSE_BOARDS ?? ''
  const additional = process.env.JOBFLOW_ADDITIONAL_BOARDS
  const registry = greenhouse || additional ? undefined : readBoardRegistry()
  const boards = approvedSources(greenhouse, additional, registry)
  const seen = new Set<string>()
  for (const { provider, token, company } of boards) {
    const started = performance.now()
    const result = await adapters[provider](token)
    const common = { provider, token, company, attempts: result.attempts, bytesRead: result.bytesRead,
      elapsedMs: Math.round(performance.now() - started) }
    if ('error' in result) {
      console.log(JSON.stringify({ ...common, status: 'failed', reason: result.error }))
      process.exitCode = 1
      continue
    }
    let duplicates = 0
    let authorizationRequired = 0
    let canadaResidenceRequired = 0
    for (const posting of result.jobs) {
      const key = postingIdentity(posting.url)
      if (seen.has(key)) {
        duplicates++
        continue
      }
      seen.add(key)
      if (postingSignals(posting.title, posting.jd).workAuthorization === 'required') authorizationRequired++
      if (/\bmust (?:currently )?(?:reside|live|be based|be located) in Canada\b/i.test(posting.jd)) canadaResidenceRequired++
    }
    console.log(JSON.stringify({ ...common, status: 'success', listed: result.listed, matchesWithJd: result.jobs.length,
      duplicates, unique: result.jobs.length - duplicates, authorizationRequired, canadaResidenceRequired }))
  }
}

try { await run() }
catch {
  console.error('Board probe failed. Check the approved public board configuration.')
  process.exitCode = 1
}
