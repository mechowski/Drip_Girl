// Минимальный генератор книг Excel (.xlsx) без внешних зависимостей:
// ZIP-архив с хранением без сжатия (stored, метод 0) по спецификации APPNOTE
// и SpreadsheetML, где строки записаны как inline-строки (t="inlineStr").
// Тип ячейки задан явно, поэтому текст, похожий на формулу («=1+1»),
// остаётся текстом, а числа, включая дроби, хранятся числовыми ячейками.

const textEncoder = new TextEncoder()

export type XlsxCell = string | number | null | undefined

export interface XlsxSheet {
  /** Имя листа; отображается на вкладке книги */
  name: string
  /** Строки листа; null/undefined в ячейке оставляет её пустой */
  rows: XlsxCell[][]
  /** Ширины колонок в символах для читаемости */
  columnWidths?: number[]
}

/** Символы, недопустимые в XML 1.0, удаляются, спецсимволы экранируются */
export function escapeXml(value: string): string {
  return value
    // XML 1.0 does not allow these control characters inside text nodes.
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/** CRC-32 (IEEE 802.3) — контрольная сумма записей ZIP */
export function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < data.length; i += 1) crc = CRC_TABLE[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

interface ZipEntry {
  name: string
  content: Uint8Array
}

// Фиксированная метка времени DOS (1980-01-01 00:00:00) делает вывод
// детерминированным: одинаковые данные дают побайтово одинаковый файл.
const DOS_TIME = 0
const DOS_DATE = (1 << 5) | 1

/** ZIP-архив без сжатия: локальные заголовки, центральный каталог, EOCD */
function createZip(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const files = entries.map((entry) => {
    const nameBytes = textEncoder.encode(entry.name)
    return { ...entry, nameBytes, crc: crc32(entry.content), offset: 0 }
  })
  const localSize = files.reduce((sum, file) => sum + 30 + file.nameBytes.length + file.content.length, 0)
  const centralSize = files.reduce((sum, file) => sum + 46 + file.nameBytes.length, 0)
  const out = new Uint8Array(localSize + centralSize + 22)
  const view = new DataView(out.buffer)
  let offset = 0
  for (const file of files) {
    file.offset = offset
    view.setUint32(offset, 0x04034B50, true)
    view.setUint16(offset + 4, 20, true)
    view.setUint16(offset + 6, 0x0800, true)
    view.setUint16(offset + 8, 0, true)
    view.setUint16(offset + 10, DOS_TIME, true)
    view.setUint16(offset + 12, DOS_DATE, true)
    view.setUint32(offset + 14, file.crc, true)
    view.setUint32(offset + 18, file.content.length, true)
    view.setUint32(offset + 22, file.content.length, true)
    view.setUint16(offset + 26, file.nameBytes.length, true)
    view.setUint16(offset + 28, 0, true)
    out.set(file.nameBytes, offset + 30)
    out.set(file.content, offset + 30 + file.nameBytes.length)
    offset += 30 + file.nameBytes.length + file.content.length
  }
  const centralStart = offset
  for (const file of files) {
    view.setUint32(offset, 0x02014B50, true)
    view.setUint16(offset + 4, 20, true)
    view.setUint16(offset + 6, 20, true)
    view.setUint16(offset + 8, 0x0800, true)
    view.setUint16(offset + 10, 0, true)
    view.setUint16(offset + 12, DOS_TIME, true)
    view.setUint16(offset + 14, DOS_DATE, true)
    view.setUint32(offset + 16, file.crc, true)
    view.setUint32(offset + 20, file.content.length, true)
    view.setUint32(offset + 24, file.content.length, true)
    view.setUint16(offset + 28, file.nameBytes.length, true)
    view.setUint32(offset + 42, file.offset, true)
    out.set(file.nameBytes, offset + 46)
    offset += 46 + file.nameBytes.length
  }
  view.setUint32(offset, 0x06054B50, true)
  view.setUint16(offset + 8, files.length, true)
  view.setUint16(offset + 10, files.length, true)
  view.setUint32(offset + 12, centralSize, true)
  view.setUint32(offset + 16, centralStart, true)
  return out
}

function columnName(index: number): string {
  let name = ''
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name
  }
  return name
}

function sheetXml(rows: XlsxCell[][], columnWidths?: number[]): string {
  const cols = columnWidths?.length
    ? `<cols>${columnWidths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>`
    : ''
  const body = rows.map((row, rowIndex) => {
    const cells = row.flatMap((cell, columnIndex) => {
      if (cell === null || cell === undefined) return []
      const ref = `${columnName(columnIndex)}${rowIndex + 1}`
      if (typeof cell === 'number') {
        if (!Number.isFinite(cell)) throw new Error('Числовая ячейка Excel должна быть конечным числом')
        return [`<c r="${ref}"><v>${String(cell).replace('e', 'E')}</v></c>`]
      }
      return [`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`]
    }).join('')
    return `<row r="${rowIndex + 1}">${cells}</row>`
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${body}</sheetData></worksheet>`
}

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

/** Книга .xlsx с одним листом */
export function buildXlsx(sheet: XlsxSheet): Uint8Array<ArrayBuffer> {
  const parts: ZipEntry[] = [
    {
      name: '[Content_Types].xml',
      content: textEncoder.encode(`${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`),
    },
    {
      name: '_rels/.rels',
      content: textEncoder.encode(`${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    },
    {
      name: 'xl/workbook.xml',
      content: textEncoder.encode(`${XML_DECLARATION}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheet.name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: textEncoder.encode(`${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    },
    { name: 'xl/worksheets/sheet1.xml', content: textEncoder.encode(sheetXml(sheet.rows, sheet.columnWidths)) },
  ]
  return createZip(parts)
}
