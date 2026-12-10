import { listMasterResumes } from '@jobflow/db/master-resumes'
import { MasterEditor } from '../../../features/resumes/master-editor'
import { localDate } from '../../../features/format'
import { pageOwner } from '../../../server/page-owner'

export default async function MasterResumePage() {
  const owner = await pageOwner()
  const versions = await listMasterResumes(owner)
  return <section className="panel grid gap-4">
    <h1>Master Resume</h1>
    <MasterEditor versions={versions.map(({ revision, docxId, createdAt }) => ({
      revision, hasDocx: Boolean(docxId), date: localDate(createdAt.toISOString()),
    }))} />
  </section>
}
