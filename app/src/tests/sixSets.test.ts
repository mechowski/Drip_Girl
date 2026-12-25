import { expect, test } from 'vitest'
import { sixSets } from '../domain/sixSets'
import type { MoySkladProduct } from '../domain/types'

function product(id: string, name: string, group = ''): MoySkladProduct {
  return { id, name, group, active: true, categories: [group ? 'sets' : 'drips'], unit: 'шт.', article: id, type: 'product' }
}

const root = 'Готовая продукция/Наборы дрипов/'
const products = [
  product('a', 'Набор дрипов Кения', root + 'х6'),
  product('b', 'Набор дрипов Кения', root + '×6 МЕГА'),
  product('c', 'Дрип пакет Кения'),
  product('d', 'Дрип пакет Кения Мега'),
  product('e', 'Набор дрипов Кения', root + 'х16'),
  product('f', 'Набор дрипов Кения', 'Другое/х6'),
]

test('две группы разделяют обычные дрипы и МЕГА, исключают существующий состав', () => {
  expect(sixSets(products, [], []).map(row => row.match?.id)).toEqual(['c', 'd'])
  const rows = sixSets(products, [{ kind: 'x6', moySkladProductId: 'a', name: 'Старое название' }], ['d'])
  expect(rows).toHaveLength(1)
  expect(rows[0].kind).toBe('mega6')
  expect(rows[0].candidates).toEqual([])
})

test('несколько совпадений оставляют выбор пользователю', () => {
  const [row] = sixSets([...products, product('g', 'Дрип-пакет Кения')], [], [])
  expect(row.match).toBeUndefined()
  expect(row.candidates.map(item => item.id)).toEqual(['c', 'g'])
})
