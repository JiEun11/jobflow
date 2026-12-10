import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { PDFFont } from 'pdf-lib'
import { resumeSections } from '@jobflow/core/resume-draft'
import type { ResumeFact } from '@jobflow/core/resume-draft'

const margin = 46
const width = 612 - 2 * margin

function wrap(text: string, font: PDFFont, size: number) {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const candidate = line ? line + ' ' + word : word
    if (font.widthOfTextAtSize(candidate, size) <= width) {
      line = candidate
      continue
    }
    if (line) lines.push(line)
    line = ''
    for (const character of word) {
      if (font.widthOfTextAtSize(line + character, size) > width) {
        lines.push(line)
        line = ''
      }
      line += character
    }
  }
  if (line) lines.push(line)
  return lines
}

export async function renderResume(facts: ResumeFact[]) {
  const document = await PDFDocument.create({ updateMetadata: false })
  document.setTitle('Resume')
  const regular = await document.embedFont(StandardFonts.Helvetica)
  const bold = await document.embedFont(StandardFonts.HelveticaBold)
  const page = document.addPage([612, 792])
  let y = 792 - margin
  function paragraph(text: string, font: PDFFont, size: number, step: number) {
    for (const line of wrap(text, font, size)) {
      page.drawText(line, { x: margin, y, size, font, color: rgb(0.08, 0.08, 0.08) })
      y -= step
    }
  }
  try {
    const name = facts.find((fact) => fact.id === 'personal.name')
    if (!name) return { error: 'Include the profile name to approve a resume.' }
    paragraph(name.text, bold, 21, 25)
    for (const section of resumeSections) {
      const items = facts.filter((fact) => fact.section === section && fact.id !== name.id)
      if (!items.length) continue
      if (section !== 'Contact') {
        y -= 6
        paragraph(section, bold, 12, 17)
      }
      if (section === 'Skills' || section === 'Contact') {
        paragraph(items.map((item) => item.text).join(' | '), regular, 10, 14)
      } else {
        for (const item of items) paragraph(item.text, regular, 10, 14)
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('WinAnsi cannot encode')) {
      return { error: 'Use English or Western European characters in the selected profile fields before PDF approval.' }
    }
    throw error
  }
  if (y < margin) return { error: 'Remove some items to fit the one-page resume.' }
  return { bytes: await document.save() }
}
