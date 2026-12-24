import { DEFAULT_SETTINGS, type CatalogCategory, type MoySkladProduct } from '@/domain/types'
import { db } from '@/persistence/db'
import { createAssemblyPlan, createLot, type NewLotInput } from '@/persistence/repository'

// Детерминированный UUID для товаров в тестовых фикстурах: связывает позицию
// и партию одного тестового товара без обращения к словарю Моего склада.
export function fixtureProductId(name: string): string {
  const hash = (value: string) => {
    let result = 2166136261
    for (const char of value) result = Math.imul(result ^ char.codePointAt(0)!, 16777619)
    return (result >>> 0).toString(16).padStart(8, '0')
  }
  const tail = `${hash(name)}${hash(`товар:${name}`)}`.slice(0, 12).padStart(12, '0')
  return `00000000-0000-4000-8000-${tail}`
}

export async function testCatalogProduct(name: string, category: CatalogCategory) {
  const settings = await db.settings.get('settings') ?? DEFAULT_SETTINGS
  const products = settings.moySkladCatalog?.products ?? []
  const existing = products.find(product => product.name === name && product.categories.includes(category))
  if (existing) return existing.id
  const product: MoySkladProduct = { id: crypto.randomUUID(), name, article: '', group: '', unit: 'шт.',
    type: 'product', active: true, categories: [category] }
  await db.settings.put({ ...settings, moySkladCatalog: { updatedAt: new Date().toISOString(), products: [...products, product] } })
  return product.id
}

export async function createTestLot(input: NewLotInput) {
  const moySkladProductId = input.moySkladProductId ?? await testCatalogProduct(input.name, 'drips')
  return createLot({ ...input, moySkladProductId })
}

export async function createTestAssemblyPlan(entries: Parameters<typeof createAssemblyPlan>[0], date?: string) {
  for (const { composition } of entries) {
    let moySkladProductId = composition.moySkladProductId
    if (!moySkladProductId) moySkladProductId = await testCatalogProduct(composition.name, 'sets')
    const items = await Promise.all(composition.items.map(async (item) => {
      if (item.moySkladProductId) return item
      const category = item.formatId === 'smol30' || item.formatId === 'smol60' ? 'smols' : 'drips'
      return { ...item, moySkladProductId: await testCatalogProduct(item.coffeeName, category) }
    }))
    const table = 'sheetConnectionId' in composition ? db.importedCompositions : db.manualCompositions
    await table.update(composition.id, { moySkladProductId, items })
  }
  return createAssemblyPlan(entries, date)
}
