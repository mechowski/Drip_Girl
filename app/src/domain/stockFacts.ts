import type { MoySkladProduct, StockFact } from './types'

const isoDate = /^\d{4}-\d{2}-\d{2}$/

function isCalendarDate(value: string): boolean {
  if (!isoDate.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function cleanText(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`Поле «${label}» должно быть строкой`)
  const text = value.trim()
  if (!text) return undefined
  if (text.length > 120) throw new Error(`Поле «${label}» слишком длинное`)
  return text
}

function cleanDate(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !isCalendarDate(value.trim())) {
    throw new Error(`Укажите корректную дату в поле «${label}»`)
  }
  return value.trim()
}

export function normalizeStockFact(input: unknown): StockFact {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Укажите данные карточки товара')
  }
  const value = input as Record<string, unknown>
  const allowed = new Set(['workshopQuantity', 'workshopDate', 'workshopAddress', 'warehouseDate', 'warehouseAddress'])
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`Неизвестное поле карточки: ${key}`)
  const rawQuantity = value.workshopQuantity
  let workshopQuantity: number | undefined
  if (rawQuantity !== undefined && rawQuantity !== null && rawQuantity !== '') {
    if (typeof rawQuantity !== 'number' || !Number.isSafeInteger(rawQuantity) || rawQuantity < 0) {
      throw new Error('Фактическое количество в цеху должно быть целым неотрицательным числом')
    }
    workshopQuantity = rawQuantity
  }
  const fact: StockFact = {}
  if (workshopQuantity !== undefined) fact.workshopQuantity = workshopQuantity
  const workshopDate = cleanDate(value.workshopDate, 'Дата цеха')
  if (workshopDate) fact.workshopDate = workshopDate
  const workshopAddress = cleanText(value.workshopAddress, 'Адрес цеха')
  if (workshopAddress) fact.workshopAddress = workshopAddress
  const warehouseDate = cleanDate(value.warehouseDate, 'Дата дальнего склада')
  if (warehouseDate) fact.warehouseDate = warehouseDate
  const warehouseAddress = cleanText(value.warehouseAddress, 'Адрес дальнего склада')
  if (warehouseAddress) fact.warehouseAddress = warehouseAddress
  return fact
}

export function stockFactIsEmpty(fact: StockFact): boolean {
  return fact.workshopQuantity === undefined && !fact.workshopDate && !fact.workshopAddress
    && !fact.warehouseDate && !fact.warehouseAddress
}

export interface StockFactAmounts {
  workshop: number
  ms: number | null
  warehouse: number | null
  total: number | null
  overMs: boolean
}

// Дальний склад считается как остаток МоегоСклада за вычетом факта в цеху.
export function stockFactAmounts(msQuantity: number | null | undefined, workshopQuantity?: number): StockFactAmounts {
  const workshop = Number.isSafeInteger(workshopQuantity) && workshopQuantity! >= 0 ? workshopQuantity! : 0
  const ms = msQuantity === null || msQuantity === undefined || !Number.isFinite(msQuantity) ? null : msQuantity
  if (ms === null) return { workshop, ms: null, warehouse: null, total: workshop, overMs: false }
  const availableMs = Math.max(0, Math.trunc(ms))
  const warehouse = Math.max(0, availableMs - workshop)
  return { workshop, ms, warehouse, total: workshop + warehouse, overMs: workshop > availableMs }
}

function stockFactTypeLabel(value: string): string | null {
  const normalized = value.toLocaleLowerCase('ru').replace(/[×x]/g, 'х').replace(/\s+/g, ' ').trim()
  if (/^х?6 мега$/.test(normalized)) return 'МЕГА'
  if (/^х?6$/.test(normalized)) return 'Х6'
  if (/^х?16$/.test(normalized)) return 'Х16'
  if (/^х?30$/.test(normalized)) return 'Х30'
  if (/сорт 1$/.test(normalized)) return 'Сорт 1'
  if (normalized === 'наборы дрипов' || normalized === 'наборы') return 'Наборы'
  return null
}

export function stockFactType(product: Pick<MoySkladProduct, 'name' | 'group' | 'categories'>): string {
  const segments = product.group.split('/').map(part => part.trim()).filter(Boolean)
  for (let index = segments.length - 1; index >= 0; index--) {
    const label = stockFactTypeLabel(segments[index])
    if (label) return label
  }
  if (product.categories.includes('drips')) return /^мега(?:\s|$)/i.test(product.name) ? 'МЕГА' : 'Дрип'
  return segments.at(-1) || 'Прочее'
}

export function formatStockFactDate(value?: string): string {
  return value ? value.split('-').reverse().join('.') : '—'
}
