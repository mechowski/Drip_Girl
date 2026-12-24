import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SCHEMA_VERSION, type AppSettings, type AssemblyTask, type CoffeeLot, type CompositionItem, type ImportedComposition, type ManualComposition, type MoySkladProduct } from '@/domain/types'
import { db, exportBackup, importBackup, validateBackup } from '@/persistence/db'
import { migrateCompositionLinks, migrateStoredData } from '@/persistence/migrations'

const timestamp = '2026-11-12T10:00:00.000Z'
const lotId = 'legacy-lot'

const product = (number: number, name: string, category: 'drips' | 'sets'): MoySkladProduct => ({
  id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
  name, article: `ARG-${number}`, group: 'Приёмка', unit: 'шт.', type: 'product', categories: [category], active: true,
})

const drip = product(1, 'Дрип Гуджи', 'drips')
const set = product(2, 'Набор Утро', 'sets')
const berry = product(3, 'Дрип Малина', 'drips')
const berryLong = product(4, 'Дрип Малина Большая', 'drips')
const products = [drip, set, berry, berryLong]

const legacyLot: CoffeeLot = {
  id: lotId, country: 'Эфиопия', name: 'Старый лот', roastDate: '2026-11-01', weightKg: 5,
  degassingDays: 3, createdAt: timestamp, moySkladProductId: drip.id,
}

const legacyItems = (): CompositionItem[] => [
  { id: 'i-lot', country: 'Эфиопия', coffeeName: 'Старое имя', formatId: 'drip', quantityPerSet: 1, inventoryLotId: lotId },
  { id: 'i-auto', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip', quantityPerSet: 1 },
  { id: 'i-amb', country: 'Бразилия', coffeeName: 'Малина', formatId: 'drip', quantityPerSet: 1 },
]

const manual: ManualComposition = {
  id: 'manual-legacy', name: 'Набор   Утро', kind: 'limit', enabled: true, createdAt: timestamp, items: legacyItems(),
}

const imported: ImportedComposition = {
  id: 'import-legacy', sheetConnectionId: 'sheet-1', sheetName: '×16', column: 1, name: 'Импорт без набора',
  kind: 'x16', enabled: true, importedAt: timestamp, metadata: {}, items: legacyItems(),
}

const activeTask: AssemblyTask = {
  id: 'task-active', planId: 'plan', compositionId: manual.id, compositionKind: manual.kind,
  name: 'Старое имя задания', compositionSnapshot: [legacyItems()[0]],
  plannedQuantity: 1, completedQuantity: 0, status: 'confirmed', productionDate: '2026-11-12', createdAt: timestamp,
}

const historicalTask: AssemblyTask = { ...activeTask, id: 'task-done', status: 'completed', completedQuantity: 1 }

const settingsV11 = { ...DEFAULT_SETTINGS, schemaVersion: 11, nonWorkingDays: [], workingOverrides: [],
  moySkladCatalog: { updatedAt: timestamp, products } } as AppSettings

async function seedV11() {
  await db.settings.put(settingsV11)
  await db.lots.add(legacyLot)
  await db.manualCompositions.add(manual)
  await db.importedCompositions.add(imported)
  await db.assemblyTasks.bulkAdd([activeTask, historicalTask])
  await db.reservations.add({
    id: 'reservation-legacy', assemblyTaskId: activeTask.id, compositionId: manual.id, compositionItemId: 'i-lot',
    inventoryLotId: lotId, quantity: 1, consumedQuantity: 0, status: 'active', createdAt: timestamp,
  })
}

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => { for (const table of db.tables) await table.clear() })
})

describe('миграция составов на товар Моего склада (схема 12)', () => {
  it('переносит лот в товар МС, автоподбирает уникальные пустые поля и дописывает активные снимки заданий', async () => {
    expect(SCHEMA_VERSION).toBe(12)
    await seedV11()
    const reservation = await db.reservations.get('reservation-legacy')
    expect(await migrateStoredData()).toBe(true)
    expect((await db.settings.get('settings'))?.schemaVersion).toBe(12)

    const migratedManual = (await db.manualCompositions.get(manual.id))!
    expect(migratedManual.moySkladProductId).toBe(set.id)
    expect(migratedManual.items).toEqual([
      { id: 'i-lot', country: 'Эфиопия', coffeeName: 'Старое имя', formatId: 'drip', quantityPerSet: 1, moySkladProductId: drip.id },
      { id: 'i-auto', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip', quantityPerSet: 1, moySkladProductId: drip.id },
      { id: 'i-amb', country: 'Бразилия', coffeeName: 'Малина', formatId: 'drip', quantityPerSet: 1 },
    ])
    expect(migratedManual.items.every((item) => !('inventoryLotId' in item))).toBe(true)

    const migratedImport = (await db.importedCompositions.get(imported.id))!
    expect(migratedImport.items.map((item) => item.moySkladProductId)).toEqual([drip.id, drip.id, undefined])
    expect(migratedImport.items[0]).not.toHaveProperty('inventoryLotId')
    expect(migratedImport.moySkladProductId).toBeUndefined()

    const migratedTask = (await db.assemblyTasks.get(activeTask.id))!
    expect(migratedTask.moySkladProductId).toBe(set.id)
    expect(migratedTask.compositionSnapshot[0]).toMatchObject({ moySkladProductId: drip.id, inventoryLotId: lotId })
    expect(await db.assemblyTasks.get(historicalTask.id)).toEqual(historicalTask)
    expect(await db.reservations.get('reservation-legacy')).toEqual(reservation)

    const afterFirst = {
      manual: await db.manualCompositions.toArray(),
      imported: await db.importedCompositions.toArray(),
      tasks: await db.assemblyTasks.toArray(),
    }
    expect(await migrateStoredData()).toBe(false)
    await db.settings.update('settings', { schemaVersion: 11 })
    expect(await migrateStoredData()).toBe(true)
    expect(await db.manualCompositions.toArray()).toEqual(afterFirst.manual)
    expect(await db.importedCompositions.toArray()).toEqual(afterFirst.imported)
    expect(await db.assemblyTasks.toArray()).toEqual(afterFirst.tasks)
  })

  it('идемпотентно работает на уже перенесённых данных', () => {
    const first = migrateCompositionLinks({
      settings: settingsV11, lots: [legacyLot], manualCompositions: [manual],
      importedCompositions: [imported], assemblyTasks: [activeTask, historicalTask],
    })
    const second = migrateCompositionLinks({
      settings: settingsV11, lots: [legacyLot], manualCompositions: first.manualCompositions,
      importedCompositions: first.importedCompositions, assemblyTasks: first.assemblyTasks,
    })
    expect(second).toEqual(first)
  })

  it('читает старую резервную копию v11 и нормализует составы и снимки активных заданий', async () => {
    await seedV11()
    await db.reservations.clear()
    await db.lots.update(lotId, { weightKg: 5 })
    const old = structuredClone(await exportBackup())
    old.schemaVersion = 11
    old.data.settings[0] = { ...(old.data.settings[0] as Record<string, unknown>), schemaVersion: 11 }
    expect(() => validateBackup(old)).not.toThrow()

    await importBackup(old)
    const restored = (await db.manualCompositions.get(manual.id))!
    expect(restored.moySkladProductId).toBe(set.id)
    expect(restored.items.map((item) => item.moySkladProductId)).toEqual([drip.id, drip.id, undefined])
    expect(restored.items.every((item) => !('inventoryLotId' in item))).toBe(true)
    const task = (await db.assemblyTasks.get(activeTask.id))!
    expect(task.compositionSnapshot[0]).toMatchObject({ moySkladProductId: drip.id, inventoryLotId: lotId })
    const historicalSnapshot = (await db.assemblyTasks.get(historicalTask.id))!.compositionSnapshot[0]
    expect(historicalSnapshot).toMatchObject({ inventoryLotId: lotId })
    expect(historicalSnapshot).not.toHaveProperty('moySkladProductId')

    const fresh = await exportBackup()
    expect(fresh.schemaVersion).toBe(SCHEMA_VERSION)
    expect(fresh.data.manualCompositions[0]).not.toHaveProperty('items.0.inventoryLotId')
    expect((fresh.data.assemblyTasks as AssemblyTask[]).find((row) => row.id === activeTask.id)?.compositionSnapshot[0])
      .toHaveProperty('inventoryLotId', lotId)
  })
})
