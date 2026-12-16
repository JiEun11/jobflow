import { readFileSync } from 'node:fs'
import { postingUrl } from '@jobflow/core/posting'
import { approvedBoards, fetchGreenhouseBoard, validGreenhouseBoard } from './greenhouse.ts'
import { fetchAshbyBoard, fetchLeverBoard, validPublicBoard } from './public-boards.ts'

export const adapters = { greenhouse: fetchGreenhouseBoard, lever: fetchLeverBoard, ashby: fetchAshbyBoard }

export const maxPilotBoards = 8

type Source = { provider: keyof typeof adapters; token: string; company: string }
type RegistryBoard = Source & { careersUrl: string; enabled: boolean }

export function readBoardRegistry() {
  return readFileSync(new URL('../board-registry.json', import.meta.url), 'utf8')
}

export function activeRegistrySources(value: string): RegistryBoard[] {
  const invalid = () => new Error('Invalid board registry. Check provider, token, company, careersUrl and enabled.')
  let raw: unknown
  try { raw = JSON.parse(value) } catch { throw invalid() }
  if (!Array.isArray(raw)) throw invalid()
  const seen = new Set<string>()
  const active: RegistryBoard[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 5) throw invalid()
    const { provider, token, company, careersUrl, enabled } = item as Record<string, unknown>
    if ((provider !== 'greenhouse' && provider !== 'lever' && provider !== 'ashby') ||
        typeof token !== 'string' || !(provider === 'greenhouse' ? validGreenhouseBoard(token) : validPublicBoard(provider, token)) ||
        typeof company !== 'string' || !company.trim() || company.length > 120 || /[\u0000-\u001f\u007f]/.test(company) ||
        typeof careersUrl !== 'string' || careersUrl.length > 2048 || /[\u0000-\u0020\u007f]/.test(careersUrl) ||
        !postingUrl(careersUrl) || typeof enabled !== 'boolean') throw invalid()
    const key = provider + ':' + token
    if (seen.has(key)) throw new Error('Board registry contains a duplicate provider and token.')
    seen.add(key)
    if (enabled) active.push({ provider, token, company: company.trim(), careersUrl, enabled })
  }
  if (!active.length || active.length > maxPilotBoards) throw new Error('Enable one to eight registry boards per run.')
  return active
}

export function approvedSources(legacy: string, additional?: string, registry?: string): Source[] {
  if (registry !== undefined) {
    if (legacy || additional) throw new Error('Choose either the registry or the board environment variables.')
    return activeRegistrySources(registry)
  }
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
