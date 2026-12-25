import { describe, expect, it } from 'vitest'
import { moySkladStockScope } from '@/domain/moySkladAssemblyStock'
import {
  moySkladAssemblyPostedQuantity,
  moySkladStockAvailability,
  type MoySkladStockData,
} from '@/domain/moySkladStockAvailable'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type AssemblyReport,
  type AssemblyTask,
  type CoffeeLot,
  type MoySkladProduct,
  type MoySkladSkuSnapshot,
  type MoySkladSourceKind,
  type MoySkladSources,
  type ProductionEntry,
} from '@/domain/types'

const drip = '00000000-0000-0000-0000-000000000001'
const otherDrip = '00000000-0000-0000-0000-000000000002'
const set = '00000000-0000-0000-0000-000000000003'
const smol = '00000000-0000-0000-0000-000000000004'
const storeA = '00000000-0000-0000-0000-000000000011'
const storeB = '00000000-0000-0000-0000-000000000012'
const storeC = '00000000-0000-0000-0000-000000000013'
const outsideStore = '00000000-0000-0000-0000-000000000014'
const groupDrips = '00000000-0000-0000-0000-000000000021'
const groupSets = '00000000-0000-0000-0000-000000000022'

const at = '2026-12-24T10:00:00.000Z'

function product(id: string, name: string, category: MoySkladSourceKind): MoySkladProduct {
  return {
    id, name, article: `A-${id.slice(-1)}`, group: category === 'sets' ? 'Наборы дрипов/х6' : 'Смолы',
    unit: 'шт.', type: 'product', categories: [category], active: true,
  }
}

const products = [product(drip, 'Дрип Кения', 'drips'), product(otherDrip, 'Дрип Кения', 'drips'),
  product(set, 'Набор Кения', 'sets'), product(smol, 'СМОЛ 30 г', 'smols')]

function sources(storeIds: Record<'drips' | 'sets' | 'smols' | 'smolProducts', string[]>): MoySkladSources {
  const source = (ids: string[], group: string) => ({
    groups: ids.length ? [{ id: group, includeSubgroups: false }] : [],
    storeIds: ids,
  })
  return {
    drips: source(storeIds.drips, groupDrips), sets: source(storeIds.sets, groupSets),
    smols: source(storeIds.smols, 'smols'), smolProducts: source(storeIds.smolProducts, 'smolProducts'),
  }
}

function makeSettings(rows: MoySkladSkuSnapshot['rows'], selected = sources({ drips: [storeA, storeB], sets: [storeC], smols: [], smolProducts: [] })): AppSettings {
  const base: AppSettings = {
    ...DEFAULT_SETTINGS,
    moySkladCatalog: { updatedAt: at, products },
    moySkladSources: selected,
  }
  const snapshot: MoySkladSkuSnapshot = {
    startedAt: at, fetchedAt: at, scope: moySkladStockScope(base), rows,
  }
  return { ...base, moySkladSkuSnapshot: snapshot }
}

function lot(id = 'lot-1', productId?: string): CoffeeLot {
  return {
    id, country: 'Кения', name: 'Дрип Кения', roastDate: '2026-12-01', weightKg: 1, degassingDays: 3,
    createdAt: at, ...(productId ? { moySkladProductId: productId } : {}),
  }
}

function release(id: string, quantity: number, extra: Partial<ProductionEntry> = {}): ProductionEntry {
  return {
    id, taskId: `task-${id}`, lotId: 'lot-1', quantity, responsibleId: 'employee', coefficientSnapshot: 1,
    createdAt: at, ...extra,
  }
}

function report(id: string, quantity: number, extra: Partial<AssemblyReport> = {}): AssemblyReport {
  return { id, taskId: 'assembly', quantity, deductions: [], productionDate: '2026-12-24', createdAt: at, ...extra }
}

function assemblyTask(extra: Partial<AssemblyTask> = {}): AssemblyTask {
  return {
    id: 'assembly', planId: 'plan', compositionId: 'composition', compositionKind: 'x6',
    moySkladProductId: set,
    compositionSnapshot: [{
      id: 'part', country: 'Кения', coffeeName: 'Дрип Кения', formatId: 'drip',
      moySkladProductId: drip, quantityPerSet: 6,
    }],
    name: 'Набор Кения', plannedQuantity: 10, completedQuantity: 4, status: 'partial',
    productionDate: '2026-12-24', createdAt: at, ...extra,
  }
}

function data(settings: AppSettings, overrides: Partial<MoySkladStockData> = {}): MoySkladStockData {
  return {
    settings, lots: [lot('lot-1', drip)],
    productionEntries: [], assemblyTasks: [], assemblyReports: [], ...overrides,
  }
}

const rowsWithStores = (stores: { storeId: string; name: string; quantity: number | null }[]): MoySkladSkuSnapshot['rows'] => {
  const setStore = stores.find(store => store.storeId === storeC)
  const setQuantity = setStore?.quantity ?? 7
  return [
    { id: drip, quantity: stores.reduce((sum, store) => sum + (store.quantity ?? 0), 0), stores },
    { id: otherDrip, quantity: 11, stores: [
      { storeId: storeA, name: 'Склад А', quantity: 11 },
      { storeId: storeB, name: 'Склад Б', quantity: 0 },
    ] },
    { id: set, quantity: setQuantity, stores: [{ storeId: storeC, name: 'Склад наборов', quantity: setQuantity }] },
    { id: smol, quantity: 3, stores: [{ storeId: storeA, name: 'Склад А', quantity: 3 }] },
  ]
}

describe('остаток товара МС для «Дриповщицы»', () => {
  it('склады 20 + 30, невыбранный 5, выпуски 8 и 4 дают 62 и уменьшаются по отметкам', () => {
    const initial = data(makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
      { storeId: outsideStore, name: 'Чужой склад', quantity: 5 },
    ])), {
      productionEntries: [release('one', 8), release('two', 4)],
    })
    const first = moySkladStockAvailability(initial).products.get(drip)!
    expect(first).toMatchObject({
      selectedStoreIds: [storeA, storeB], knownTotal: 50, selectedTotal: 50,
      localAddition: 12, total: 62, incomplete: false, snapshotState: 'ok',
    })
    expect(first.stores.map(store => [store.name, store.quantity])).toEqual([['Склад А', 20], ['Склад Б', 30]])
    // Одноимённый товар с другим ID не получает чужой остаток и не смешивается с Кенией.
    expect(moySkladStockAvailability(initial).products.get(otherDrip)?.total).toBe(11)

    const oneMarked = data(initial.settings, {
      productionEntries: [release('one', 8, { moySkladPostedQuantity: 8, moySkladPostedAt: at }), release('two', 4)],
    })
    expect(moySkladStockAvailability(oneMarked).products.get(drip)?.total).toBe(54)

    const bothMarked = data(initial.settings, {
      productionEntries: [
        release('one', 8, { moySkladPostedQuantity: 8, moySkladPostedAt: at }),
        release('two', 4, { moySkladPostedQuantity: 4, moySkladPostedAt: at }),
      ],
    })
    expect(moySkladStockAvailability(bothMarked).products.get(drip)).toMatchObject({ localAddition: 0, total: 50 })

    const fresh = data(makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 32 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
    ])), { productionEntries: bothMarked.productionEntries })
    expect(moySkladStockAvailability(fresh).products.get(drip)).toMatchObject({
      selectedTotal: 62, localAddition: 0, total: 62,
    })
  })

  it('учитывает частичную отметку и старые флаги, не ожидая moySkladAppliedQuantity', () => {
    const settings = makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
    ]))
    const partial = data(settings, { productionEntries: [release('one', 8, { moySkladPostedQuantity: 3, moySkladAppliedQuantity: 8 })] })
    expect(moySkladStockAvailability(partial).products.get(drip)).toMatchObject({ localAddition: 5, total: 55 })

    const oldComplete = data(settings, { productionEntries: [release('one', 8, { moySkladPosted: true })] })
    expect(moySkladStockAvailability(oldComplete).products.get(drip)).toMatchObject({ localAddition: 0, total: 50 })
    const oldIncomplete = data(settings, { productionEntries: [release('one', 8, { moySkladPosted: false })] })
    expect(moySkladStockAvailability(oldIncomplete).products.get(drip)).toMatchObject({ localAddition: 8, total: 58 })
    // Явный ноль в новом поле не перебивается старым флагом.
    const zeroOverridesFlag = data(settings, { productionEntries: [release('one', 8, { moySkladPostedQuantity: 0, moySkladPosted: true })] })
    expect(moySkladStockAvailability(zeroOverridesFlag).products.get(drip)).toMatchObject({ localAddition: 8, total: 58 })
  })

  it('считает добавку сборки по набору и дрипам через posted, а не applied', () => {
    const settings = makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
      { storeId: storeC, name: 'Склад наборов', quantity: 5 },
    ]))
    const base = data(settings, {
      assemblyTasks: [assemblyTask()],
      assemblyReports: [report('report', 4, { moySkladAppliedQuantity: 4 })],
    })
    const first = moySkladStockAvailability(base).products
    expect(first.get(set)).toMatchObject({ selectedTotal: 5, localAddition: 4, total: 9 })
    expect(first.get(drip)).toMatchObject({ selectedTotal: 50, localAddition: -24, total: 26 })
    expect(first.get(set)?.additions.find(row => row.role === 'set')?.effect).toBe(4)
    expect(first.get(drip)?.additions.find(row => row.role === 'part')?.effect).toBe(-24)

    const marked = data(settings, {
      assemblyTasks: [assemblyTask()],
      assemblyReports: [report('report', 4, { moySkladPostedQuantity: 1 })],
    })
    const second = moySkladStockAvailability(marked).products
    expect(second.get(set)).toMatchObject({ localAddition: 3, total: 8 })
    expect(second.get(drip)).toMatchObject({ localAddition: -18, total: 32 })

    const legacy = data(settings, {
      assemblyTasks: [assemblyTask()],
      assemblyReports: [report('report', 4, { moySkladPostedAt: at })],
    })
    expect(moySkladStockAvailability(legacy).products.get(set)).toMatchObject({ localAddition: 0, total: 5 })
    expect(moySkladStockAvailability(legacy).products.get(drip)).toMatchObject({ localAddition: 0, total: 50 })
  })

  it('не удваивает исправленный отчёт и не начисляет добавку отменённому нулевому отчёту', () => {
    const settings = makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
      { storeId: storeC, name: 'Склад наборов', quantity: 5 },
    ]))
    const corrected = data(settings, {
      assemblyTasks: [assemblyTask()],
      assemblyReports: [report('report', 2, { originalQuantity: 4, previousQuantity: 4, correctedAt: at, correctionComment: 'Пересчёт' })],
    })
    expect(moySkladStockAvailability(corrected).products.get(set)).toMatchObject({ localAddition: 2, total: 7 })
    expect(moySkladStockAvailability(corrected).products.get(drip)).toMatchObject({ localAddition: -12, total: 38 })

    const cancelled = data(settings, {
      assemblyTasks: [assemblyTask()],
      assemblyReports: [report('report', 0, { originalQuantity: 4, previousQuantity: 4, correctedAt: at, correctionComment: 'Отмена' })],
    })
    expect(moySkladStockAvailability(cancelled).products.get(set)).toMatchObject({ localAddition: 0, total: 5 })
    expect(moySkladStockAvailability(cancelled).products.get(drip)).toMatchObject({ localAddition: 0, total: 50 })
  })

  it('показывает неполноту, если выбранный склад не ответил, и честно принимает ноль', () => {
    const missing = data(makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: null },
    ])))
    const broken = moySkladStockAvailability(missing).products.get(drip)!
    expect(broken).toMatchObject({
      knownTotal: 20, selectedTotal: null, total: null, incomplete: true,
      missingStoreIds: [storeB], missingStoreNames: ['Склад Б'], snapshotState: 'ok',
    })
    expect(broken.incompleteReasons.join(' ')).toContain('Склад Б')

    const zero = data(makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 0 },
    ])))
    expect(moySkladStockAvailability(zero).products.get(drip)).toMatchObject({
      selectedTotal: 20, total: 20, incomplete: false, missingStoreIds: [],
    })

    const withoutRow = data(makeSettings([{ id: set, quantity: 7, stores: [{ storeId: storeC, name: 'Склад наборов', quantity: 7 }] }]))
    const absent = moySkladStockAvailability(withoutRow).products.get(drip)!
    expect(absent).toMatchObject({ selectedTotal: null, total: null, incomplete: true, knownTotal: 0 })
    expect(absent.missingStoreIds).toEqual([storeA, storeB])
    expect(absent.incompleteReasons.join(' ')).toContain('Нет данных')
  })

  it('не учитывает склад дважды при повторе в настройках и в снимке, а конфликт считает неполнотой', () => {
    const duplicated = data(makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
    ]), sources({ drips: [storeA, storeA, storeB], sets: [storeC], smols: [], smolProducts: [] })))
    expect(moySkladStockAvailability(duplicated).products.get(drip)).toMatchObject({
      selectedStoreIds: [storeA, storeB], selectedTotal: 50, total: 50, incomplete: false,
    })

    const conflicting = data(makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeA, name: 'Склад А', quantity: 7 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
    ])))
    const conflict = moySkladStockAvailability(conflicting).products.get(drip)!
    expect(conflict).toMatchObject({ selectedTotal: null, total: null, incomplete: true })
    expect(conflict.incompleteReasons.join(' ')).toContain('Склад А')
  })

  it('отдельно сообщает об отсутствии привязки и не подставляет товар по названию', () => {
    const settings = makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
    ]))
    const unlinked = data(settings, {
      lots: [lot('lot-unlinked')],
      productionEntries: [release('unlinked-release', 3, { lotId: 'lot-unlinked' })],
    })
    const result = moySkladStockAvailability(unlinked)
    expect(result.unlinked).toEqual([expect.objectContaining({ id: 'unlinked-release', kind: 'release' })])
    expect(result.unlinked[0].reason).toContain('привяз')
    // Одноимённый товар из словаря получает только собственный склад, без выпуска без привязки.
    expect(result.products.get(drip)?.localAddition).toBe(0)
    expect(result.products.get(drip)?.total).toBe(50)

    const brokenAssembly = data(settings, {
      assemblyTasks: [assemblyTask({ moySkladProductId: undefined })],
      assemblyReports: [report('report-no-set', 4)],
    })
    const broken = moySkladStockAvailability(brokenAssembly)
    expect(broken.unlinked).toEqual([expect.objectContaining({ id: 'report-no-set', kind: 'assembly' })])
    expect(broken.products.get(drip)?.localAddition).toBe(0)

    const brokenPart = data(settings, {
      assemblyTasks: [assemblyTask({ compositionSnapshot: [{
        id: 'part', country: 'Кения', coffeeName: 'Дрип Кения', formatId: 'drip', quantityPerSet: 6,
      }] })],
      assemblyReports: [report('report-no-part-link', 4)],
    })
    expect(moySkladStockAvailability(brokenPart).unlinked).toEqual([
      expect.objectContaining({ id: 'report-no-part-link', kind: 'assembly' }),
    ])
    expect(moySkladStockAvailability(brokenPart).products.get(set)?.localAddition).toBe(0)
  })

  it('не считает отсутствующий или устаревший снимок полным', () => {
    const rows = rowsWithStores([{ storeId: storeA, name: 'Склад А', quantity: 20 }, { storeId: storeB, name: 'Склад Б', quantity: 30 }])
    const settings = makeSettings(rows)
    const withoutSnapshot = { ...settings }
    delete withoutSnapshot.moySkladSkuSnapshot
    const missing = moySkladStockAvailability(data(withoutSnapshot)).products.get(drip)!
    expect(missing).toMatchObject({ snapshotState: 'missing', incomplete: true, selectedTotal: null, total: null })

    const staleSettings = { ...settings, moySkladUnitsPerItem: { [drip]: 2 } }
    const stale = moySkladStockAvailability(data(staleSettings)).products.get(drip)!
    expect(stale).toMatchObject({ snapshotState: 'stale', incomplete: true, selectedTotal: null, total: null })

    const withoutStores = data(makeSettings([{ id: drip, quantity: 50 }, { id: set, quantity: 7 }, { id: otherDrip, quantity: 11 }, { id: smol, quantity: 3 }]))
    const noBreakdown = moySkladStockAvailability(withoutStores).products.get(drip)!
    expect(noBreakdown).toMatchObject({ incomplete: true, selectedTotal: null, total: null })
    expect(noBreakdown.incompleteReasons.join(' ')).toContain('разбивк')
  })

  it('читает остатки только своей категории и не смешивает склады наборов и дрипов', () => {
    const settings = makeSettings(rowsWithStores([
      { storeId: storeA, name: 'Склад А', quantity: 20 },
      { storeId: storeB, name: 'Склад Б', quantity: 30 },
      { storeId: storeC, name: 'Склад наборов', quantity: 7 },
    ]))
    const result = moySkladStockAvailability(data(settings, { lots: [lot('lot-1', drip)] })).products
    expect(result.get(set)).toMatchObject({ selectedStoreIds: [storeC], selectedTotal: 7, total: 7 })
    expect(result.get(smol)).toMatchObject({ selectedStoreIds: [], selectedTotal: null, total: null, incomplete: true })
  })
})

describe('старые отметки сборки', () => {
  it('читает postedQuantity, а при его отсутствии — postedAt', () => {
    expect(moySkladAssemblyPostedQuantity(report('r', 4, { moySkladPostedQuantity: 3 }))).toBe(3)
    expect(moySkladAssemblyPostedQuantity(report('r', 4, { moySkladPostedQuantity: 0, moySkladPostedAt: at }))).toBe(0)
    expect(moySkladAssemblyPostedQuantity(report('r', 4, { moySkladPostedAt: at }))).toBe(4)
    expect(moySkladAssemblyPostedQuantity(report('r', 4))).toBe(0)
  })
})
