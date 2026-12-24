import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSessionKey } from '@/domain/adminSession'
import { localCsvName } from '@/domain/compositions'
import { DEFAULT_SETTINGS, type CompositionItem, type ImportedComposition, type InventoryLot, type ManualComposition, type MoySkladProduct } from '@/domain/types'
import { db } from '@/persistence/db'
import { linkMoySkladComposition, saveCsvCompositions } from '@/persistence/compositions'
import { confirmAssemblyPlan, createAssemblyPlan, updateAssemblyTask, updateSettings } from '@/persistence/repository'

const timestamp = '2026-11-12T10:00:00.000Z'
const product = (number: number, name: string, category: 'drips' | 'sets'): MoySkladProduct => ({
  id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
  name, article: `ARG-${number}`, group: 'Приёмка', unit: 'шт.', type: 'product', categories: [category], active: true,
})

function admin() {
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === adminSessionKey ? 'yes' : null })
}

beforeEach(async () => {
  admin()
  await db.transaction('rw', db.tables, async () => { for (const table of db.tables) await table.clear() })
  await db.settings.put({ ...DEFAULT_SETTINGS, nonWorkingDays: [], workingOverrides: [] })
})

afterEach(() => vi.unstubAllGlobals())

describe('привязки составов при обновлении словаря', () => {
  it('заполняет пустые набор и позиции, обновляет названия, не меняет выбранные привязки и оставляет выбор при неоднозначности', async () => {
    const set = product(1, 'Набор Утро', 'sets')
    const otherSet = product(2, 'Другой набор', 'sets')
    const drip = product(3, 'Дрип Гуджи', 'drips')
    const otherDrip = product(4, 'Дрип Другой', 'drips')
    const berryOne = product(5, 'Дрип Малина', 'drips')
    const berryTwo = product(6, 'Дрип Малина Большая', 'drips')
    const item = (id: string, coffeeName: string, productId?: string): CompositionItem => ({
      id, country: coffeeName === 'Малина' ? 'Бразилия' : 'Эфиопия', coffeeName, formatId: 'drip', quantityPerSet: 1,
      ...(productId ? { moySkladProductId: productId } : {}),
    })
    const manualIncomplete: ManualComposition = {
      id: 'manual-incomplete', name: 'Набор   Утро', kind: 'limit', enabled: true, createdAt: timestamp,
      items: [item('m-auto', 'Гуджи'), item('m-amb', 'Малина')],
    }
    const importedIncomplete: ImportedComposition = {
      id: 'imported-incomplete', sheetConnectionId: 'sheet-1', sheetName: '×16', column: 1, name: 'Набор   Утро',
      kind: 'x16', enabled: true, importedAt: timestamp, metadata: {},
      items: [{ ...item('i-auto', 'Гуджи'), quantityPerSet: 4 }, { ...item('i-amb', 'Малина'), quantityPerSet: 4 },
        { ...item('i-two', 'Гуджи', drip.id), quantityPerSet: 4 }],
    }
    const existing: ManualComposition = {
      id: 'manual-existing', name: 'Старое имя', kind: 'limit', enabled: true, createdAt: timestamp,
      moySkladProductId: otherSet.id, items: [item('e-item', 'Гуджи', otherDrip.id)],
    }
    await db.manualCompositions.bulkAdd([manualIncomplete, existing])
    await db.importedCompositions.add(importedIncomplete)

    await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products: [set, otherSet, drip, otherDrip, berryOne, berryTwo] } })

    const manual = (await db.manualCompositions.get('manual-incomplete'))!
    expect(manual).toMatchObject({ name: set.name, moySkladProductId: set.id })
    expect(manual.items.map((entry) => entry.moySkladProductId)).toEqual([drip.id, undefined])
    expect(manual.items[0]).not.toHaveProperty('inventoryLotId')
    const imported = (await db.importedCompositions.get('imported-incomplete'))!
    expect(imported).toMatchObject({ name: set.name, sourceName: 'Набор   Утро', moySkladProductId: set.id })
    expect(imported.items.map((entry) => entry.moySkladProductId)).toEqual([drip.id, undefined, drip.id])
    const preserved = (await db.manualCompositions.get('manual-existing'))!
    expect(preserved).toMatchObject({ moySkladProductId: otherSet.id })
    expect(preserved.items[0].moySkladProductId).toBe(otherDrip.id)

    const warning = await db.warnings.where('type').equals('unmatched').filter((entry) => entry.compositionId === manual.id && !entry.read).first()
    expect(warning?.message).toContain('Малина')
    expect(await db.warnings.where('type').equals('unmatched').filter((entry) => entry.compositionId === manual.id && entry.message.includes('Гуджи')).count()).toBe(0)
    const importedWarning = await db.warnings.where('type').equals('unmatched').filter((entry) => entry.compositionId === imported.id && !entry.read).first()
    expect(importedWarning?.message).toContain('Малина')
    expect(await db.warnings.where('type').equals('unmatched').filter((entry) => entry.compositionId === imported.id && entry.message.includes('Гуджи')).count()).toBe(0)

    await linkMoySkladComposition(manual.id, berryOne.id, 'm-amb')
    expect((await db.manualCompositions.get(manual.id))?.items[1]).toMatchObject({
      moySkladProductId: berryOne.id, country: 'МойСклад', coffeeName: berryOne.name,
    })
    expect(await db.warnings.get(warning!.id)).toMatchObject({ read: true })
    expect((await db.importedCompositions.get(imported.id))?.items.map((entry) => entry.moySkladProductId)).toEqual([drip.id, undefined, drip.id])
  })
})

describe('обязательные привязки перед планом', () => {
  it('требует товар Моего склада у набора и каждой позиции в createAssemblyPlan, confirmAssemblyPlan и updateAssemblyTask, без исключений для демо', async () => {
    const set = product(1, 'Набор Утро', 'sets')
    const drip = product(2, 'Дрип Гуджи', 'drips')
    await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products: [set, drip] } })
    const baseItem: CompositionItem = { id: 'item', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip', quantityPerSet: 1 }
    const composition: ManualComposition = {
      id: 'demo-incomplete', name: 'Демо', kind: 'limit', enabled: true, createdAt: timestamp, isDemo: true, items: [baseItem],
    }
    await db.manualCompositions.add(composition)
    await expect(createAssemblyPlan([{ composition, quantity: 1 }], '2026-11-12', true)).rejects.toThrow('для готового набора')
    await db.manualCompositions.update(composition.id, { moySkladProductId: set.id })
    const withSet = (await db.manualCompositions.get(composition.id))!
    await expect(createAssemblyPlan([{ composition: withSet, quantity: 1 }], '2026-11-12', true)).rejects.toThrow('для позиции')

    await db.inventory.add({
      id: 'stock', sourceLotId: 'lot', productionTaskId: 'task', moySkladProductId: drip.id,
      country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip', purpose: 'x6', quantity: 10, reserved: 0,
      manufacturedAt: timestamp, createdAt: timestamp, inBU: false, shared: true,
    } satisfies InventoryLot)
    await db.manualCompositions.update(composition.id, { items: [{ ...baseItem, moySkladProductId: drip.id }] })
    const bound = (await db.manualCompositions.get(composition.id))!
    const planId = await createAssemblyPlan([{ composition: bound, quantity: 1 }], '2026-11-12', true)
    const task = (await db.assemblyTasks.where('planId').equals(planId).first())!

    await db.manualCompositions.update(composition.id, { items: [baseItem] })
    await expect(updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 1, date: '2026-11-12' }))
      .rejects.toThrow('для позиции')
    await db.manualCompositions.update(composition.id, { items: [{ ...baseItem, moySkladProductId: drip.id }] })
    await db.manualCompositions.update(composition.id, { moySkladProductId: undefined })
    await expect(confirmAssemblyPlan(planId)).rejects.toThrow('для готового набора')
    await db.manualCompositions.update(composition.id, { moySkladProductId: set.id })
    await expect(confirmAssemblyPlan(planId)).resolves.toBeUndefined()
  })
})

describe('выбор из CSV-предпросмотра', () => {
  it('автоматически привязывает уникальные товары при добавлении, а явный выбор из предпросмотра главнее сохранённой привязки', async () => {
    const setOne = product(1, 'Первый набор', 'sets')
    const setTwo = product(2, 'Второй набор', 'sets')
    const drips = ['Лот 0', 'Лот 1', 'Лот 2', 'Лот 3'].map((name, index) => product(10 + index, `Дрип Страна 1 ${name}`, 'drips'))
    await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products: [setOne, setTwo, ...drips] } })
    const connection = { id: 'csv-explicit', url: localCsvName, selectedSheets: [] }
    const source: ImportedComposition = {
      id: 'csv-source', sheetConnectionId: connection.id, sheetName: '×16', column: 1, kind: 'x16',
      name: 'Заголовок из CSV', enabled: true, importedAt: timestamp, metadata: {},
      items: drips.map((_, index) => ({
        id: `item-${index}`, country: 'Страна 1', coffeeName: `Лот ${index}`, formatId: 'drip', quantityPerSet: 4,
      })),
    }
    await saveCsvCompositions(connection, null, [{ action: 'add', composition: source }])
    const saved = (await db.importedCompositions.toArray())[0]
    expect(saved.items.map((entry) => entry.moySkladProductId)).toEqual(drips.map((entry) => entry.id))
    await linkMoySkladComposition(saved.id, setOne.id)
    const chosen: ImportedComposition = {
      ...source, moySkladProductId: setTwo.id,
      items: source.items.map((entry, index) => ({ ...entry, moySkladProductId: drips[(index + 1) % drips.length].id })),
    }
    const expected = (await db.sheetConnections.get(connection.id))!
    await saveCsvCompositions(connection, expected, [{ action: 'update', targetId: saved.id, composition: chosen }])
    const updated = (await db.importedCompositions.get(saved.id))!
    expect(updated).toMatchObject({ moySkladProductId: setTwo.id })
    expect(updated.items.map((entry) => entry.moySkladProductId)).toEqual(drips.map((_, index) => drips[(index + 1) % drips.length].id))
    expect(updated.items.every((entry) => !('inventoryLotId' in entry))).toBe(true)
  })
})
