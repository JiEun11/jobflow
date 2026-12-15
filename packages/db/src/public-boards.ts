import type { NormalizedJob } from '@jobflow/core/posting'
import { ashbyPayload, ashbyPostingId, leverPayload, normalizeAshby, normalizeLever } from '@jobflow/core/public-postings'
import { boardBudget, requestBoardJson, type BoardResult } from './board-http.ts'

const leverToken = /^[a-z][a-z0-9_-]{0,79}$/
const ashbyToken = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/

export function validPublicBoard(provider: 'lever' | 'ashby', board: string) {
  return board.length <= 80 && (provider === 'lever' ? leverToken : ashbyToken).test(board)
}

export async function fetchLeverBoard(board: string, request = fetch, pause?: (ms: number) => Promise<void>): Promise<BoardResult> {
  if (!validPublicBoard('lever', board)) throw new Error('Invalid board token.')
  const budget = boardBudget()
  const jobs: NormalizedJob[] = []
  const seen = new Set<string>()
  const limit = 100
  for (let skip = 0; ; skip += limit) {
    const url = 'https://api.lever.co/v0/postings/' + board + '?mode=json&limit=' + limit + '&skip=' + skip
    const response = await requestBoardJson(url, budget, request, pause)
    const result = { board, attempts: budget.attempts, bytesRead: budget.bytesRead }
    if ('error' in response) return { ...result, error: response.error }
    const payload = leverPayload.safeParse(response.data)
    if (!payload.success) return { ...result, error: 'invalid_response' }
    for (const raw of payload.data) {
      const id = raw.id.toLowerCase()
      if (seen.has(id)) return { ...result, error: 'invalid_response' }
      seen.add(id)
      const posting = normalizeLever(raw)
      if (posting) jobs.push(posting)
    }
    if (payload.data.length < limit) return { ...result, jobs, listed: seen.size }
  }
}

export async function fetchAshbyBoard(board: string, request = fetch, pause?: (ms: number) => Promise<void>): Promise<BoardResult> {
  if (!validPublicBoard('ashby', board)) throw new Error('Invalid board token.')
  const budget = boardBudget()
  const response = await requestBoardJson('https://api.ashbyhq.com/posting-api/job-board/' + board, budget, request, pause)
  const result = { board, attempts: budget.attempts, bytesRead: budget.bytesRead }
  if ('error' in response) return { ...result, error: response.error }
  const payload = ashbyPayload.safeParse(response.data)
  if (!payload.success) return { ...result, error: 'invalid_response' }
  const jobs: NormalizedJob[] = []
  const seen = new Set<string>()
  for (const raw of payload.data.jobs) {
    if (!raw.isListed) continue
    const id = ashbyPostingId(raw.jobUrl, board)
    if (!id || seen.has(id)) return { ...result, error: 'invalid_response' }
    seen.add(id)
    const posting = normalizeAshby(raw, id)
    if (posting) jobs.push(posting)
  }
  return { ...result, jobs, listed: seen.size }
}
