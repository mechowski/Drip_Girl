import { DEFAULT_SETTINGS, type CatalogCategory, type MoySkladProduct } from '@/domain/types'
import { db } from '@/persistence/db'
import { createAssemblyPlan, createLot, type NewLotInput } from '@/persistence/repository'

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
    if (composition.moySkladProductId) continue
    const moySkladProductId = await testCatalogProduct(composition.name, 'sets')
    const table = 'sheetConnectionId' in composition ? db.importedCompositions : db.manualCompositions
    await table.update(composition.id, { moySkladProductId })
  }
  return createAssemblyPlan(entries, date)
}
