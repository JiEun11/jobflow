import { connectDatabase } from './client.ts'
import { collect } from './collector.ts'
import { neonConnectionString } from './neon.ts'
import { readBoardRegistry } from './sources.ts'
import { greenhouseProgressFile } from './greenhouse-progress.ts'

async function run() {
  if (process.env.JOBFLOW_COLLECTOR_ENABLED !== 'true') throw new Error('Collector is disabled.')
  const trigger = process.env.JOBFLOW_COLLECTION_TRIGGER
  if (trigger !== 'schedule' && trigger !== 'manual') throw new Error('Invalid trigger.')
  const boards = process.env.JOBFLOW_GREENHOUSE_BOARDS ?? ''
  const additionalBoards = process.env.JOBFLOW_ADDITIONAL_BOARDS
  const useRegistry = process.argv.includes('--registry')
  if (useRegistry && (boards || additionalBoards)) {
    console.error('Unset JOBFLOW_GREENHOUSE_BOARDS and JOBFLOW_ADDITIONAL_BOARDS when using --registry.')
    process.exitCode = 1
    return
  }
  const registry = useRegistry ? readBoardRegistry() : undefined
  const greenhouseListFirst = process.argv.includes('--greenhouse-list-first')
  const progressPath = process.env.JOBFLOW_GREENHOUSE_PROGRESS_FILE
  if (progressPath && !greenhouseListFirst) throw new Error('Greenhouse progress requires list-first mode.')
  const greenhouseProgress = progressPath ? greenhouseProgressFile(progressPath, 'collector') : undefined
  const { db, pool } = connectDatabase(neonConnectionString(process.env.DATABASE_URL, 'pooled', 'jobflow_collector'), 1)
  try {
    const result = await collect(db, {
      boards, additionalBoards, registry, trigger, day: process.env.JOBFLOW_COLLECTION_DATE,
      greenhouseListFirst, greenhouseProgress,
      onBoard: (measurement) => console.log(JSON.stringify(measurement)),
    })
    console.log('Collection status: ' + result)
    if (result === 'partial' && greenhouseProgress) process.exitCode = 2
    else if (result !== 'success' && result !== 'already_collected') process.exitCode = 1
  } finally {
    await pool.end()
  }
}

try {
  await run()
} catch {
  console.error('Collector failed. Check configuration and the database run log.')
  process.exitCode = 1
}
