import { beforeEach, expect, it } from 'vitest'
import { catalogOptions } from '@/domain/catalog'
import { DEFAULT_SETTINGS, type MoySkladProduct } from '@/domain/types'
import { addManualComposition, linkMoySkladComposition, updateManualComposition } from '@/persistence/compositions'
import { db } from '@/persistence/db'
import { createAssemblyPlan, createLot, setMoySkladDripExcluded, updateLot, updateSettings } from '@/persistence/repository'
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
  const unlinked = await createLot(input)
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
  expect(await db.lots.get(unlinked.id)).toMatchObject({ weightKg: 5, moySkladProductId: drip.id })
  expect(await db.lots.get(linked.id)).toMatchObject({ weightKg: 5, moySkladProductId: drip.id })

  await setMoySkladDripExcluded(drip.id, false)
  expect((await db.settings.get('settings'))?.moySkladExcludedProducts).toEqual([secondDrip.id])
  await expect(createLot({ ...input, moySkladProductId: drip.id })).resolves.toMatchObject({ moySkladProductId: drip.id })
})

it('сохраняет идентификатор набора при создании и явной привязке старой записи', async () => {
  await updateSettings({ moySkladCatalog: { updatedAt: timestamp, products } })
  const items = [{ id: 'item', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip' as const, quantityPerSet: 2 }]
  await expect(addManualComposition('Недопустимый артикул', 'limit', items, drip.id)).rejects.toThrow('активном словаре')
  expect(await db.manualCompositions.count()).toBe(0)
  await addManualComposition('Локальное имя при создании', 'limit', items, set.id)
  await addManualComposition('Старое локальное имя', 'limit', items)
  const compositions = await db.manualCompositions.toArray()
  const existing = compositions.find(row => row.name === 'Старое локальное имя')!
  await linkMoySkladComposition(existing.id, set.id)
  expect(await db.manualCompositions.get(existing.id)).toEqual({ ...existing, moySkladProductId: set.id })
  expect(compositions.find(row => row.name === 'Локальное имя при создании')).toMatchObject({
    moySkladProductId: set.id, items,
  })
  const planId = await createAssemblyPlan([{ composition: existing, quantity: 1 }], '2026-11-12')
  expect((await db.assemblyTasks.toArray()).find(task => task.planId === planId)).toMatchObject({
    moySkladProductId: set.id, name: existing.name, compositionSnapshot: items,
  })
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
