import { beforeEach, expect, it } from 'vitest'
import { catalogOptions } from '@/domain/catalog'
import { DEFAULT_SETTINGS, type ImportedComposition, type MoySkladProduct } from '@/domain/types'
import { localCsvName, matchingCsvCompositions } from '@/domain/compositions'
import { addManualComposition, linkMoySkladComposition, saveCsvCompositions, updateImportedComposition, updateManualComposition } from '@/persistence/compositions'
import { db } from '@/persistence/db'
import { confirmAssemblyPlan, createAssemblyPlan, createLot, setMoySkladDripExcluded, updateLot, updateSettings } from '@/persistence/repository'
import { readAppSnapshot } from '@/persistence/snapshot'

const timestamp = '2026-11-12T10:00:00.000Z'
const product = (number: number, name: string, category: 'drips' | 'sets'): MoySkladProduct => ({
  id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
  name, article: `ARG-${number}`, group: 'Приёмка', unit: 'шт.', type: 'product', categories: [category], active: true,
})
const drip = product(1, 'Гуджи', 'drips')
const set = product(2, 'Гуджи из МоегоСклада', 'sets')
const secondDrip = product(3, 'Ньямашеке', 'drips')
const products = [drip, set, secondDrip]

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => { for (const table of db.tables) await table.clear() })
  await db.settings.put({ ...DEFAULT_SETTINGS })
})

it('показывает товары нужной группы и не обрезает поиск по поздним позициям словаря', () => {
  const many = Array.from({ length: 1_003 }, (_, index) => product(index + 10, 'Вспомогательный', 'drips'))
  expect(catalogOptions([set, ...many, drip], 'drips', 'Гуджи')).toEqual([drip])
  expect(catalogOptions(products, 'sets', 'артикул')).toEqual([])
  expect(catalogOptions(products, 'sets', 'arg-2')).toEqual([set])
})

it('сохраняет независимые скрытия при обновлении словаря и применяет их только к новым лотам', async () => {
  const input = { name: 'Исторический лот', country: 'Эфиопия', roastDate: '2026-11-12',
    weightKg: 5, degassingDays: 3, allocations: [{ formatId: 'drip' as const, purpose: '×16', weightKg: 5 }] }
  await expect(createLot(input)).rejects.toThrow('Выберите дрип')
  const unlinked = { id: 'legacy', country: input.country, name: input.name, roastDate: input.roastDate,
    weightKg: input.weightKg, degassingDays: input.degassingDays, createdAt: timestamp }
  await db.lots.add(unlinked)
  await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products } })
  const linked = await createLot({ ...input, moySkladProductId: drip.id })

  await Promise.all([setMoySkladDripExcluded(drip.id, true), setMoySkladDripExcluded(secondDrip.id, true)])
  await updateSettings({ moySkladCatalog: { updatedAt: '2026-11-12T10:01:00.000Z', products } })
  const excluded = (await db.settings.get('settings'))?.moySkladExcludedProducts
  expect(excluded).toEqual(expect.arrayContaining([drip.id, secondDrip.id]))
  expect(catalogOptions(products, 'drips', 'Гуджи', excluded)).toEqual([])
  await expect(createLot({ ...input, moySkladProductId: drip.id })).rejects.toThrow('исключён')
  await expect(setMoySkladDripExcluded(set.id, true)).rejects.toThrow('Дрип отсутствует')
  await updateLot(unlinked.id, { ...input, moySkladProductId: drip.id })
  expect(await db.lots.get(unlinked.id)).toMatchObject({ name: drip.name, weightKg: 5, moySkladProductId: drip.id })
  await updateLot(linked.id, { ...input, name: 'Произвольное имя' })
  expect(await db.lots.get(linked.id)).toMatchObject({ name: drip.name, weightKg: 5, moySkladProductId: drip.id })

  await setMoySkladDripExcluded(drip.id, false)
  expect((await db.settings.get('settings'))?.moySkladExcludedProducts).toEqual([secondDrip.id])
  await expect(createLot({ ...input, moySkladProductId: drip.id })).resolves.toMatchObject({ name: drip.name, moySkladProductId: drip.id })
})

it('сохраняет идентификатор набора при создании и явной привязке старой записи', async () => {
  await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products } })
  const items = [{ id: 'item', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip' as const, quantityPerSet: 2 }]
  await expect(addManualComposition('Недопустимый артикул', 'limit', items, drip.id)).rejects.toThrow('активном словаре')
  expect(await db.manualCompositions.count()).toBe(0)
  await addManualComposition('Локальное имя при создании', 'limit', items, set.id)
  await expect(addManualComposition('Новое локальное имя', 'limit', items)).rejects.toThrow('Выберите готовый набор')
  const [created] = await db.manualCompositions.toArray()
  const existing = { ...created, id: 'legacy', name: 'Старое локальное имя', moySkladProductId: undefined }
  await db.manualCompositions.add(existing)
  await expect(createAssemblyPlan([{ composition: existing, quantity: 1 }], '2026-11-12')).rejects.toThrow('Выберите готовый набор')
  await linkMoySkladComposition(existing.id, set.id)
  expect(await db.manualCompositions.get(existing.id)).toEqual({ ...existing, name: set.name, moySkladProductId: set.id })
  expect(created).toMatchObject({
    name: set.name, moySkladProductId: set.id, items,
  })
  const planId = await createAssemblyPlan([{ composition: existing, quantity: 1 }], '2026-11-12')
  expect((await db.assemblyTasks.toArray()).find(task => task.planId === planId)).toMatchObject({
    moySkladProductId: set.id, name: set.name, compositionSnapshot: items,
  })
  const sameName = product(4, set.name, 'sets')
  await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products: [...products, sameName] } })
  await linkMoySkladComposition(existing.id, sameName.id)
  await expect(confirmAssemblyPlan(planId)).rejects.toThrow('изменился или отключён')
})

it.each([
  { kind: 'x16', sheetName: '×16', lotCount: 4, quantityPerSet: 4 },
  { kind: 'x30', sheetName: '×30', lotCount: 3, quantityPerSet: 10 },
] as const)('показывает название $sheetName из МоегоСклада и сохраняет ключ CSV при обновлении', async ({ kind, sheetName, lotCount, quantityPerSet }) => {
  const catalog = { updatedAt: timestamp, products }
  await updateSettings({ moySkladCatalog: catalog })
  const connection = { id: 'csv', url: localCsvName, selectedSheets: [] }
  const source: ImportedComposition = { id: 'import', sheetConnectionId: connection.id, sheetName, column: 1,
    kind, name: 'Заголовок из CSV', enabled: true, importedAt: timestamp, metadata: {},
    items: Array.from({ length: lotCount }, (_, index) => ({
      id: String(index), country: 'Эфиопия', coffeeName: 'Лот ' + index, formatId: 'drip', quantityPerSet,
    })) }
  await saveCsvCompositions(connection, null, [{ action: 'add', composition: source }])
  const [saved] = (await readAppSnapshot()).importedCompositions
  await linkMoySkladComposition(saved.id, set.id)
  await updateImportedComposition(saved.id, 'Произвольное имя', source.items)
  const [named] = (await readAppSnapshot()).importedCompositions
  expect(named).toMatchObject({ name: set.name, sourceName: source.name, moySkladProductId: set.id })
  expect(matchingCsvCompositions(source, [named]).map(row => row.id)).toEqual([saved.id])
  await saveCsvCompositions(connection, (await db.sheetConnections.get(connection.id))!, [{ action: 'update', targetId: saved.id, composition: source }])
  const renamed = 'Переименованный набор МоегоСклада'
  await updateSettings({ moySkladCatalog: { ...catalog, products: [drip, { ...set, name: renamed }] } })
  const [refreshed] = (await readAppSnapshot()).importedCompositions
  expect(refreshed).toMatchObject({ id: saved.id, name: renamed, sourceName: source.name, moySkladProductId: set.id })
  await createAssemblyPlan([{ composition: named, quantity: 1 }], '2026-11-12')
  expect((await db.assemblyTasks.toArray())[0]).toMatchObject({ name: renamed, moySkladProductId: set.id })
})

it.each([
  { kind: 'x6', formatId: 'drip' },
  { kind: 'mega6', formatId: 'mega' },
] as const)('берёт название $kind из товара готового набора при создании, привязке, редактировании и обновлении словаря', async ({ kind, formatId }) => {
  await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products } })
  const items = [{ id: 'item', country: 'Эфиопия', coffeeName: 'Гуджи', formatId, quantityPerSet: 6 }]
  await expect(addManualComposition('Своё имя', kind, items)).rejects.toThrow('Выберите готовый набор')
  await addManualComposition('Своё имя', kind, items, set.id)
  const [created] = await db.manualCompositions.toArray()
  expect(created.name).toBe(set.name)

  await db.manualCompositions.put({ ...created, name: 'Старое локальное имя' })
  expect((await readAppSnapshot()).manualCompositions[0].name).toBe(set.name)
  await updateManualComposition(created.id, 'Имя из формы', kind, items)
  expect((await db.manualCompositions.get(created.id))?.name).toBe(set.name)

  const otherSet = product(4, 'Гуджи, 6 пакетов', 'sets')
  await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products: [...products, otherSet] } })
  await linkMoySkladComposition(created.id, otherSet.id)
  expect(await db.manualCompositions.get(created.id)).toMatchObject({ name: otherSet.name, moySkladProductId: otherSet.id })
  const renamed = { ...otherSet, name: 'Новый артикул · Гуджи (6 шт.)' }
  await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products: [...products, renamed] } })
  expect((await db.manualCompositions.get(created.id))?.name).toBe(renamed.name)
  await createAssemblyPlan([{ composition: created, quantity: 1 }], '2026-11-12')
  expect((await db.assemblyTasks.toArray())[0].name).toBe(renamed.name)
})
