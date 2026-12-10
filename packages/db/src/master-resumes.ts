import { and, desc, eq, sql } from 'drizzle-orm'
import { database } from './client.ts'
import { masterResume, resumeAsset, resumeRevision } from './schema.ts'

type Asset = typeof resumeAsset.$inferInsert
type Tx = Parameters<Parameters<ReturnType<typeof database>['transaction']>[0]>[0]

// Every upload and deletion participates in the same per-owner quota lock.
export function lockResumeStorage(tx: Tx, ownerId: string) {
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'resume-storage:' + ownerId}, 0))`)
}

export async function storeResumeAssets(tx: Tx, ownerId: string, files: Asset[]) {
  const [row] = await tx.select({ used: sql<number>`coalesce(sum(${resumeAsset.size}),0)::integer` })
    .from(resumeAsset).where(eq(resumeAsset.ownerId, ownerId))
  if (row.used + files.reduce((sum, file) => sum + file.size, 0) > 25 * 1024 * 1024) return false
  await tx.insert(resumeAsset).values(files)
  return true
}

export function listMasterResumes(ownerId: string) {
  return database().select().from(masterResume).where(eq(masterResume.ownerId, ownerId))
    .orderBy(desc(masterResume.revision))
}

export async function currentMaster(ownerId: string) {
  const [row] = await database().select().from(masterResume).where(eq(masterResume.ownerId, ownerId))
    .orderBy(desc(masterResume.revision)).limit(1)
  return row
}

export async function findMaster(ownerId: string, revision: number) {
  const [row] = await database().select().from(masterResume).where(and(eq(masterResume.ownerId, ownerId), eq(masterResume.revision, revision)))
  return row
}

export async function findAsset(ownerId: string, id: string) {
  const [row] = await database().select().from(resumeAsset).where(and(eq(resumeAsset.ownerId, ownerId), eq(resumeAsset.id, id)))
  return row
}

export function registerMaster(ownerId: string, pdf: Asset, docx?: Asset) {
  return database().transaction(async (tx) => {
    await lockResumeStorage(tx, ownerId)
    if (!await storeResumeAssets(tx, ownerId, docx ? [pdf, docx] : [pdf])) return null
    const [row] = await tx.insert(masterResume).values({
      ownerId, pdfId: pdf.id, docxId: docx?.id,
    }).returning({ revision: masterResume.revision })
    return row.revision
  })
}

export function removeMaster(ownerId: string, revision: number) {
  return database().transaction(async (tx) => {
    await lockResumeStorage(tx, ownerId)
    const key = and(eq(masterResume.ownerId, ownerId), eq(masterResume.revision, revision))
    const [row] = await tx.select().from(masterResume).where(key)
    if (!row) return 404
    const [used] = await tx.select({ revision: resumeRevision.revision }).from(resumeRevision)
      .where(and(eq(resumeRevision.ownerId, ownerId), eq(resumeRevision.masterRevision, revision))).limit(1)
    if (used) return 409
    await tx.delete(masterResume).where(key)
    for (const id of [row.pdfId, row.docxId]) {
      if (id) await tx.delete(resumeAsset).where(and(eq(resumeAsset.ownerId, ownerId), eq(resumeAsset.id, id)))
    }
    return 204
  })
}
