export type StockSortDirection = 'asc' | 'desc'

export interface StockSortState<K extends string = string> {
  key: K
  direction: StockSortDirection
}

// Первое нажатие по новому заголовку включает возрастание, повторное нажатие
// по тому же — переключает направление. Так сортировка предсказуема и с клавиатуры.
export function nextStockSort<K extends string>(current: StockSortState<K> | null | undefined, key: K): StockSortState<K> {
  if (!current || current.key !== key) return { key, direction: 'asc' }
  return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

function isUnknown(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value))
}

function compareKnown(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') return left < right ? -1 : left > right ? 1 : 0
  return String(left).localeCompare(String(right), 'ru')
}

// Сравнение значений одной колонки: числа — числами, строки — по русской локали.
// Неизвестные значения возвращают +1, поэтому вызывающий код удерживает их в конце
// независимо от направления. ID используется только для детерминированного равенства.
export function compareStockValues(left: unknown, right: unknown): number {
  const leftUnknown = isUnknown(left)
  const rightUnknown = isUnknown(right)
  if (leftUnknown || rightUnknown) return leftUnknown === rightUnknown ? 0 : leftUnknown ? 1 : -1
  return compareKnown(left, right)
}

export function sortStockRows<T>(
  rows: readonly T[],
  value: (row: T) => unknown,
  direction: StockSortDirection,
  id: (row: T) => string,
): T[] {
  const sign = direction === 'asc' ? 1 : -1
  return [...rows].sort((leftRow, rightRow) => {
    const left = value(leftRow)
    const right = value(rightRow)
    const leftUnknown = isUnknown(left)
    const rightUnknown = isUnknown(right)
    if (leftUnknown || rightUnknown) {
      if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1
      return id(leftRow).localeCompare(id(rightRow), 'ru')
    }
    return (compareKnown(left, right) * sign) || id(leftRow).localeCompare(id(rightRow), 'ru')
  })
}
