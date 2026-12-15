import { approvedBoards, fetchGreenhouseBoard } from './greenhouse.ts'
import { fetchAshbyBoard, fetchLeverBoard, validPublicBoard } from './public-boards.ts'

export const adapters = { greenhouse: fetchGreenhouseBoard, lever: fetchLeverBoard, ashby: fetchAshbyBoard }

export const maxPilotBoards = 8

type Source = { provider: keyof typeof adapters; token: string; company: string }

export function approvedSources(legacy: string, additional?: string): Source[] {
  const sources: Source[] = legacy ? approvedBoards(legacy).map((board) => ({ ...board, provider: 'greenhouse' })) : []
  if (additional) {
    const invalid = () => new Error('Invalid approved Lever or Ashby board configuration.')
    let input: unknown
    try { input = JSON.parse(additional) } catch { throw invalid() }
    if (!Array.isArray(input) || input.length > maxPilotBoards) throw invalid()
    for (const entry of input) {
      if (!entry || typeof entry !== 'object' || !['lever', 'ashby'].includes(entry.provider) ||
          typeof entry.token !== 'string' || !validPublicBoard(entry.provider, entry.token) ||
          typeof entry.company !== 'string' || !entry.company.trim() || entry.company.length > 120 ||
          /[\u0000-\u001f\u007f]/.test(entry.company)) throw invalid()
      sources.push({ provider: entry.provider, token: entry.token, company: entry.company.trim() })
    }
  }
  if (!sources.length || sources.length > maxPilotBoards ||
      new Set(sources.map(({ provider, token }) => provider + ':' + token)).size !== sources.length) {
    throw new Error('Set one to eight unique approved provider boards.')
  }
  return sources
}
