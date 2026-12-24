import { db } from './db'
import { matchMoySkladItem, matchMoySkladSet } from '@/domain/moySkladMatching'
import { SCHEMA_VERSION, type AppSettings, type AssemblyTask, type CoffeeLot, type CompositionItem, type DailyReport, type ExpectedReservation, type ImportedComposition, type InventoryLot, type InventoryTransaction, type LotAllocation, type ManualComposition, type ProductionEntry, type ProductionTask } from '@/domain/types'
import { migrateLegacyPurposes } from '@/domain/purposes'
import { completeMoySkladSources } from '@/domain/moySkladSources'

export interface CompositionLinksMigrationInput {
  settings: AppSettings
  lots: CoffeeLot[]
  manualCompositions: ManualComposition[]
  importedCompositions: ImportedComposition[]
  assemblyTasks: AssemblyTask[]
}

// v12: составы больше не привязаны к локальному лоту. Старую привязку
// переносим в товар Моего склада (из самого лота или автоподбором), а поле
// inventoryLotId убираем. В снимках активных заданий товар только дописываем:
// inventoryLotId там остаётся историческим ключом. Миграция идемпотентна.
export function migrateCompositionLinks(input: CompositionLinksMigrationInput) {
  const { settings, lots, manualCompositions, importedCompositions, assemblyTasks } = input
  const catalog = settings.moySkladCatalog
  const excluded = settings.moySkladExcludedProducts ?? []
  const lotProducts = new Map(lots.map((lot) => [lot.id, lot.moySkladProductId]))

  function migrateItem(item: CompositionItem, keepLot: boolean): CompositionItem {
    let productId = item.moySkladProductId
    if (!productId && item.inventoryLotId) productId = lotProducts.get(item.inventoryLotId)
    if (!productId) {
      const match = matchMoySkladItem(item, catalog, excluded)
      if (match.status === 'unique') productId = match.candidates[0].id
    }
    const productChanged = Boolean(productId && productId !== item.moySkladProductId)
    if (keepLot) return productChanged ? { ...item, moySkladProductId: productId } : item
    if (item.inventoryLotId === undefined) return productChanged ? { ...item, moySkladProductId: productId } : item
    const next: CompositionItem = { ...item }
    delete next.inventoryLotId
    if (productChanged) next.moySkladProductId = productId
    return next
  }

  function migrateComposition<T extends ManualComposition | ImportedComposition>(composition: T, removed: boolean): T {
    if (removed) return composition
    let productId = composition.moySkladProductId
    if (!productId) {
      const match = matchMoySkladSet({
        name: composition.name,
        ...(('sourceName' in composition && composition.sourceName) ? { sourceName: composition.sourceName } : {}),
      }, catalog, excluded)
      if (match.status === 'unique') productId = match.candidates[0].id
    }
    let itemsChanged = false
    const items = composition.items.map((item) => {
      const next = migrateItem(item, false)
      if (next !== item) itemsChanged = true
      return next
    })
    const setFilled = Boolean(productId && productId !== composition.moySkladProductId)
    if (!setFilled && !itemsChanged) return composition
    return { ...composition, items, ...(setFilled ? { moySkladProductId: productId } : {}) } as T
  }

  const manual = manualCompositions.map((composition) => migrateComposition(composition, false))
  const imported = importedCompositions.map((composition) => migrateComposition(composition, Boolean(composition.removed)))
  const compositions = new Map<string, ManualComposition | ImportedComposition>()
  for (const composition of manual) compositions.set(composition.id, composition)
  for (const composition of imported) if (!composition.removed) compositions.set(composition.id, composition)

  const tasks = assemblyTasks.map((task) => {
    const active = task.status !== 'completed' && task.status !== 'cancelled'
    if (!active) return task
    let changed = false
    const snapshot = task.compositionSnapshot.map((item) => {
      const next = migrateItem(item, true)
      if (next !== item) changed = true
      return next
    })
    let taskProductId = task.moySkladProductId
    if (!taskProductId) {
      const composition = compositions.get(task.compositionId)
      if (composition?.moySkladProductId) {
        taskProductId = composition.moySkladProductId
        changed = true
      }
    }
    if (!changed) return task
    return {
      ...task,
      ...(taskProductId && taskProductId !== task.moySkladProductId ? { moySkladProductId: taskProductId } : {}),
      compositionSnapshot: snapshot,
    }
  })

  return { manualCompositions: manual, importedCompositions: imported, assemblyTasks: tasks }
}

// Серверное хранилище не проходит миграции Dexie: при старте переводим
// сохранённые назначения старого формата (названия) в постоянные ключи.
export async function migrateStoredData(): Promise<boolean> {
  return db.transaction('rw', db.tables, async () => {
    const stored = await db.settings.get('settings') as AppSettings | undefined
    if (!stored || stored.schemaVersion >= SCHEMA_VERSION) return false
    const migrated = migrateLegacyPurposes({
      settings: stored,
      allocations: await db.allocations.toArray() as LotAllocation[],
      productionTasks: await db.productionTasks.toArray() as ProductionTask[],
      inventory: await db.inventory.toArray() as InventoryLot[],
      expectedReservations: await db.expectedReservations.toArray() as ExpectedReservation[],
      productionEntries: await db.productionEntries.toArray() as ProductionEntry[],
      inventoryTransactions: await db.inventoryTransactions.toArray() as InventoryTransaction[],
      dailyReports: await db.dailyReports.toArray() as DailyReport[],
    })
    const settings = migrated.settings as AppSettings
    const migratedLinks = migrateCompositionLinks({
      settings,
      lots: await db.lots.toArray(),
      manualCompositions: await db.manualCompositions.toArray(),
      importedCompositions: await db.importedCompositions.toArray(),
      assemblyTasks: await db.assemblyTasks.toArray(),
    })
    await db.settings.put({
      ...settings, id: 'settings', schemaVersion: SCHEMA_VERSION,
      ...(settings.moySkladSources && { moySkladSources: completeMoySkladSources(settings.moySkladSources) }),
    })
    if (migrated.allocations) await db.table('allocations').bulkPut(migrated.allocations)
    if (migrated.productionTasks) await db.table('productionTasks').bulkPut(migrated.productionTasks)
    if (migrated.inventory) await db.table('inventory').bulkPut(migrated.inventory)
    if (migrated.expectedReservations) await db.table('expectedReservations').bulkPut(migrated.expectedReservations)
    if (migrated.productionEntries) await db.table('productionEntries').bulkPut(migrated.productionEntries)
    if (migrated.inventoryTransactions) await db.table('inventoryTransactions').bulkPut(migrated.inventoryTransactions)
    if (migrated.dailyReports) await db.table('dailyReports').bulkPut(migrated.dailyReports)
    await db.manualCompositions.bulkPut(migratedLinks.manualCompositions)
    await db.importedCompositions.bulkPut(migratedLinks.importedCompositions)
    await db.assemblyTasks.bulkPut(migratedLinks.assemblyTasks)
    return true
  })
}
