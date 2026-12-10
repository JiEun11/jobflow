import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { fromBuffer } from 'yauzl'
import { RequestError, readBody } from './http'

const maxBytes = 2 * 1024 * 1024
const formatTypes = { pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } as const
type Format = keyof typeof formatTypes
type Envelope = { ownerId: string; id: string; format: Format; size: number; digest: string; ciphertext: Buffer }
export type PdfDescription = { text: string; links: string[] }

function storageKey() {
  const value = process.env.JOBFLOW_RESUME_FILE_KEY ?? ''
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) throw new RequestError(503, 'Private resume storage is unavailable.')
  const key = Buffer.from(value, 'base64')
  if (key.length !== 32 || key.toString('base64') !== value) throw new RequestError(503, 'Private resume storage is unavailable.')
  return key
}

const aad = ({ ownerId, id, format, size, digest }: Omit<Envelope, 'ciphertext'>) =>
  Buffer.from(JSON.stringify([ownerId, id, format, size, digest]))
const checksum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export function sealResume(ownerId: string, format: Format, bytes: Buffer) {
  const file = { ownerId, id: randomUUID(), format, size: bytes.length, digest: checksum(bytes) }
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', storageKey(), nonce)
  cipher.setAAD(aad(file))
  return { ...file, ciphertext: Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]) }
}

export function openResume(file: Envelope) {
  const key = storageKey()
  const { ciphertext } = file
  if (file.size < 1 || file.size > maxBytes || ciphertext.length !== file.size + 28) {
    throw new RequestError(422, 'Resume integrity verification failed.')
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12))
    decipher.setAAD(aad(file))
    decipher.setAuthTag(ciphertext.subarray(-16))
    const bytes = Buffer.concat([decipher.update(ciphertext.subarray(12, -16)), decipher.final()])
    if (bytes.length !== file.size || checksum(bytes) !== file.digest) throw new Error('Integrity failure')
    return bytes
  } catch {
    throw new RequestError(422, 'Resume integrity verification failed.')
  }
}

export function fileDownload(file: Envelope, filename: string) {
  const bytes = openResume(file)
  return new Response(new Uint8Array(bytes), { headers: {
    'Cache-Control': 'private, no-store', 'Content-Type': formatTypes[file.format],
    'Content-Length': String(bytes.length), 'Content-Disposition': 'attachment; filename="' + filename + '"',
    'X-Content-Type-Options': 'nosniff',
  } })
}

export async function inspectResumePdf(bytes: Buffer): Promise<PdfDescription> {
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(bytes.subarray(0, 12).toString('latin1')) ||
      !/%%EOF[\t\f\r\n ]*$/.test(bytes.subarray(-1024).toString('latin1'))) {
    throw new RequestError(415, 'A valid PDF is required.')
  }
  let dispose: (() => Promise<void>) | undefined
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, stopAtErrors: true,
      useSystemFonts: false, useWorkerFetch: false,
      // Supply local-only factories rather than loading resources from document URLs.
      cMapUrl: undefined, wasmUrl: undefined, standardFontDataUrl: undefined,
    })
    dispose = () => task.destroy()
    const doc = await task.promise
    if (doc.numPages !== 1) throw new RequestError(422, 'The resume must be one page.')
    const page = await doc.getPage(1)
    const extracted = await page.getTextContent()
    const lines: string[] = []
    let line = ''
    let baseline: number | undefined
    for (const item of extracted.items) {
      if (!('str' in item)) continue
      if (baseline !== undefined && Math.abs(item.transform[5] - baseline) > 2 && line.trim()) {
        lines.push(line.trim())
        line = ''
      }
      line += item.str
      if (item.hasEOL && line.trim()) {
        lines.push(line.trim())
        line = ''
      }
      baseline = item.transform[5]
    }
    if (line.trim()) lines.push(line.trim())
    const text = lines.join('\n')
    if (!text || text.length > 20000 || extracted.items.length > 6000) {
      throw new RequestError(422, 'Use a one-page PDF with readable, selectable text.')
    }
    const links: string[] = []
    for (const item of await page.getAnnotations()) {
      if (item.subtype !== 'Link') continue
      const destination: unknown = item.unsafeUrl ?? item.url
      const url = typeof destination === 'string' && URL.parse(destination)
      if (typeof destination !== 'string' || !url || destination.length > 2048 || links.length >= 32 ||
          !['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol) ||
          url.username || url.password || !(url.hostname || url.pathname)) {
        throw new RequestError(422, 'The PDF contains an unsupported link.')
      }
      links.push(destination)
    }
    return { text, links: links.sort() }
  } catch (error) {
    if (error instanceof RequestError) throw error
    throw new RequestError(415, 'The PDF is damaged, encrypted, or unreadable.')
  } finally {
    await dispose?.().catch(() => {})
  }
}

function validDocx(bytes: Buffer) {
  return new Promise<boolean>((done) => {
    fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, zip) => {
      if (error || !zip) { done(false); return }
      const files = new Map<string, string>()
      const names = new Set<string>()
      const required = new Set(['[Content_Types].xml', '_rels/.rels', 'word/document.xml'])
      let expanded = 0
      function finish(valid: boolean) {
        zip?.close()
        done(valid)
      }
      zip.on('error', () => finish(false))
      zip.on('end', () => finish(
        /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document\.main\+xml/.test(files.get('[Content_Types].xml') ?? '') &&
        /officeDocument/.test(files.get('_rels/.rels') ?? '') &&
        /<\w+:document[\s>][^>]*wordprocessingml\/2006\/main/.test(files.get('word/document.xml') ?? ''),
      ))
      zip.on('entry', (entry) => {
        expanded += entry.uncompressedSize
        const name = entry.fileName
        if (names.has(name) || names.size >= 256 || expanded > 8 * 1024 * 1024 ||
            entry.generalPurposeBitFlag & 1 || /(?:vbaProject|activeX\/|embeddings\/)/i.test(name)) {
          finish(false)
          return
        }
        names.add(name)
        if (!required.has(name)) { zip.readEntry(); return }
        if (entry.uncompressedSize > 512 * 1024) { finish(false); return }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) { finish(false); return }
          const chunks: Buffer[] = []
          stream.on('error', () => finish(false))
          stream.on('data', (chunk: Buffer) => chunks.push(chunk))
          stream.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            if (/<!DOCTYPE|<!ENTITY|macroEnabled/i.test(text)) { finish(false); return }
            files.set(name, text)
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

export async function uploadedResume(request: Request, ownerId: string, format: Format) {
  if (request.headers.get('content-type') !== formatTypes[format]) throw new RequestError(415, 'Unexpected file format.')
  return validateResumeBytes(ownerId, format, await readBody(request, maxBytes))
}

export async function validateResumeBytes(ownerId: string, format: Format, bytes: Buffer) {
  if (!bytes.length || bytes.length > maxBytes) throw new RequestError(413, 'Files are limited to 2 MiB each.')
  if (format === 'pdf') {
    const pdf = await inspectResumePdf(bytes)
    return { asset: sealResume(ownerId, format, bytes), pdf }
  }
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50 || !await validDocx(bytes)) {
    throw new RequestError(415, 'A valid, non-macro DOCX is required.')
  }
  return { asset: sealResume(ownerId, format, bytes), pdf: undefined }
}
