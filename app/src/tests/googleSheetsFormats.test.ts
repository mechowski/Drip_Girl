import { describe, expect, it } from 'vitest'
import { parseCompositionSheet, previewCompositionSheet } from '@/integrations/googleSheets'

interface StickerColumn {
  name: string
  barcode: string
  lots: Array<[string, string]>
}

const sharedBarcode = '00467375226808'

function x16Columns(): StickerColumn[] {
  return Array.from({ length: 10 }, (_, index) => ({
    name: `Сборка ${index + 1} №${index + 1}`,
    barcode: index === 0 || index === 9 ? sharedBarcode : String(4600000000010 + index),
    lots: [
      ['Руанда', 'Ньямашеке'],
      ['Кения', 'Гатига ПБ'],
      ['Гватемала', 'Эль Сендеро'],
      ['Бразилия', 'Перископ Мармелада'],
    ],
  }))
}

function x30Columns(): StickerColumn[] {
  return [0, 1].map((index) => ({
    name: `№${23 + index}`,
    barcode: String(4600000001000 + index),
    lots: [
      ['Бразилия', 'Перископ Мармелада'],
      ['Гватемала', 'Эль Сендеро'],
      ['Руанда', 'Ньямашеке'],
    ],
  }))
}

function stickerRows(format: 'x16' | 'x30', columns: StickerColumn[]): string[][] {
  const pairs = format === 'x16' ? 4 : 3
  const rows: string[][] = [
    ['QR', ...columns.map(() => 'https://clc.to/synthetic')],
    ['Штрихкод', ...columns.map(({ barcode }) => barcode)],
    [format === 'x16' ? 'Наименование' : 'Дата', ...columns.map(({ name }) => name)],
  ]
  for (let pair = 1; pair <= pairs; pair++) {
    if (pair > 1) rows.push([])
    rows.push([pair === 1 ? (format === 'x16' ? '' : 'Страна') : `Страна ${pair}`, ...columns.map(({ lots }) => lots[pair - 1][0])])
    rows.push([pair === 1 ? 'Локация' : `Локация ${pair}`, ...columns.map(({ lots }) => lots[pair - 1][1])])
    rows.push([`Букет${pair === 1 ? '' : ` ${pair}`}`, ...columns.map(() => 'цветы')])
  }
  return rows
}

const toCsv = (rows: string[][]) => rows.map((row) => row.join(',')).join('\n')
const sheet16 = () => toCsv(stickerRows('x16', x16Columns()))
const sheet30 = () => toCsv(stickerRows('x30', x30Columns()))

describe('Явно выбранный формат ×16', () => {
  it('распознаёт десять выпусков: названия из «Наименование», по 4 пары по 4 пакета', () => {
    const preview = previewCompositionSheet(sheet16(), 'Дрипы Ассорти 16', 'x16')
    expect(preview.format).toBe('x16')
    expect(preview.issues).toEqual([])
    expect(preview.releases).toHaveLength(10)
    expect(preview.releases.map((release) => release.column)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    for (const release of preview.releases) {
      expect(release.items).toHaveLength(4)
      expect(release.items.map((item) => item.quantityPerSet)).toEqual([4, 4, 4, 4])
      expect(release.totalQuantity).toBe(16)
    }
    expect(preview.releases[0]).toMatchObject({
      name: 'Сборка 1 №1',
      items: [expect.objectContaining({ country: 'Руанда', coffeeName: 'Ньямашеке', formatId: 'drip' }), ...Array(3).fill(expect.any(Object))],
    })
  })

  it('хранит штрихкод строкой, повтор штрихкода не склеивает выпуски', () => {
    const preview = previewCompositionSheet(sheet16(), 'Дрипы Ассорти 16', 'x16')
    expect(preview.releases[0].barcode).toBe(sharedBarcode)
    expect(preview.releases[9].barcode).toBe(sharedBarcode)
    expect(preview.duplicateBarcodes).toEqual([{ barcode: sharedBarcode, columns: [2, 11] }])
    expect(new Set(preview.releases.map((release) => release.name)).size).toBe(10)
  })

  it('собирает ImportedComposition с метаданными при подтверждённом формате', () => {
    const compositions = parseCompositionSheet(sheet16(), 'Дрипы Ассорти 16', 'connection', '123', { format: 'x16' })
    expect(compositions).toHaveLength(10)
    expect(compositions[0]).toMatchObject({ sheetConnectionId: 'connection', sheetGid: '123', column: 2, name: 'Сборка 1 №1', kind: 'x16', enabled: true })
    expect(compositions[0].items[0]).toMatchObject({ country: 'Руанда', coffeeName: 'Ньямашеке', formatId: 'drip', quantityPerSet: 4 })
    expect(compositions[0].metadata).toMatchObject({ QR: 'https://clc.to/synthetic', Штрихкод: sharedBarcode, Букет: 'цветы' })
  })
})

describe('Явно выбранный формат ×30', () => {
  it('называет выпуски «Дрипы ×30 №23» и «Дрипы ×30 №24» по строке «Дата»', () => {
    const preview = previewCompositionSheet(sheet30(), 'Дрипы 30 шт', 'x30')
    expect(preview.format).toBe('x30')
    expect(preview.issues).toEqual([])
    expect(preview.releases.map((release) => release.name)).toEqual(['Дрипы ×30 №23', 'Дрипы ×30 №24'])
    expect(preview.duplicateBarcodes).toEqual([])
  })

  it('распознаёт три пары по десять пакетов на выпуск', () => {
    const preview = previewCompositionSheet(sheet30(), 'Дрипы 30 шт', 'x30')
    expect(preview.releases).toHaveLength(2)
    for (const release of preview.releases) {
      expect(release.items).toHaveLength(3)
      expect(release.items.map((item) => item.quantityPerSet)).toEqual([10, 10, 10])
      expect(release.totalQuantity).toBe(30)
    }
    expect(preview.releases[1].items.map((item) => [item.country, item.coffeeName])).toEqual([['Бразилия', 'Перископ Мармелада'], ['Гватемала', 'Эль Сендеро'], ['Руанда', 'Ньямашеке']])
    const compositions = parseCompositionSheet(sheet30(), 'Дрипы 30 шт', 'connection', '124', { format: 'x30' })
    expect(compositions[0]).toMatchObject({ sheetGid: '124', column: 2, name: 'Дрипы ×30 №23', kind: 'x30' })
    expect(compositions[0].metadata).toMatchObject({ Штрихкод: '4600000001000' })
  })
})

describe('Предпросмотр структурных ошибок', () => {
  it('показывает недостающую пару и лишнюю строку страны, не прерывая разбор', () => {
    const rows = stickerRows('x16', x16Columns()).filter((row) => row[0] !== 'Локация 3')
    const preview = previewCompositionSheet(toCsv(rows), 'Дрипы Ассорти 16', 'x16')
    expect(preview.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: 'для ×16 нужно 4 пары «страна / локация», найдено строк «локация»: 3' }),
      expect.objectContaining({ row: expect.any(Number), message: 'нераспознанная строка «Страна 3»' }),
    ]))
    expect(preview.releases).toHaveLength(10)
    for (const release of preview.releases) {
      expect(release.items).toHaveLength(3)
      expect(release.totalQuantity).toBe(12)
    }
  })

  it('привязывает ошибку к колонке и строке, испорченный выпуск виден отдельно', () => {
    const rows = stickerRows('x16', x16Columns())
    const countryRow = rows.find((row) => row[0] === 'Страна 2')!
    countryRow[2] = ''
    const preview = previewCompositionSheet(toCsv(rows), 'Дрипы Ассорти 16', 'x16')
    expect(preview.issues).toEqual([
      expect.objectContaining({ column: 3, row: expect.any(Number), message: 'в паре 2 не указана страна' }),
    ])
    const broken = preview.releases.find((release) => release.column === 3)!
    expect(broken.items).toHaveLength(3)
    expect(broken.totalQuantity).toBe(12)
    expect(preview.releases.find((release) => release.column === 2)!.totalQuantity).toBe(16)
  })

  it('отмечает повтор названия, но оставляет оба выпуска в предпросмотре', () => {
    const columns = x16Columns()
    columns[3].name = columns[0].name
    const preview = previewCompositionSheet(toCsv(stickerRows('x16', columns)), 'Дрипы Ассорти 16', 'x16')
    expect(preview.issues).toEqual([
      expect.objectContaining({ column: 5, row: 3, message: `название набора «${columns[0].name}» уже встречалось на листе` }),
    ])
    expect(preview.releases.filter((release) => release.name === columns[0].name)).toHaveLength(2)
  })

  it('блокирует импорт при любой структурной ошибке', () => {
    const rows = stickerRows('x16', x16Columns())
    rows.find((row) => row[0] === 'Страна 2')![2] = ''
    expect(() => parseCompositionSheet(toCsv(rows), 'Дрипы Ассорти 16', 'id', '7', { format: 'x16' }))
      .toThrow(`Лист «Дрипы Ассорти 16», колонка 3, строка 7: в паре 2 не указана страна`)
  })
})

describe('Совместимый режим без явного формата', () => {
  const legacyCsv = (count: number, names: string[]) => {
    const header = `Набор,${names.join(',')}`
    const lotRows = Array.from({ length: count }, (_, index) => {
      const number = index + 1
      return `Страна ${number} / локация ${number},${names.map((_, column) => `Страна ${column + 1} / Лот ${number}`).join(',')}`
    })
    return [header, ...lotRows].join('\n')
  }

  it('как раньше угадывает формат по числу строк лотов', () => {
    const x16 = parseCompositionSheet(legacyCsv(4, ['Утренний', 'Вечерний']), 'Коллекция', 'id')
    expect(x16.map(({ name, kind, items }) => [name, kind, items.length])).toEqual([['Утренний', 'x16', 4], ['Вечерний', 'x16', 4]])
    const x30 = parseCompositionSheet(legacyCsv(3, ['Дрипы ×30 №23']), 'Коллекция', 'id')
    expect(x30[0]).toMatchObject({ name: 'Дрипы ×30 №23', kind: 'x30', items: Array(3).fill(expect.objectContaining({ quantityPerSet: 10 })) })
  })

  it('требует явный формат для новых листов с пустой подписью страны', () => {
    expect(() => parseCompositionSheet(sheet16(), 'Дрипы Ассорти 16', 'id')).toThrow('Страна / название лота')
  })
})
