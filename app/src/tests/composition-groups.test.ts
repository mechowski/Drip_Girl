import { describe, expect, it } from 'vitest'
import {
  COMPOSITION_GROUP_ORDER, countCompositionsByGroup, filterCompositionGroup, groupCompositions,
  matchesCompositionSearch, type SearchableComposition,
} from '@/domain/compositionGroups'

interface TestComposition extends SearchableComposition {
  id: string
  kind: string
}

const item = (country: string, coffeeName: string, id = `${country}-${coffeeName}`) => ({ id, country, coffeeName, formatId: 'drip' as const, quantityPerSet: 1 })

const composition = (id: string, kind: string, lots: Array<[string, string]> = [['Кения', 'Ньери']]): TestComposition => ({
  id, kind, name: `Набор ${id}`, items: lots.map(([country, coffeeName], index) => item(country, coffeeName, `${id}-${index}`)),
})

describe('groupCompositions: виды наборов и единый порядок групп', () => {
  it('разделяет ×6 и ×6 МЕГА и соблюдает тот же порядок, что и в сборке', () => {
    const list = [
      composition('assorti', 'x16', [['Кения', 'Ньери'], ['Перу', 'Чанчамайо'], ['Бразилия', 'Серрадо'], ['Эфиопия', 'Гуджи']]),
      composition('mega-1', 'mega6'),
      composition('x6-1', 'x6'),
      composition('smol-a', 'smolAssorti6'),
      composition('limit-1', 'limit'),
      composition('x30-1', 'x30'),
      composition('sub-1', 'subscription'),
      composition('mega-2', 'mega6'),
      composition('smol-6', 'smol6'),
      composition('x6-2', 'x6'),
      composition('x6-3', 'x6'),
    ]
    const groups = groupCompositions(list)

    expect(groups.map(({ kind }) => kind)).toEqual(COMPOSITION_GROUP_ORDER.filter((kind) => kind !== 'other'))
    expect(groups.map(({ label }) => label)).toEqual([
      '×6', '×6 МЕГА', '×16', '×30', 'Подписка', 'Лимитка', 'Смол ×6', 'Смол ассорти ×6',
    ])
    expect(groups.map(({ items }) => items.length)).toEqual([3, 2, 1, 1, 1, 1, 1, 1])
    const byKind = Object.fromEntries(groups.map(({ kind, items }) => [kind, items.map(({ id }) => id)]))
    expect(byKind.x6).toEqual(['x6-1', 'x6-2', 'x6-3'])
    expect(byKind.mega6).toEqual(['mega-1', 'mega-2'])
    expect(byKind).not.toHaveProperty('other')
  })

  it('помещает неизвестный, устаревший или отсутствующий формат в «Другое» в конце списка', () => {
    const groups = groupCompositions([
      composition('legacy', 'legacy'),
      composition('x6', 'x6'),
      composition('missing', undefined as unknown as string),
      composition('unknown', 'unknown'),
      composition('other', 'x30'),
    ])
    expect(groups.map(({ kind }) => kind)).toEqual(['x6', 'x30', 'other'])
    expect(groups.at(-1)).toMatchObject({ label: 'Другое' })
    expect(groups.at(-1)?.items.map(({ id }) => id)).toEqual(['legacy', 'missing', 'unknown'])
  })

  it('ассорти с несколькими лотами показывается один раз в своём типе и не размножается при подсчёте', () => {
    const assortment = composition('C', 'x16', [['Кения', 'Ньери'], ['Перу', 'Чанчамайо'], ['Бразилия', 'Серрадо'], ['Эфиопия', 'Гуджи']])
    const list = [...Array.from({ length: 3 }, (_, index) => composition(`x6-${index}`, 'x6')),
      ...Array.from({ length: 2 }, (_, index) => composition(`mega-${index}`, 'mega6')), assortment]
    const groups = groupCompositions(list)
    const x16 = groups.filter(({ kind }) => kind === 'x16')

    expect(x16).toHaveLength(1)
    expect(x16[0].items).toHaveLength(1)
    expect(x16[0].items.map(({ id }) => id)).toEqual(['C'])
    // Список/экспорт плоским обходом групп содержит каждый состав один раз.
    const flattenedIds = groups.flatMap(({ items }) => items.map(({ id }) => id))
    expect(flattenedIds).toHaveLength(list.length)
    expect(new Set(flattenedIds).size).toBe(list.length)
    expect(flattenedIds.filter((id) => id === 'C')).toHaveLength(1)

    const counts = countCompositionsByGroup(list)
    expect(counts.x6).toBe(3)
    expect(counts.mega6).toBe(2)
    expect(counts.x16).toBe(1)
    expect(counts.other).toBe(0)
    expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(6)
    expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(list.length)
  })

  it('считает каждый состав ровно один раз, даже если у него несколько одинаковых по стране лотов', () => {
    const list = [
      composition('assorti', 'x16', [['Кения', 'Ньери'], ['Кения', 'Гатхайти'], ['Кения', 'Киангуи'], ['Кения', 'Мачакос']]),
      composition('plain', 'x6', [['Кения', 'Ньери']]),
    ]
    expect(countCompositionsByGroup(list)).toMatchObject({ x6: 1, x16: 1 })
    expect(Object.values(countCompositionsByGroup(list)).reduce((sum, count) => sum + count, 0)).toBe(2)
    const x16 = groupCompositions(list).find(({ kind }) => kind === 'x16')!
    expect(filterCompositionGroup(x16, 'Кения').items.map(({ id }) => id)).toEqual(['assorti'])
  })
})

describe('поиск по названию и лотам внутри группы', () => {
  const assortment = {
    ...composition('C', 'x16', [['Кения', 'Ньери'], ['Перу', 'Чанчамайо']]),
    name: 'Ассорти утро',
    sourceName: 'Утренний выпуск',
  }
  const group = groupCompositions([assortment]).find(({ kind }) => kind === 'x16')!

  it('находит состав по названию, стране и кофе, в том числе по паре «страна / кофе»', () => {
    expect(matchesCompositionSearch(assortment, 'утро')).toBe(true)
    expect(matchesCompositionSearch(assortment, 'УТРЕННИЙ')).toBe(true)
    expect(matchesCompositionSearch(assortment, 'кения')).toBe(true)
    expect(matchesCompositionSearch(assortment, 'ньери')).toBe(true)
    expect(matchesCompositionSearch(assortment, 'Кения / Ньери')).toBe(true)
    expect(matchesCompositionSearch(assortment, 'перу чанчамайо')).toBe(true)
    expect(matchesCompositionSearch(assortment, 'колумбия')).toBe(false)
    expect(matchesCompositionSearch(assortment, '')).toBe(true)
    expect(matchesCompositionSearch(assortment, '   ')).toBe(true)
  })

  it('не размножает ассорти, если запрос совпал с несколькими его лотами', () => {
    for (const query of ['Кения', 'Перу', 'Кения / Ньери', 'ассорти']) {
      const filtered = filterCompositionGroup(group, query)
      expect(filtered.items.map(({ id }) => id)).toEqual(['C'])
      expect(filtered.label).toBe('×16')
    }
    expect(filterCompositionGroup(group, 'Бразилия').items).toEqual([])
    expect(filterCompositionGroup(group, '').items).toBe(group.items)
    // Исходная группа не мутирует после поиска.
    expect(group.items).toHaveLength(1)
  })

  it('поиск по лотам не смешивает виды: находит только внутри своей группы', () => {
    const groups = groupCompositions([
      composition('x6-kenya', 'x6', [['Кения', 'Ньери']]),
      composition('mega-peru', 'mega6', [['Перу', 'Чанчамайо']]),
      assortment,
    ])
    const found = groups.map((entry) => filterCompositionGroup(entry, 'Кения')).filter((entry) => entry.items.length > 0)
    expect(found.map(({ kind }) => kind)).toEqual(['x6', 'x16'])
    expect(found.map(({ items }) => items.map(({ id }) => id))).toEqual([['x6-kenya'], ['C']])
  })
})
