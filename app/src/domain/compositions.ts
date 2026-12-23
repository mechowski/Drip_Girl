import { coffeeKey, exactCoffeeKey, strictCoffeeName, validateCompositionItems } from './calculations'
import { purposeName } from './purposes'
import type { AppSettings, CoffeeAlias, CompositionItem, FormatDefinition, FormatId, ImportedComposition, ManualComposition, ManualCompositionKind, MoySkladCatalog } from './types'

export const localCsvName = 'Локальный CSV'

export const MANUAL_COMPOSITION_KINDS: readonly ManualCompositionKind[] = ['x6', 'mega6', 'subscription', 'limit', 'smol6', 'smolAssorti6']

export function isSingleLotSet(kind: ManualComposition['kind'] | ImportedComposition['kind']): boolean {
  return kind === 'x6' || kind === 'mega6' || kind === 'smol6'
}

// Форматы пакетов, допустимые внутри каждого вида ручного состава.
export function compositionItemFormatIds(kind: ManualCompositionKind): readonly FormatId[] {
  switch (kind) {
    case 'x6':
    case 'subscription': return ['drip']
    case 'mega6': return ['mega']
    case 'limit': return ['drip', 'mega']
    case 'smol6':
    case 'smolAssorti6': return ['smol30', 'smol60']
  }
}

// Поле формата доступно для выбора внутри разрешённых форматов вида набора.
export function canEditCompositionItemFormat(kind: ManualCompositionKind): boolean {
  return kind === 'limit' || kind === 'smol6' || kind === 'smolAssorti6'
}

// Позиции можно добавлять, удалять и менять их количество пакетов.
export function hasVariableCompositionItems(kind: ManualCompositionKind): boolean {
  return kind === 'limit' || kind === 'smolAssorti6'
}

function formatTitle(formats: readonly FormatDefinition[], id: FormatId, fallback: string): string {
  return formats.find((format) => format.id === id)?.name.trim() || fallback
}

// Единая подпись вида состава для ручного редактора, списка составов, сборки и
// выработки. Названия назначений и форматов берутся из настроек (справочников
// админпанели), поэтому переименование в админке сразу видно везде.
export function compositionKindLabel(kind: string, settings: Pick<AppSettings, 'purposes' | 'formats'>): string {
  switch (kind) {
    case 'x6': return `${formatTitle(settings.formats, 'drip', 'Обычный дрип')} ${purposeName(settings.purposes, 'x6')}`
    case 'mega6': return `${purposeName(settings.purposes, 'mega')} ×6`
    case 'x16': return purposeName(settings.purposes, 'x16')
    case 'x30': return purposeName(settings.purposes, 'x30')
    case 'subscription': return purposeName(settings.purposes, 'subscription')
    case 'limit': return purposeName(settings.purposes, 'limit')
    case 'smol6': return 'Смол ×6'
    case 'smolAssorti6': return 'Смол ассорти ×6'
    case 'unknown': return 'Формат неизвестен'
    default: return kind
  }
}

export type CsvImportChoice = { action: 'add' | 'skip' } | { action: 'update'; targetId: string }
export type CsvImportSelection = CsvImportChoice & { composition: ImportedComposition }

export function matchingCsvCompositions(input: ImportedComposition, candidates: ImportedComposition[]) {
  const name = strictCoffeeName(input.name)
  return candidates.filter(candidate => !candidate.removed && candidate.sheetConnectionId === input.sheetConnectionId &&
    candidate.kind === input.kind && candidate.sheetName === input.sheetName &&
    strictCoffeeName(candidate.sourceName ?? candidate.name) === name)
}

export function resolveCoffeeAlias(item: CompositionItem, aliases: CoffeeAlias[]): string | undefined {
  const exact = exactCoffeeKey(item.country, item.coffeeName)
  const exactMatches = aliases.filter((alias) => exactCoffeeKey(alias.importedCountry, alias.importedName) === exact)
  const folded = coffeeKey(item.country, item.coffeeName)
  const matches = exactMatches.length ? exactMatches : aliases.filter((alias) => coffeeKey(alias.importedCountry, alias.importedName) === folded)
  const ids = [...new Set(matches.map((alias) => alias.inventoryLotId))]
  return ids.length === 1 ? ids[0] : undefined
}

export function validateManualComposition(name: string, kind: ManualComposition['kind'], items: CompositionItem[]): void {
  if (!name.trim()) throw new Error('Укажите название набора')
  const error = validateCompositionItems(items)
  if (error) throw new Error(error)
  if (items.some((item) => !Number.isSafeInteger(item.quantityPerSet))) throw new Error('Количество пакетов слишком велико')
  const allowedFormats = compositionItemFormatIds(kind)
  if (items.some((item) => !allowedFormats.includes(item.formatId))) {
    if (kind === 'smol6') throw new Error('Смол ×6: доступны только форматы СМОЛ 30 г и СМОЛ 60 г')
    if (kind === 'smolAssorti6') throw new Error('Смол ассорти ×6: доступны только форматы СМОЛ 30 г и СМОЛ 60 г')
    throw new Error(kind === 'x6' ? 'Выберите один лот по шесть обычных дрипов' : kind === 'mega6' ? 'Выберите один лот по шесть пакетов Мега' : 'Для сборки доступны обычные дрипы и Мега')
  }
  if (kind === 'subscription') {
    const identities = new Set(items.map((item) => item.inventoryLotId ?? exactCoffeeKey(item.country, item.coffeeName)))
    if (items.length !== 6 || identities.size !== 6 || items.some((item) => item.quantityPerSet !== 5 || item.formatId !== 'drip')) {
      throw new Error('Подписка: шесть разных лотов по пять обычных дрипов')
    }
  } else if (kind === 'smol6') {
    if (items.length !== 1 || items[0].quantityPerSet !== 6) throw new Error('Смол ×6: выберите один лот и шесть пакетов СМОЛ')
  } else if (kind === 'smolAssorti6') {
    if (items.reduce((sum, item) => sum + item.quantityPerSet, 0) !== 6) {
      throw new Error('Смол ассорти ×6: сумма пакетов в позициях должна быть равна 6')
    }
  } else if (isSingleLotSet(kind)) {
    if (items.length !== 1 || items[0].quantityPerSet !== 6 || items[0].formatId !== (kind === 'x6' ? 'drip' : 'mega')) {
      throw new Error(kind === 'x6' ? 'Выберите один лот по шесть обычных дрипов' : 'Выберите один лот по шесть пакетов Мега')
    }
  }
}

export function singleLotSetName(kind: ManualComposition['kind'], item?: Pick<CompositionItem, 'country' | 'coffeeName'>): string | undefined {
  if (!isSingleLotSet(kind)) return undefined
  if (!item?.country.trim() || !item.coffeeName.trim()) return ''
  return [item.country === 'МойСклад' ? '' : item.country.trim(), item.coffeeName.trim(), 'х6'].filter(Boolean).join(' ')
}

export function moySkladSetName(composition: Pick<ManualComposition | ImportedComposition, 'moySkladProductId'>, catalog?: MoySkladCatalog): string | undefined {
  if (!composition.moySkladProductId) return undefined
  return catalog?.products.find(product => product.id === composition.moySkladProductId && product.categories.includes('sets'))?.name
}

export function validateImportedComposition(name: string, kind: ImportedComposition['kind'], items: CompositionItem[]): void {
  if (!name.trim()) throw new Error('Укажите название набора')
  const error = validateCompositionItems(items)
  if (error) throw new Error(error)
  const [lotCount, quantity] = kind === 'x16' ? [4, 4] : [3, 10]
  const identities = new Set(items.map((item) => item.inventoryLotId ?? exactCoffeeKey(item.country, item.coffeeName)))
  if (items.length !== lotCount || identities.size !== lotCount || items.some((item) => item.formatId !== 'drip' || item.quantityPerSet !== quantity)) {
    throw new Error(`Выберите ${lotCount} разных лота по ${quantity} обычных дрипов`)
  }
}
