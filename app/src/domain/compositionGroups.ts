// Единая группировка наборов по виду для «Сборки» и «Составов».
// Вид берётся из данных самого набора; неизвестные и старые значения
// попадают в «Другое», чтобы не смешиваться с ×6 и ×6 МЕГА.

import { normalizeCoffeeName } from './calculations'
import type { CompositionItem, PurposeDefinition } from './types'

export const COMPOSITION_KIND_ORDER = ['x6', 'mega6', 'x16', 'x30', 'subscription', 'limit', 'smol6', 'smolAssorti6'] as const

export type KnownCompositionKind = (typeof COMPOSITION_KIND_ORDER)[number]
export type CompositionGroupKey = KnownCompositionKind | 'other'

export const COMPOSITION_GROUP_ORDER: readonly CompositionGroupKey[] = [...COMPOSITION_KIND_ORDER, 'other']

const GROUP_LABELS: Record<CompositionGroupKey, string> = {
  x6: '×6',
  mega6: '×6 МЕГА',
  x16: '×16',
  x30: '×30',
  subscription: 'Подписка',
  limit: 'Лимитка',
  smol6: 'Смол ×6',
  smolAssorti6: 'Смол ассорти ×6',
  other: 'Другое',
}

const KNOWN_KINDS: ReadonlySet<string> = new Set(COMPOSITION_KIND_ORDER)

export function isKnownCompositionKind(value: unknown): value is KnownCompositionKind {
  return typeof value === 'string' && KNOWN_KINDS.has(value)
}

export function compositionGroupKey(kind: unknown): CompositionGroupKey {
  return isKnownCompositionKind(kind) ? kind : 'other'
}

export function compositionGroupLabel(kind: unknown, purposes: readonly PurposeDefinition[] = []): string {
  const key = compositionGroupKey(kind)
  if (key === 'x6' || key === 'x16' || key === 'x30' || key === 'limit' || key === 'subscription') {
    return purposes.find(item => item.key === key)?.name ?? GROUP_LABELS[key]
  }
  return GROUP_LABELS[key]
}

export interface CompositionGroup<T> {
  kind: CompositionGroupKey
  label: string
  items: T[]
}

// Каждый состав попадает ровно в одну группу своего вида: ассорти с
// несколькими лотами не размножается по лотам и не меняет счётчики.
// Пустые группы не возвращаются; порядок групп всегда фиксированный.
export function groupCompositions<T extends { kind?: unknown }>(compositions: readonly T[], purposes?: readonly PurposeDefinition[]): CompositionGroup<T>[] {
  const buckets = new Map<CompositionGroupKey, T[]>()
  for (const composition of compositions) {
    const key = compositionGroupKey(composition.kind)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(composition)
    else buckets.set(key, [composition])
  }
  return COMPOSITION_GROUP_ORDER.flatMap((kind) => {
    const items = buckets.get(kind)
    return items?.length ? [{ kind, label: compositionGroupLabel(kind, purposes), items }] : []
  })
}

export function countCompositionsByGroup<T extends { kind?: unknown }>(compositions: readonly T[]): Record<CompositionGroupKey, number> {
  const counts = Object.fromEntries(COMPOSITION_GROUP_ORDER.map((kind) => [kind, 0])) as Record<CompositionGroupKey, number>
  for (const composition of compositions) counts[compositionGroupKey(composition.kind)] += 1
  return counts
}

export interface SearchableComposition {
  name: string
  sourceName?: string
  items: ReadonlyArray<Pick<CompositionItem, 'country' | 'coffeeName'>>
}

// Поиск идёт по названию набора и по лотам из позиций состава:
// страна, название кофе и пара «страна / кофе». Регистр и «ё» не важны.
export function compositionSearchText(composition: SearchableComposition): string {
  const lots = composition.items.flatMap((item) => [item.country, item.coffeeName, `${item.country} / ${item.coffeeName}`])
  return normalizeCoffeeName([composition.name, composition.sourceName ?? '', ...lots].join(' '))
}

export function matchesCompositionSearch(composition: SearchableComposition, query: string): boolean {
  const tokens = normalizeCoffeeName(query).split(/\s+/).filter(Boolean)
  if (!tokens.length) return true
  const haystack = compositionSearchText(composition)
  return tokens.every((token) => haystack.includes(token))
}

// Поиск внутри одной группы: состав с несколькими подходящими лотами
// остаётся в списке один раз.
export function filterCompositionGroup<T extends SearchableComposition>(group: CompositionGroup<T>, query: string): CompositionGroup<T> {
  if (!query.trim()) return group
  return { ...group, items: group.items.filter((item) => matchesCompositionSearch(item, query)) }
}
