import { greenhousePayload, greenhousePosting, normalizeGreenhouse } from '@jobflow/core/greenhouse'
import { matchPosting, plainText, postingUrl, type NormalizedJob } from '@jobflow/core/posting'
import { boardBudget, maxBoardAttempts, requestBoardJson, type BoardResult, type Failure } from './board-http.ts'

export const validGreenhouseBoard = (token: string) => /^[a-z][a-z0-9_-]{0,79}$/.test(token)
export type GreenhouseProgress = Map<number, { version: string; failures: number }>

export function approvedBoards(value: string | undefined) {
  const invalid = () => new Error('Set one to five approved Greenhouse board tokens and company names.')
  let input: unknown
  try { input = JSON.parse(value ?? '') } catch { throw invalid() }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
  const entries = Object.entries(input)
  if (!entries.length || entries.length > 5) throw invalid()
  return entries.map(([token, name]) => {
    if (!validGreenhouseBoard(token) || typeof name !== 'string' ||
        !name.trim() || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) throw invalid()
    return { token, company: name.trim() }
  })
}

export async function fetchGreenhouseBoard(board: string, request = fetch,
  pause?: (ms: number) => Promise<void>, listFirst = false, progress?: GreenhouseProgress): Promise<BoardResult> {
  if (!validGreenhouseBoard(board)) throw new Error('Invalid board token.')
  const budget = boardBudget()
  const url = 'https://boards-api.greenhouse.io/v1/boards/' + encodeURIComponent(board) + '/jobs'
  const response = await requestBoardJson(url + (listFirst ? '' : '?content=true'), budget, request, pause)
  const measurement = () => ({ board, attempts: budget.attempts, bytesRead: budget.bytesRead })
  if ('error' in response) return { ...measurement(), error: response.error }
  const payload = greenhousePayload.safeParse(response.data)
  if (!payload.success || payload.data.meta.total !== payload.data.jobs.length ||
      new Set(payload.data.jobs.map(({ id }) => id)).size !== payload.data.jobs.length) {
    return { ...measurement(), error: 'invalid_response' }
  }
  const { jobs: postings } = payload.data
  const listed = postings.length
  if (!listFirst) {
    return { ...measurement(), listed, jobs: postings.map(normalizeGreenhouse).filter((job) => job !== null) }
  }

  const fallbackDate = new Date().toISOString().slice(0, 10)
  const candidates = postings.flatMap((posting) => {
    const priority = candidatePriority(posting.title, posting.location.name)
    if (priority === null || !postingUrl(posting.absolute_url)) return []
    const { id } = posting
    const version = posting.updated_at?.trim() || fallbackDate
    const previous = progress?.get(id)
    return [{ id, priority, version, failures: previous?.version === version ? previous.failures : undefined }]
  })
  // Filter by identity and source revision rather than slicing at a list position.
  const pending = candidates.filter(({ failures }) => failures !== 0)
    .sort((a, b) => (a.failures ?? 0) - (b.failures ?? 0) || a.priority - b.priority || a.id - b.id)
  if (progress) {
    const active = new Set(candidates.map(({ id }) => id))
    for (const id of progress.keys()) if (!active.has(id)) progress.delete(id)
  }
  const jobs: NormalizedJob[] = []
  let jdFetched = 0
  let detailFailures = 0
  let error: Failure | undefined
  for (const { id, version, failures } of pending) {
    if (budget.attempts >= maxBoardAttempts || budget.bytes === 0) break
    const detail = await requestBoardJson(url + '/' + id, budget, request, pause)
    const parsed = 'data' in detail ? greenhousePosting.safeParse(detail.data) : null
    if (!parsed?.success || parsed.data.id !== id || !plainText(parsed.data.content ?? '')) {
      detailFailures++
      progress?.set(id, { version, failures: (failures ?? 0) + 1 })
      error ??= 'error' in detail ? detail.error : 'invalid_response'
      if ('error' in detail && detail.error === 'rate_limit') break
      continue
    }
    jdFetched++
    progress?.set(id, { version, failures: 0 })
    const job = normalizeGreenhouse(parsed.data)
    if (job) jobs.push(job)
  }
  const unqueried = pending.length - jdFetched - detailFailures
  const alreadyFetched = candidates.length - pending.length
  const details = { candidates: candidates.length, jdFetched, detailFailures, unqueried,
    ...(progress ? { alreadyFetched } : {}) }
  if (unqueried > 0) error ??= 'request_budget'
  const result = { ...measurement(), listed, details }
  return error && jdFetched + alreadyFetched === 0 ? { ...result, error } : { ...result, jobs, ...(error ? { error } : {}) }
}

function candidatePriority(title: string, location: string) {
  if (/\b(?:analytics?|manager|director|intern)\b/i.test(title)) return null
  const regions = location.split(/[;|]/).flatMap((part) => {
    if (/\b(?:WA|Washington|United States|USA|US-only)\b/i.test(part)) return []
    const region = matchPosting(title, part)
    return region === null ? [] : [region < 2 || /\bremote\b/i.test(part) ? region : 3]
  })
  if (regions.length === 0) return null
  const roleRank = /\b(?:staff|principal|distinguished)\b/i.test(title) ? 2
    : /\b(?:front[\s–-]*end|full[\s–-]*stack)\b/i.test(title) ? 0 : 1
  return Math.min(...regions) * 10 + roleRank
}
