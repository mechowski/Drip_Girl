import { uid } from './ids'
import type { FormatId, PurposeDefinition } from './types'

// Служебный ключ виртуальных партий остатка МоегоСклада. В справочник
// назначений не входит и при переименованиях не меняется.
export const EXTERNAL_STOCK_PURPOSE = 'moysklad-stock'
export const PRIVATE_LABEL_PURPOSE = 'stm'
export const PURPOSE_NAME_MAX_LENGTH = 40

const normalizeLegacyName = (value: string) => value.trim().toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ')

const STANDARD_PURPOSES: Array<{ key: string; name: string; legacy: string[] }> = [
  { key: 'x6', name: '×6', legacy: ['×6', 'x6'] },
  { key: 'x16', name: '×16', legacy: ['×16', 'x16'] },
  { key: 'x30', name: '×30', legacy: ['×30', 'x30'] },
  { key: 'stm', name: 'СТМ', legacy: ['СТМ', 'стм'] },
  { key: 'mega', name: 'Мега', legacy: ['Мега', 'мега'] },
  { key: 'subscription', name: 'Подписка', legacy: ['Подписка', 'подписка'] },
  { key: 'limit', name: 'Лимитка', legacy: ['Лимита', 'Лимитка'] },
  { key: 'smol30', name: '30 г', legacy: ['30 г', '30г'] },
  { key: 'smol60', name: '60 г', legacy: ['60 г', '60г'] },
]

const legacyNameToStandard = new Map<string, { key: string; name: string }>()
for (const entry of STANDARD_PURPOSES) {
  for (const alias of entry.legacy) legacyNameToStandard.set(normalizeLegacyName(alias), { key: entry.key, name: entry.name })
}

export function purposeName(purposes: readonly PurposeDefinition[], key: string): string {
  const found = purposes.find((item) => item.key === key)
  if (found) return found.name
  if (key === EXTERNAL_STOCK_PURPOSE) return 'МойСклад'
  return key
}

export function purposeLabeler(purposes: readonly PurposeDefinition[]) {
  return (key: string) => purposeName(purposes, key)
}

// Сопоставляет сохранённое значение назначения с ключом справочника: новые
// записи уже содержат ключ, старые (и конфигурация МоегоСклада) — название.
export function resolvePurposeKey(purposes: readonly PurposeDefinition[], value: string): string | undefined {
  const trimmed = value.trim()
  if (purposes.some((item) => item.key === trimmed)) return trimmed
  if (trimmed === 'МойСклад' || trimmed === EXTERNAL_STOCK_PURPOSE) return EXTERNAL_STOCK_PURPOSE
  const normalized = normalizeLegacyName(trimmed)
  const match = purposes.find((item) => normalizeLegacyName(item.name) === normalized)
  if (match) return match.key
  if (normalized === 'лимита' || normalized === 'лимитка') return purposes.find(item => item.key === 'limit')?.key
}

export function validatePurposeName(purposes: readonly PurposeDefinition[], currentKey: string | undefined, rawName: string): string | null {
  const name = rawName.trim()
  if (!name) return 'Введите название назначения'
  if (name.length > PURPOSE_NAME_MAX_LENGTH) return `Название назначения не должно быть длиннее ${PURPOSE_NAME_MAX_LENGTH} символов`
  const duplicate = purposes.find((item) => item.key !== currentKey && normalizeLegacyName(item.name) === normalizeLegacyName(name))
  if (duplicate) {
    return `Назначение «${duplicate.name}» уже есть. Переименование не объединяет разные остатки — выберите другое название.`
  }
  return null
}

export interface PurposeUsage {
  lots: number
  tasks: number
  inventory: number
  reservations: number
  expectedReservations: number
  entries: number
}

interface PurposeUsageData {
  allocations: Array<{ lotId: string; formatId: FormatId; purpose: string }>
  productionTasks: Array<{ lotId: string; formatId: FormatId; purpose?: string }>
  inventory: Array<{ id: string; purpose: string }>
  reservations: Array<{ inventoryLotId: string; status: string }>
  expectedReservations: Array<{ purpose: string }>
  productionEntries: Array<{ purposeQuantities?: Record<string, number> }>
}

// Сколько связанных записей ссылается на назначение. Название хранится только
// в справочнике, поэтому переименование меняет подпись во всех этих местах.
export function purposeUsage(data: PurposeUsageData, key: string): PurposeUsage {
  const lots = new Set(data.allocations.filter((item) => item.purpose === key).map((item) => item.lotId))
  const inventoryIds = new Set(data.inventory.filter((item) => item.purpose === key).map((item) => item.id))
  const tasks = data.productionTasks.filter((task) => task.purpose === key || (task.purpose === undefined
    && data.allocations.some((item) => item.lotId === task.lotId && item.formatId === task.formatId && item.purpose === key))).length
  return {
    lots: lots.size,
    tasks,
    inventory: inventoryIds.size,
    reservations: data.reservations.filter((item) => item.status === 'active' && inventoryIds.has(item.inventoryLotId)).length,
    expectedReservations: data.expectedReservations.filter((item) => item.purpose === key).length,
    entries: data.productionEntries.filter((item) => (item.purposeQuantities?.[key] ?? 0) > 0).length,
  }
}

export interface LegacyPurposesInput {
  settings: { purposes?: unknown }
  allocations?: Array<{ purpose?: string }>
  productionTasks?: Array<{ purpose?: string }>
  inventory?: Array<{ purpose?: string; moySkladKey?: string; sourceLotId?: string; formatId?: string }>
  expectedReservations?: Array<{ purpose?: string }>
  productionEntries?: Array<{ purposeQuantities?: Record<string, number> }>
  inventoryTransactions?: Array<{ fromPurpose?: string; toPurpose?: string }>
  dailyReports?: Array<{ produced?: Array<{ purposeQuantities?: Record<string, number> }> }>
}

// Переносит старые названия назначений в постоянные ключи. Стандартные
// назначения получают заранее заданные ключи, пользовательские — собственные.
// Функция не мутирует входные массивы и пригодна и для Dexie, и для резервных
// копий, и для серверной миграции.
export function migrateLegacyPurposes<T extends LegacyPurposesInput>(input: T): T {
  const usedKeys = new Set<string>()
  const nameToKey = new Map<string, string>()
  const catalog: PurposeDefinition[] = []

  const legacyPurposes = Array.isArray(input.settings.purposes) ? input.settings.purposes : []
  for (const entry of legacyPurposes) {
    if (typeof entry === 'string') {
      const normalized = normalizeLegacyName(entry)
      if (!normalized || nameToKey.has(normalized)) continue
      const standard = legacyNameToStandard.get(normalized)
      if (standard && !usedKeys.has(standard.key)) {
        usedKeys.add(standard.key)
        catalog.push({ key: standard.key, name: standard.name })
        nameToKey.set(normalized, standard.key)
      } else {
        const key = `custom-${uid()}`
        usedKeys.add(key)
        catalog.push({ key, name: entry.trim() })
        nameToKey.set(normalized, key)
      }
    } else if (entry && typeof entry === 'object') {
      const item = entry as Partial<PurposeDefinition>
      if (typeof item.key !== 'string' || typeof item.name !== 'string' || !item.key.trim() || !item.name.trim() || usedKeys.has(item.key)) continue
      usedKeys.add(item.key)
      catalog.push({ key: item.key, name: item.name })
      nameToKey.set(normalizeLegacyName(item.name), item.key)
    }
  }

  const mapValue = (value: string): string => {
    if (usedKeys.has(value)) return value
    const normalized = normalizeLegacyName(value)
    const known = nameToKey.get(normalized)
    if (known) return known
    if (normalized === 'мойсклад' || normalized === EXTERNAL_STOCK_PURPOSE) return EXTERNAL_STOCK_PURPOSE
    const standard = legacyNameToStandard.get(normalized)
    let key: string
    if (standard && !usedKeys.has(standard.key)) {
      key = standard.key
      usedKeys.add(key)
      catalog.push({ key, name: standard.name })
    } else {
      key = `custom-${uid()}`
      usedKeys.add(key)
      catalog.push({ key, name: value.trim() || 'Без названия' })
    }
    nameToKey.set(normalized, key)
    return key
  }

  const mapQuantities = (quantities?: Record<string, number>) => {
    if (!quantities) return quantities
    const next: Record<string, number> = {}
    for (const [purpose, amount] of Object.entries(quantities)) {
      const key = mapValue(purpose)
      next[key] = (next[key] ?? 0) + amount
    }
    return next
  }

  const result: LegacyPurposesInput = { ...input, settings: { ...input.settings, purposes: catalog } }
  if (input.allocations) result.allocations = input.allocations.map((row) => row.purpose === undefined ? row : { ...row, purpose: mapValue(row.purpose) })
  if (input.productionTasks) result.productionTasks = input.productionTasks.map((row) => row.purpose === undefined ? row : { ...row, purpose: mapValue(row.purpose) })
  if (input.inventory) {
    result.inventory = input.inventory.map((row) => {
      if (row.purpose === undefined) return row
      const purpose = mapValue(row.purpose)
      // Внешние партии хранят ключ сопоставления строкой JSON с назначением внутри.
      const moySkladKey = row.moySkladKey !== undefined && row.sourceLotId && row.formatId
        ? JSON.stringify([row.sourceLotId, row.formatId, purpose]) : row.moySkladKey
      return { ...row, purpose, ...(row.moySkladKey !== undefined && { moySkladKey }) }
    })
  }
  if (input.expectedReservations) result.expectedReservations = input.expectedReservations.map((row) => row.purpose === undefined ? row : { ...row, purpose: mapValue(row.purpose) })
  if (input.productionEntries) {
    result.productionEntries = input.productionEntries.map((row) => row.purposeQuantities === undefined ? row : { ...row, purposeQuantities: mapQuantities(row.purposeQuantities) })
  }
  if (input.inventoryTransactions) {
    result.inventoryTransactions = input.inventoryTransactions.map((row) => ({
      ...row,
      ...(row.fromPurpose !== undefined && { fromPurpose: mapValue(row.fromPurpose) }),
      ...(row.toPurpose !== undefined && { toPurpose: mapValue(row.toPurpose) }),
    }))
  }
  if (input.dailyReports) {
    result.dailyReports = input.dailyReports.map((report) => report.produced
      ? { ...report, produced: report.produced.map((entry) => entry.purposeQuantities === undefined ? entry : { ...entry, purposeQuantities: mapQuantities(entry.purposeQuantities) }) }
      : report)
  }
  return result as T
}
