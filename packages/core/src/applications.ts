import { z } from 'zod'

export const applicationStages = {
  preparing: 'Preparing', applied: 'Submitted', screening: 'Screening', interview: 'Interview',
  offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn', failed: 'Failed', on_hold: 'On hold',
} as const

export type ApplicationStage = keyof typeof applicationStages

const url = z.string().trim().max(2000).refine((value) => {
  try {
    const parsed = new URL(value)
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
  } catch { return false }
}, 'Enter an HTTP or HTTPS URL.')

const short = z.string().trim().max(250)
export const applicationJobId = z.uuid()
export const applicationCreate = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('collected'), jobId: applicationJobId }).strict(),
  z.object({
    kind: z.literal('manual'), company: short.min(1), title: short.min(1), jdUrl: url, applyUrl: url.optional(),
  }).strict(),
])

export const supportedTimeZone = z.string().max(100).refine((zone) => {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true }
  catch { return false }
})

const submission = z.object({
  at: z.iso.datetime(), timezone: supportedTimeZone, resumeFilename: short.min(1), resumeVersion: short.min(1),
  coverLetterUsed: z.boolean(), coverLetterVersion: short, answers: z.string().trim().max(24000),
}).strict().refine(({ coverLetterUsed, coverLetterVersion }) => coverLetterUsed === Boolean(coverLetterVersion), {
  message: 'Enter a cover letter version only when one was used.',
})

export type ApplicationSubmission = z.infer<typeof submission>

export const applicationEdit = z.object({
  expectedRevision: z.int().min(1), stage: z.enum(Object.keys(applicationStages) as [ApplicationStage, ...ApplicationStage[]]),
  nextAction: z.string().trim().max(1000), followUpOn: z.union([z.iso.date(), z.literal('')]),
  notes: z.string().trim().max(8000), submission: submission.optional(),
}).strict().refine(({ stage, submission: evidence }) => !evidence || stage === 'applied')


export function postingIdentity(value: string) {
  const url = new URL(value)
  let path = url.pathname.replace(/\/+$/, '')
  if (url.hostname === 'jobs.lever.co' || url.hostname === 'jobs.ashbyhq.com') {
    path = path.replace(/\/(?:apply|application)$/, '')
    return url.hostname + path
  }
  if (url.hostname === 'job-boards.greenhouse.io' || url.hostname === 'boards.greenhouse.io') {
    return 'greenhouse:' + path
  }
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_|^(?:fbclid|gclid)$/i.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  return url.host + (path || '/') + url.search
}

export function collectedPostingLinks(provider: string, value: string) {
  const applyUrl = url.parse(value)
  const jd = new URL(applyUrl)
  if (provider === 'lever' && jd.hostname === 'jobs.lever.co') jd.pathname = jd.pathname.replace(/\/apply\/?$/, '')
  if (provider === 'ashby' && jd.hostname === 'jobs.ashbyhq.com') jd.pathname = jd.pathname.replace(/\/application\/?$/, '')
  return { applyUrl, jdUrl: jd.toString() }
}
