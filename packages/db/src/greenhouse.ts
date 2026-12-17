import { greenhousePayload, greenhousePosting, normalizeGreenhouse } from '@jobflow/core/greenhouse'
import { matchPosting, plainText, postingUrl, type NormalizedJob } from '@jobflow/core/posting'
import { boardBudget, maxBoardAttempts, requestBoardJson, type BoardResult, type Failure } from './board-http.ts'

export const validGreenhouseBoard = (token: string) => /^[a-z][a-z0-9_-]{0,79}$/.test(token)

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
  pause?: (ms: number) => Promise<void>, listFirst = false): Promise<BoardResult> {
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

  const candidates = postings.flatMap((posting) => {
    const priority = candidatePriority(posting.title, posting.location.name)
    return priority === null || !postingUrl(posting.absolute_url) ? [] : [{ id: posting.id, priority }]
  }).sort((a, b) => a.priority - b.priority)
  const jobs: NormalizedJob[] = []
  let jdFetched = 0
  let detailFailures = 0
  let error: Failure | undefined
  for (const { id } of candidates) {
    if (budget.attempts >= maxBoardAttempts || budget.bytes === 0) break
    const detail = await requestBoardJson(url + '/' + id, budget, request, pause)
    const parsed = 'data' in detail ? greenhousePosting.safeParse(detail.data) : null
    if (!parsed?.success || parsed.data.id !== id || !plainText(parsed.data.content ?? '')) {
      detailFailures++
      error ??= 'error' in detail ? detail.error : 'invalid_response'
      if ('error' in detail && detail.error === 'rate_limit') break
      continue
    }
    jdFetched++
    const job = normalizeGreenhouse(parsed.data)
    if (job) jobs.push(job)
  }
  const unqueried = candidates.length - jdFetched - detailFailures
  const details = { candidates: candidates.length, jdFetched, detailFailures, unqueried }
  if (unqueried > 0) error ??= 'request_budget'
  const result = { ...measurement(), listed, details }
  return error && jdFetched === 0 ? { ...result, error } : { ...result, jobs, ...(error ? { error } : {}) }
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
