import Link from 'next/link'
import { applicationStages, supportedTimeZone } from '@jobflow/core/applications'
import { preferencesDefaults } from '@jobflow/core/profile'
import { applicationStats, applicationsPageSize, listApplications } from '@jobflow/db/applications'
import { currentProfile } from '@jobflow/db/profile'
import { StartApplication } from '../../../features/applications/start'
import { pageOwner } from '../../../server/page-owner'

export default async function Applications({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const owner = await pageOwner()
  const pageParam = Number((await searchParams).page ?? '1')
  const page = Number.isSafeInteger(pageParam) && pageParam > 0 && pageParam <= 10000 ? pageParam : 1
  const profile = await currentProfile(owner)
  const zone = supportedTimeZone.safeParse(profile?.archived ? null : profile?.preferences.timezone)
  const timezone = zone.success ? zone.data : preferencesDefaults.timezone
  const [records, stats] = await Promise.all([listApplications(owner, page), applicationStats(owner, timezone)])
  return <div className="grid gap-5">
    <h1>Applications</h1>
    <section className="panel grid gap-3">
      <h2>Activity</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="text-left text-muted">{timezone} · calendar week starts Monday</caption>
          <thead><tr>{['Period', 'Submitted', 'Interview requests', 'Response rate', 'Failed', 'On hold'].map((s) =>
            <th key={s} scope="col" className="p-2">{s}</th>)}</tr></thead>
          <tbody>{stats.map((s) => <tr key={s.period} className="border-t border-line">
            <th className="p-2 capitalize" scope="row">{s.period}</th><td className="p-2">{s.submitted}</td>
            <td className="p-2">{s.interviews}</td><td className="p-2">{s.submitted ? Math.round(100 * s.responses / s.submitted) + '%' : '—'}</td>
            <td className="p-2">{s.failed}</td><td className="p-2">{s.on_hold}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="text-sm text-muted">Response rate uses submissions in the period that reached screening, interview, offer or rejection. Date-only submissions use their recorded calendar date. Other activity uses the date it was recorded.</p>
    </section>
    <section className="panel grid gap-3">
      <h2>Tracked applications</h2>
      {!records.length && <p>No applications on this page.</p>}
      <ul className="grid gap-3">{records.slice(0, applicationsPageSize).map((r) => <li key={r.id} className="break-words border-b border-line pb-2">
        <Link className="text-link" href={'/applications/' + r.id}>{r.company} · {r.title}</Link>
        <p className="text-sm">{applicationStages[r.stage]}{r.followUpOn && ' · Follow up ' + r.followUpOn}</p>
        {r.nextAction && <p className="text-sm text-muted">{r.nextAction}</p>}
      </li>)}</ul>
      <nav aria-label="Applications pages" className="flex gap-4">
        {page > 1 && <Link className="text-link" href={'/applications?page=' + (page - 1)}>Previous</Link>}
        {records.length > applicationsPageSize && <Link className="text-link" href={'/applications?page=' + (page + 1)}>Next</Link>}
      </nav>
    </section>
    <section className="panel grid gap-3"><h2>Add an external posting</h2><StartApplication /></section>
  </div>
}
