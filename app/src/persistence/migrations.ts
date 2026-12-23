import { db } from './db'
import { SCHEMA_VERSION, type AppSettings, type DailyReport, type ExpectedReservation, type InventoryLot, type InventoryTransaction, type LotAllocation, type ProductionEntry, type ProductionTask } from '@/domain/types'
import { migrateLegacyPurposes } from '@/domain/purposes'
import { completeMoySkladSources } from '@/domain/moySkladSources'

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
    return true
  })
}
