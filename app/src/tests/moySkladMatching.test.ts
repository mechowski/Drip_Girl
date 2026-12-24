import { describe, expect, it } from 'vitest'
import { matchMoySkladItem, matchMoySkladSet, normalizeMoySkladMatchText } from '@/domain/moySkladMatching'
import type { MoySkladCatalog, MoySkladProduct } from '@/domain/types'

const timestamp = '2026-12-24T10:00:00.000Z'

function product(
  number: number,
  name: string,
  category: MoySkladProduct['categories'][number],
  overrides: Partial<MoySkladProduct> = {},
): MoySkladProduct {
  return {
    id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
    name, article: `ARG-${number}`, group: 'Приёмка', unit: 'шт.', type: 'product', active: true,
    categories: [category], ...overrides,
  }
}

const catalog = (products: MoySkladProduct[]): MoySkladCatalog => ({ updatedAt: timestamp, products })
const item = (country: string, coffeeName: string, formatId: 'drip' | 'mega' | 'smol30' | 'smol60' = 'drip') =>
  ({ country, coffeeName, formatId })

describe('нормализация названий МоегоСклада', () => {
  it('приводит регистр, ё/е, знаки и лишние пробелы к единому виду', () => {
    expect(normalizeMoySkladMatchText('  Бразилия / Персикоп—Мармелада (×16) · Ёж  '))
      .toBe('бразилия персикоп мармелада 16 еж')
    expect(normalizeMoySkladMatchText('  ёЛКА   №2  ')).toBe('елка 2')
    expect(normalizeMoySkladMatchText('   ')).toBe('')
  })
})

describe('автоподбор товаров для позиции состава', () => {
  it('находит дрип по стране и названию кофе, когда все слова входят в название товара', () => {
    const drip = product(1, 'Дрип пакет Бразилия Персикоп Мармелада', 'drips')
    expect(matchMoySkladItem(item('Бразилия', 'Персикоп Мармелада'), catalog([drip]))).toEqual({
      status: 'unique', candidates: [drip],
    })
  })

  it('находит товар по одному названию кофе без страны в названии', () => {
    const drip = product(1, 'Гуджи', 'drips')
    expect(matchMoySkladItem(item('Эфиопия', 'Гуджи'), catalog([drip]))).toEqual({
      status: 'unique', candidates: [drip],
    })
  })

  it('оставляет неоднозначность, если лучший уровень дал несколько товаров разной длины', () => {
    const short = product(1, 'Дрип Бразилия Персикоп Мармелада', 'drips')
    const long = product(2, 'Дрип пакет Бразилия Персикоп Мармелада', 'drips')
    const result = matchMoySkladItem(item('Бразилия', 'Персикоп Мармелада'), catalog([short, long]))
    expect(result.status).toBe('ambiguous')
    expect(result.candidates).toEqual([short, long])
  })

  it('не считает слабое совпадение, если на лучшем уровне ровно один товар', () => {
    const phrase = product(1, 'Дрип Бразилия Персикоп Мармелада', 'drips')
    const weaker = product(2, 'Дрип Мармелада Бразилия Персикоп', 'drips')
    const result = matchMoySkladItem(item('Бразилия', 'Персикоп Мармелада'), catalog([weaker, phrase]))
    expect(result).toEqual({ status: 'unique', candidates: [phrase] })
  })

  it('предпочитает точное название или артикул частичному совпадению', () => {
    const exact = product(1, 'Бразилия Персикоп Мармелада', 'drips', { article: 'brm-1' })
    const partial = product(2, 'Дрип пакет Бразилия Персикоп Мармелада', 'drips', { article: 'brm-2' })
    expect(matchMoySkladItem(item('', 'Бразилия / Персикоп Мармелада'), catalog([partial, exact]))).toEqual({
      status: 'unique', candidates: [exact],
    })
    expect(matchMoySkladItem(item('', 'BRM-1'), catalog([partial, exact]))).toEqual({
      status: 'unique', candidates: [exact],
    })
  })

  it('не использует снятые с продажи и исключённые товары', () => {
    const active = product(1, 'Гуджи', 'drips')
    const inactive = product(2, 'Гуджи', 'drips', { active: false })
    const excluded = product(3, 'Гуджи', 'drips')
    expect(matchMoySkladItem(item('Эфиопия', 'Гуджи'), catalog([inactive]))).toEqual({ status: 'none', candidates: [] })
    expect(matchMoySkladItem(item('Эфиопия', 'Гуджи'), catalog([active, inactive]), [active.id])).toEqual({ status: 'none', candidates: [] })
    expect(matchMoySkladItem(item('Эфиопия', 'Гуджи'), catalog([active, inactive, excluded]), [excluded.id])).toEqual({
      status: 'unique', candidates: [active],
    })
  })

  it('возвращает none для нерелевантных названий и пустого запроса', () => {
    const drip = product(1, 'Гуджи', 'drips')
    expect(matchMoySkladItem(item('Кения', 'Ньери'), catalog([drip]))).toEqual({ status: 'none', candidates: [] })
    expect(matchMoySkladItem(item('', '  '), catalog([drip]))).toEqual({ status: 'none', candidates: [] })
    expect(matchMoySkladItem(item('Эфиопия', 'Гуджи'), undefined)).toEqual({ status: 'none', candidates: [] })
  })

  it('не путает регистр, ё/е, лишние пробелы и знаки', () => {
    const drip = product(1, 'Дрип «Ёлка» — Бразилия', 'drips')
    expect(matchMoySkladItem(item('  БРАЗИЛИЯ ', ' елка '), catalog([drip]))).toEqual({
      status: 'unique', candidates: [drip],
    })
  })

  it('выбирает категорию по формату: дрипы и Мега — drips, СМОЛ 30/60 — smols, если они есть в словаре', () => {
    const drip = product(1, 'Смол Малина 30', 'drips')
    const smol = product(2, 'Смол Малина 30', 'smols')
    const products = catalog([drip, smol])
    expect(matchMoySkladItem(item('', 'Смол Малина 30', 'drip'), products)).toEqual({ status: 'unique', candidates: [drip] })
    expect(matchMoySkladItem(item('', 'Смол Малина 30', 'mega'), products)).toEqual({ status: 'unique', candidates: [drip] })
    expect(matchMoySkladItem(item('', 'Смол Малина 30', 'smol30'), products)).toEqual({ status: 'unique', candidates: [smol] })
    expect(matchMoySkladItem(item('', 'Смол Малина 30', 'smol60'), products)).toEqual({ status: 'unique', candidates: [smol] })
    // В словаре без товаров smols локальные лоты СМОЛ привязаны к товарам drips.
    expect(matchMoySkladItem(item('', 'Смол Малина 30', 'smol60'), catalog([drip]))).toEqual({ status: 'unique', candidates: [drip] })
  })
})

describe('автоподбор товара готового набора', () => {
  it('ищет только среди наборов и только по названию, не используя позиции-дрипы', () => {
    const drip = product(1, 'Утренний Бриз', 'drips')
    const set = product(2, 'Набор Утренний Бриз', 'sets')
    expect(matchMoySkladSet({ name: 'Утренний Бриз' }, catalog([set]))).toEqual({ status: 'unique', candidates: [set] })
    expect(matchMoySkladSet({ name: 'Утренний Бриз' }, catalog([drip]))).toEqual({ status: 'none', candidates: [] })
  })

  it('учитывает sourceName, если передан', () => {
    const set = product(1, 'Набор Утренний Бриз', 'sets')
    expect(matchMoySkladSet({ name: 'Старый заголовок', sourceName: 'Утренний Бриз' }, catalog([set]))).toEqual({
      status: 'unique', candidates: [set],
    })
  })

  it('оставляет неоднозначность при двух совпадениях на одном уровне', () => {
    const one = product(1, 'Набор Утро', 'sets')
    const two = product(2, 'Набор Утро Большой', 'sets')
    const result = matchMoySkladSet({ name: 'Утро' }, catalog([one, two]))
    expect(result.status).toBe('ambiguous')
    expect(result.candidates).toEqual([one, two])
  })

  it('предпочитает точное название или артикул, игнорируя исключённые и неактивные', () => {
    const exact = product(1, 'Набор Утро', 'sets', { article: 'set-01' })
    const partial = product(2, 'Набор Утро Большой', 'sets', { article: 'set-02' })
    const inactive = product(3, 'Набор Утро', 'sets', { active: false })
    expect(matchMoySkladSet({ name: 'набор   утро' }, catalog([partial, inactive, exact]))).toEqual({
      status: 'unique', candidates: [exact],
    })
    expect(matchMoySkladSet({ name: 'SET-01' }, catalog([partial, exact]))).toEqual({
      status: 'unique', candidates: [exact],
    })
    expect(matchMoySkladSet({ name: 'Набор Утро' }, catalog([partial, exact]), [exact.id])).toEqual({
      status: 'unique', candidates: [partial],
    })
  })

  it('возвращает none для пустого словаря и пустого названия', () => {
    expect(matchMoySkladSet({ name: 'Набор Утро' }, undefined)).toEqual({ status: 'none', candidates: [] })
    expect(matchMoySkladSet({ name: '   ' }, catalog([product(1, 'Набор Утро', 'sets')]))).toEqual({ status: 'none', candidates: [] })
  })
})
