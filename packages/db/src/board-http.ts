import type { NormalizedJob } from '@jobflow/core/posting'

export const maxBoardBytes = 2 * 1024 * 1024
export const maxBoardAttempts = 3
const timeout = 10_000
const maxRetryWait = 10_000

export type Failure = 'timeout' | 'network' | 'rate_limit' | 'provider_error' | 'invalid_response' | 'board_rejected' | 'request_budget'
export type DetailCoverage = { candidates: number; jdFetched: number; detailFailures: number; unqueried: number; alreadyFetched?: number }
export type BoardResult = { board: string; attempts: number; bytesRead: number; details?: DetailCoverage; error?: Failure } & (
  { jobs: NormalizedJob[]; listed: number } | { error: Failure; listed?: number }
)

export function boardStatus(result: BoardResult) {
  if (!('jobs' in result)) return 'failed'
  return result.error ? 'partial' : 'success'
}

type RequestBudget = { attempts: number; bytes: number; bytesRead: number }
export const boardBudget = (): RequestBudget => ({ attempts: 0, bytes: maxBoardBytes, bytesRead: 0 })
const pauseRequest = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

async function readPayload(response: Response, budget: RequestBudget) {
  if (!response.body) return null
  if (Number(response.headers.get('content-length')) > budget.bytes) {
    void response.body.cancel().catch(() => {})
    return null
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      budget.bytesRead += value.byteLength
      if (value.byteLength > budget.bytes) {
        budget.bytes = 0
        void reader.cancel().catch(() => {})
        return null
      }
      budget.bytes -= value.byteLength
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  try { return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown } }
  catch { return null }
}

function retryDelay(value: string | null, attempt: number) {
  if (value === null) return 250 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250)
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(delay) ? Math.max(delay, 0) : 250 * 2 ** (attempt - 1)
}

export async function requestBoardJson(url: string, budget: RequestBudget, request = fetch,
  pause = pauseRequest): Promise<{ data: unknown } | { error: Failure }> {
  while (budget.attempts < maxBoardAttempts && budget.bytes > 0) {
    budget.attempts++
    const signal = AbortSignal.timeout(timeout)
    let error: Failure
    let delay: string | null = null
    try {
      const response = await request(url, { signal, redirect: 'error', headers: { Accept: 'application/json' } })
      if (response.ok) return await readPayload(response, budget) ?? { error: 'invalid_response' }
      void response.body?.cancel().catch(() => {})
      if (response.status !== 429 && response.status < 500) return { error: 'board_rejected' }
      error = response.status === 429 ? 'rate_limit' : 'provider_error'
      delay = response.headers.get('retry-after')
    } catch {
      error = signal.aborted ? 'timeout' : 'network'
    }
    const wait = retryDelay(delay, budget.attempts)
    if (budget.attempts === maxBoardAttempts || budget.bytes === 0 || wait > maxRetryWait) return { error }
    await pause(wait)
  }
  return { error: 'request_budget' }
}
