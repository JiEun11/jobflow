import { greenhousePayload, normalizeGreenhouse } from '@jobflow/core/greenhouse'
import { boardBudget, requestBoardJson, type BoardResult } from './board-http.ts'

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
  pause?: (ms: number) => Promise<void>): Promise<BoardResult> {
  if (!validGreenhouseBoard(board)) throw new Error('Invalid board token.')
  const budget = boardBudget()
  const url = 'https://boards-api.greenhouse.io/v1/boards/' + encodeURIComponent(board) + '/jobs?content=true'
  const response = await requestBoardJson(url, budget, request, pause)
  const result = { board, attempts: budget.attempts, bytesRead: budget.bytesRead }
  if ('error' in response) return { ...result, error: response.error }
  const payload = greenhousePayload.safeParse(response.data)
  if (!payload.success || payload.data.meta.total !== payload.data.jobs.length ||
      new Set(payload.data.jobs.map(({ id }) => id)).size !== payload.data.jobs.length) {
    return { ...result, error: 'invalid_response' }
  }
  return { ...result, listed: payload.data.jobs.length, jobs: payload.data.jobs.map(normalizeGreenhouse).filter((job) => job !== null) }
}
