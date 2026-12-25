import { describe, expect, it } from 'vitest'
import { nextStockSort, sortStockRows } from '@/domain/stockSorting'

type Row = { id: string; value?: number | string | null }

function sortValues(rows: readonly Row[], direction: 'asc' | 'desc') {
  return sortStockRows(rows, row => row.value, direction, row => row.id).map(row => row.value)
}

describe('сортировка строк стока', () => {
  it('сортирует числа как числа, а не как строки', () => {
    const rows: Row[] = [2, 10, 100, 10, null, undefined].map((value, index) => ({ id: `id-${index}`, value }))
    expect(sortValues(rows, 'asc')).toEqual([2, 10, 10, 100, null, undefined])
    expect(sortValues(rows, 'desc')).toEqual([100, 10, 10, 2, null, undefined])
  })

  it('считает ноль известным значением, а null и undefined всегда оставляет в конце', () => {
    const rows: Row[] = [{ id: 'zero', value: 0 }, { id: 'unknown-a', value: null }, { id: 'two', value: 2 }, { id: 'unknown-b', value: undefined }]
    expect(sortValues(rows, 'asc')).toEqual([0, 2, null, undefined])
    expect(sortValues(rows, 'desc')).toEqual([2, 0, null, undefined])
  })

  it('сортирует русские названия по localeCompare ru', () => {
    const rows = ['Яблоко', 'ёж', 'Арбуз', 'Ель', 'Ёлка'].map((value, index) => ({ id: `id-${index}`, value }))
    expect(sortValues(rows, 'asc')).toEqual(['Арбуз', 'ёж', 'Ёлка', 'Ель', 'Яблоко'])
    expect(sortValues(rows, 'desc')).toEqual(['Яблоко', 'Ель', 'Ёлка', 'ёж', 'Арбуз'])
  })

  it('при равном значении сортирует по ID и не меняет исходный массив', () => {
    const rows: Row[] = [
      { id: 'b', value: 10 }, { id: 'a', value: 10 },
      { id: 'd', value: null }, { id: 'c', value: null }, { id: 'e', value: 2 },
    ]
    const source = [...rows]
    expect(sortStockRows(rows, row => row.value, 'asc', row => row.id).map(row => row.id))
      .toEqual(['e', 'a', 'b', 'c', 'd'])
    expect(sortStockRows(rows, row => row.value, 'desc', row => row.id).map(row => row.id))
      .toEqual(['a', 'b', 'e', 'c', 'd'])
    expect(rows).toEqual(source)
  })

  it('выбирает новый столбец по возрастанию и переключает направление повторным нажатием', () => {
    expect(nextStockSort(null, 'quantity')).toEqual({ key: 'quantity', direction: 'asc' })
    expect(nextStockSort({ key: 'quantity', direction: 'asc' }, 'quantity')).toEqual({ key: 'quantity', direction: 'desc' })
    expect(nextStockSort({ key: 'quantity', direction: 'desc' }, 'quantity')).toEqual({ key: 'quantity', direction: 'asc' })
    expect(nextStockSort({ key: 'quantity', direction: 'desc' }, 'name')).toEqual({ key: 'name', direction: 'asc' })
  })
})
