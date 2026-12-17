import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { validGreenhouseBoard, type GreenhouseProgress } from './greenhouse.ts'

type Mode = 'probe' | 'collector'
export type GreenhouseProgressStore = {
  load(board: string): GreenhouseProgress
  save(board: string, progress: GreenhouseProgress): void
}

function readProgress(path: string, mode: Mode) {
  let input: string
  try { input = readFileSync(path, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map<string, GreenhouseProgress>()
    throw error
  }
  const data = JSON.parse(input)
  if (data?.mode !== mode || data?.format !== 1 || !Array.isArray(data.boards)) {
    throw new Error('Use a valid, separate progress file for each probe or Collector.')
  }
  const boards = new Map<string, GreenhouseProgress>()
  for (const row of data.boards) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' ||
        !validGreenhouseBoard(row[0]) || boards.has(row[0]) || !Array.isArray(row[1])) {
      throw new Error('Invalid Greenhouse progress board.')
    }
    const [board, entries] = row
    const progress: GreenhouseProgress = new Map()
    for (const entry of entries) {
      const [id, state] = Array.isArray(entry) ? entry : []
      if (!Number.isSafeInteger(id) || id <= 0 || progress.has(id) ||
          typeof state?.version !== 'string' || !state.version || state.version.length > 100 ||
          !Number.isSafeInteger(state.failures) || state.failures < 0) {
        throw new Error('Invalid Greenhouse progress entry.')
      }
      progress.set(id, { version: state.version, failures: state.failures })
    }
    boards.set(board, progress)
  }
  return boards
}

export function greenhouseProgressFile(path: string, mode: Mode): GreenhouseProgressStore {
  // Validate the file before starting any collection. A Probe file must never
  // make a Collector skip a JD that was fetched but never stored.
  readProgress(path, mode)
  return {
    load(board) {
      return readProgress(path, mode).get(board) ?? new Map()
    },
    save(board, progress) {
      const boards = readProgress(path, mode)
      boards.set(board, progress)
      const temporary = path + '.' + randomUUID()
      try {
        writeFileSync(temporary, JSON.stringify({ format: 1, mode,
          boards: [...boards].map(([token, entries]) => [token, [...entries]]) }), { flag: 'wx', mode: 0o600 })
        renameSync(temporary, path)
      } finally {
        rmSync(temporary, { force: true })
      }
    },
  }
}
