// Независимый от реализации src/lib/xlsx.ts читатель ZIP для проверки формата:
// разбирает EOCD и центральный каталог вручную, а CRC-32 считает побитовым
// алгоритмом, не используя таблицу из тестируемого модуля.

export function crc32Reference(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xEDB88320 : crc >>> 1
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

export interface ZipEntryData {
  name: string
  content: Uint8Array
  method: number
  crcOk: boolean
}

export function readZipEntries(bytes: Uint8Array): ZipEntryData[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === 0x06054B50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('EOCD не найден')
  const count = view.getUint16(eocd + 10, true)
  const centralStart = view.getUint32(eocd + 16, true)
  const entries: ZipEntryData[] = []
  let offset = centralStart
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(offset, true) !== 0x02014B50) throw new Error('Нет записи центрального каталога')
    const method = view.getUint16(offset + 10, true)
    const crc = view.getUint32(offset + 16, true)
    const size = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localOffset = view.getUint32(offset + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    if (view.getUint32(localOffset, true) !== 0x04034B50) throw new Error('Нет локального заголовка')
    const localNameLength = view.getUint16(localOffset + 26, true)
    const localExtraLength = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const content = bytes.subarray(dataStart, dataStart + size)
    entries.push({ name, content, method, crcOk: crc32Reference(content) === crc })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

export function entryText(entry: ZipEntryData): string {
  return new TextDecoder().decode(entry.content)
}

export function sheetXmlOf(workbook: Uint8Array): string {
  const sheet = readZipEntries(workbook).find((entry) => entry.name === 'xl/worksheets/sheet1.xml')
  if (!sheet) throw new Error('Лист не найден')
  return entryText(sheet)
}
