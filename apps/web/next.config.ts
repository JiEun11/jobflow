import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import type { NextConfig } from 'next'
import { webEnvironment } from './src/server/environment'

const workspace = fileURLToPath(new URL('../..', import.meta.url))
if (process.env.VERCEL_ENV === 'production') webEnvironment()
if (!process.env.VERCEL && !process.env.VERCEL_ENV) {
  try {
    loadEnvFile(new URL('../../.env', import.meta.url))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
// PDF.js loads its worker and native Node polyfills dynamically.
const pdfRuntime = [
  '../../node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
  '../../node_modules/.pnpm/pdfjs-dist@*/node_modules/@napi-rs/canvas/**/*',
  '../../node_modules/.pnpm/@napi-rs+canvas*/node_modules/@napi-rs/canvas*/**/*',
]
const config: NextConfig = {
  turbopack: { root: workspace },
  outputFileTracingRoot: workspace,
  poweredByHeader: false,
  serverExternalPackages: ['pdfjs-dist'],
  outputFileTracingIncludes: {
    '/api/master-resumes': pdfRuntime,
    '/api/jobs/*/resume': pdfRuntime,
    '/api/jobs/*/resume/*': pdfRuntime,
  },

}
export default config
