import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { crc32 } from 'node:zlib'

const { PDFDocument, PDFString, StandardFonts } = createRequire(resolve('apps/web/package.json'))('pdf-lib')
export async function syntheticMasterPdf({ tailored = false, link = 'https://portfolio.example.test/', pages = 1, extra = '' } = {}) {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const page = pdf.addPage()
  const lines = ['Synthetic Candidate', 'Summary', tailored
    ? 'I build React features. I build reliable interfaces.' : 'I build reliable interfaces. I build React features.',
    'Experience', 'Fixture Studio', '- Maintained a sample application.', 'Education', 'Synthetic University']
  if (extra) lines.push(extra)
  lines.forEach((line, index) => page.drawText(line, { x: 46, y: 752 - index * 17, font, size: 11 }))
  page.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [46, 748, 157, 765],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of(link) },
  })))
  for (let i = 1; i < pages; i++) pdf.addPage()
  return pdf.save()
}

export function syntheticDocx() {
  const entries = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Synthetic Candidate</w:t></w:r></w:p></w:body></w:document>',
  }
  const contents = []
  const directory = []
  let offset = 0
  for (const [filename, xml] of Object.entries(entries)) {
    const name = Buffer.from(filename)
    const data = Buffer.from(xml)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    contents.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc32(data), 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    directory.push(central, name)
    offset += local.length + name.length + data.length
  }
  const index = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(directory.length / 2, 8)
  end.writeUInt16LE(directory.length / 2, 10)
  end.writeUInt32LE(index.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...contents, index, end])
}
