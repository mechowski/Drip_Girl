import type { CatalogCategory, MoySkladProduct } from './types'

export type { CatalogCategory }

const normalize = (value: string) => value.trim().toLocaleLowerCase('ru')

// Единый фильтр поискового селектора товаров МоегоСклада.
// Работает по уже загруженному полному словарю: только активные товары нужной категории,
// исключённые из создания скрыты, а текущий выбор остаётся видимым даже если товар
// снят с продажи или исключён — так привязка не теряется при синхронизации словаря.
export function catalogOptions(
  products: MoySkladProduct[],
  category: CatalogCategory,
  query: string,
  excluded: readonly string[] = [],
  current?: string,
): MoySkladProduct[] {
  const hidden = new Set(excluded)
  const search = normalize(query)
  return products.filter((product) => product.categories.includes(category)
    && (product.id === current || (product.active && !hidden.has(product.id))))
    .filter((product) => !search
      || normalize(product.name).includes(search)
      || normalize(product.article).includes(search))
}

// Метка пункта списка: название и артикул, чтобы различать одноимённые товары.
export function productOptionLabel(product: Pick<MoySkladProduct, 'name' | 'article'>): string {
  return product.article ? `${product.name} · ${product.article}` : product.name
}
