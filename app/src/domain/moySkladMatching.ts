import type { CatalogCategory, CompositionItem, MoySkladCatalog, MoySkladProduct } from './types'

export type MoySkladMatchResult = {
  status: 'unique' | 'ambiguous' | 'none'
  candidates: MoySkladProduct[]
}

type MatchTier = 0 | 1 | 2

// Поиск идёт по названию и артикулу товара так, как их видит админ в словаре:
// регистр, ё/е и любые знаки пунктуации не должны мешать совпадению.
export function normalizeMoySkladMatchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function uniqueQueries(values: Array<string | undefined>): string[] {
  return [...new Set(values.map((value) => value ? normalizeMoySkladMatchText(value) : '').filter(Boolean))]
}

function itemQueries(input: Pick<CompositionItem, 'country' | 'coffeeName'>): string[] {
  const country = normalizeMoySkladMatchText(input.country)
  const coffee = normalizeMoySkladMatchText(input.coffeeName)
  // «МойСклад» — служебная подпись виртуальных партий, а не страна товара.
  const place = country && country !== 'мойсклад' ? `${country} ${coffee}` : ''
  return uniqueQueries([place, coffee])
}

// Товары СМОЛ в словаре лежат в категории smols, но локальные лоты СМОЛ
// создаются и из товаров категории drips. Пока в словаре нет ни одного
// товара smols, ищем среди drips; как только они появились — только smols.
export function moySkladItemCategory(
  formatId: CompositionItem['formatId'],
  products: ReadonlyArray<Pick<MoySkladProduct, 'categories'>> | undefined,
): 'drips' | 'smols' {
  if (formatId !== 'smol30' && formatId !== 'smol60') return 'drips'
  return products?.some((product) => product.categories.includes('smols')) ? 'smols' : 'drips'
}

function matchTier(product: MoySkladProduct, query: string): MatchTier | null {
  const name = normalizeMoySkladMatchText(product.name)
  const article = normalizeMoySkladMatchText(product.article)
  if (name === query || (article && article === query)) return 0
  if (name && ` ${name} `.includes(` ${query} `)) return 1
  const words = name ? name.split(' ') : []
  if (words.length && query.split(' ').every((word) => words.includes(word))) return 2
  return null
}

function bestMatch(
  queries: string[],
  catalog: MoySkladCatalog | undefined,
  category: CatalogCategory,
  excluded: readonly string[] = [],
): MoySkladMatchResult {
  if (!queries.length || !catalog) return { status: 'none', candidates: [] }
  const hidden = new Set(excluded)
  let bestTier: MatchTier | null = null
  let candidates: MoySkladProduct[] = []
  for (const product of catalog.products) {
    if (!product.active || hidden.has(product.id) || !product.categories.includes(category)) continue
    let tier: MatchTier | null = null
    for (const query of queries) {
      const candidate = matchTier(product, query)
      if (candidate !== null && (tier === null || candidate < tier)) tier = candidate
    }
    if (tier === null) continue
    if (bestTier === null || tier < bestTier) {
      bestTier = tier
      candidates = [product]
    } else if (tier === bestTier) {
      candidates.push(product)
    }
  }
  if (!candidates.length) return { status: 'none', candidates: [] }
  return { status: candidates.length === 1 ? 'unique' : 'ambiguous', candidates }
}

// Готовый набор ищется среди товаров категории sets по текущему имени и имени из источника.
export function matchMoySkladSet(
  input: { name: string; sourceName?: string },
  catalog: MoySkladCatalog | undefined,
  excluded: readonly string[] = [],
): MoySkladMatchResult {
  return bestMatch(uniqueQueries([input.name, input.sourceName]), catalog, 'sets', excluded)
}

// Позиция состава ищется среди дрипов/Мега (drips) или СМОЛ (smols) по стране и названию кофе.
export function matchMoySkladItem(
  input: Pick<CompositionItem, 'country' | 'coffeeName' | 'formatId'>,
  catalog: MoySkladCatalog | undefined,
  excluded: readonly string[] = [],
): MoySkladMatchResult {
  return bestMatch(itemQueries(input), catalog, moySkladItemCategory(input.formatId, catalog?.products), excluded)
}
