import { createTestLot as createLot, createTestAssemblyPlan as createAssemblyPlan } from './catalogFixture'
import { acceptMoySkladSkuSnapshot, markMoySkladAssembly, moySkladSkuReport, moySkladStockScope } from '@/persistence/moySkladSku'
import { readAppSnapshot } from '@/persistence/snapshot'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSessionKey } from '@/domain/adminSession'
import { DEFAULT_SETTINGS, type ManualComposition } from '@/domain/types'
import { db, exportBackup, importBackup } from '@/persistence/db'
import { applyMoySkladSnapshot, updateMoySkladEntry } from '@/persistence/moySklad'
import { correctProductionEntry, ProductionCorrectionConflict } from '@/persistence/productionCorrection'
import { addEmployee, addManualComposition, cancelAssemblyTask, confirmAssemblyPlan, correctAssemblyReport, produce, reportAssembly } from '@/persistence/repository'

const day = '2025-10-09'
const time = (hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)
const testLot = async () => {
  const employee = await addEmployee('Анна', 'Лотова')
  const lot = await createLot({
    country: 'Эфиопия', name: 'Гуджи', roastDate: '2025-10-06', degassingDays: 3, weightKg: 0.484,
    allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.484 }],
  })
  const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
  return { lot, employee, task }
}

function sumStock() {
  return db.inventory.toArray().then((rows) => rows.reduce((sum, { quantity }) => sum + quantity, 0))
}

function snapshot(lotId: string, quantity: number, hour: number) {
  return {
    id: `snapshot-${hour}`, startedAt: time(hour).toISOString(), fetchedAt: time(hour).toISOString(),
    rows: [{ lotId, formatId: 'drip', purpose: 'x16', quantity }],
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(time(9))
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === adminSessionKey ? 'yes' : null })
  await db.transaction('rw', db.tables, async () => { for (const table of db.tables) await table.clear() })
  await db.settings.put(DEFAULT_SETTINGS)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('правка выпуска и сборки без обязательного закрытия смены', () => {
  it('откатывает конфликт 40 → 30 после списания 35 и связывает его с отчётом', async () => {
    const { lot, employee, task } = await testLot()
    await produce(task.id, 40, employee.id)
    const composition: ManualComposition = { id: 'limit', name: 'Гуджи', kind: 'limit', createdAt: time(9).toISOString(), enabled: true,
      items: [{ id: 'guji', country: lot.country, coffeeName: lot.name, moySkladProductId: lot.moySkladProductId, formatId: 'drip', quantityPerSet: 1 }] }
    await db.manualCompositions.put(composition)
    const plan = await createAssemblyPlan([{ composition, quantity: 35 }], day)
    const assembly = (await db.assemblyTasks.where('planId').equals(plan).first())!
    await confirmAssemblyPlan(plan)
    await reportAssembly(assembly.id, employee.id, 35)
    const report = (await db.assemblyReports.toArray())[0]
    const entry = (await db.productionEntries.toArray())[0]
    vi.setSystemTime(new Date('2025-10-10T09:00:00Z'))
    const before = (await exportBackup()).data
    await expect(correctProductionEntry(entry.id, 30, 'Пересчёт')).rejects.toBeInstanceOf(ProductionCorrectionConflict)
    await expect(correctProductionEntry(entry.id, 30, 'Пересчёт')).rejects.toMatchObject({ taskIds: [assembly.id], reportIds: [report.id] })
    expect((await exportBackup()).data).toEqual(before)

    await correctAssemblyReport(report.id, 30, 'Собрали меньше')
    expect(await sumStock()).toBe(10)
    await cancelAssemblyTask(assembly.id, 'Остаток не переносим')
    await correctProductionEntry(entry.id, 30, 'Уточнён выпуск')
    expect(await sumStock()).toBe(0)
    expect(await db.adjustments.toArray()).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityId: entry.id, previousValue: 40, newValue: 30, author: 'Администратор', reason: 'Уточнён выпуск' }),
      expect.objectContaining({ entityId: report.id, previousValue: 35, newValue: 30, author: 'Администратор' }),
    ]))
  })
})

describe('снимок остатков МоегоСклада', () => {
  it('применяет отметку только со свежим снимком и сохраняет локальное списание', async () => {
    const { lot, employee, task } = await testLot()
    await applyMoySkladSnapshot(snapshot(lot.id, 100, 9))
    vi.setSystemTime(time(10))
    await produce(task.id, 20, employee.id)
    expect(await sumStock()).toBe(120)
    const entry = (await db.productionEntries.toArray())[0]
    vi.setSystemTime(time(12))
    expect(await updateMoySkladEntry(entry.id, true, 'https://online.moysklad.ru/app/#operation')).toBe(true)

    await applyMoySkladSnapshot(snapshot(lot.id, 100, 11))
    expect(await sumStock()).toBe(120)
    await applyMoySkladSnapshot(snapshot(lot.id, 120, 13))
    expect(await sumStock()).toBe(120)
    expect(await db.productionEntries.get(entry.id)).toMatchObject({ moySkladApplied: true })
    const composition: ManualComposition = { id: 'x6', name: 'Гуджи', kind: 'x6', createdAt: time(9).toISOString(), enabled: true,
      items: [{ id: 'guji', country: lot.country, coffeeName: lot.name, moySkladProductId: lot.moySkladProductId, formatId: 'drip', quantityPerSet: 6 }] }
    await db.manualCompositions.put(composition)
    const plan = await createAssemblyPlan([{ composition, quantity: 1 }], day)
    const assembly = (await db.assemblyTasks.where('planId').equals(plan).first())!
    await confirmAssemblyPlan(plan)
    await reportAssembly(assembly.id, employee.id, 1)
    await applyMoySkladSnapshot(snapshot(lot.id, 120, 14))
    expect(await sumStock()).toBe(114)
    const good = await exportBackup()
    await expect(applyMoySkladSnapshot(snapshot(lot.id, 20, 15))).rejects.toThrow('не покрывает')
    expect((await exportBackup()).data).toEqual(good.data)
    await importBackup(good)
    expect(await sumStock()).toBe(114)
  })
})

it('применяет частичное проведение выпуска только с новым снимком', async () => {
  const { lot, employee, task } = await testLot()
  await applyMoySkladSnapshot(snapshot(lot.id, 100, 9))
  vi.setSystemTime(time(10))
  await produce(task.id, 20, employee.id)
  const [entry] = await db.productionEntries.toArray()
  vi.setSystemTime(time(12))
  await updateMoySkladEntry(entry.id, 12, '')
  await applyMoySkladSnapshot(snapshot(lot.id, 100, 11))
  expect(await sumStock()).toBe(120)
  await applyMoySkladSnapshot(snapshot(lot.id, 112, 13))
  expect(await sumStock()).toBe(120)
  expect(await db.productionEntries.get(entry.id)).toMatchObject({ moySkladAppliedQuantity: 12, moySkladPostedQuantity: 12 })
  vi.setSystemTime(time(14))
  await updateMoySkladEntry(entry.id, true, '')
  await applyMoySkladSnapshot(snapshot(lot.id, 120, 15))
  expect(await sumStock()).toBe(120)
  expect(await db.productionEntries.get(entry.id)).toMatchObject({ moySkladAppliedQuantity: 20, moySkladApplied: true })
})


it('сверяет частичную сборку по набору и дрипам атомарно', async () => {
  const { lot, employee } = await testLot()
  const drip = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const set = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  const product = (id: string, category: 'drips' | 'sets') => ({
    id, name: category, article: '', group: '', unit: 'шт', type: 'product', categories: [category], active: true,
  })
  const settings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: time(9).toISOString(), products: [product(drip, 'drips'), product(set, 'sets')] } }
  await db.settings.put(settings)
  await db.lots.update(lot.id, { moySkladProductId: drip })
  await db.assemblyTasks.add({
    id: 'assembly', planId: 'plan', compositionId: 'recipe', compositionKind: 'x16', moySkladProductId: set,
    compositionSnapshot: [{ id: 'part', country: lot.country, coffeeName: lot.name, formatId: 'drip', moySkladProductId: drip, quantityPerSet: 16 }],
    name: 'Набор', plannedQuantity: 2, completedQuantity: 2, status: 'completed', productionDate: day, createdAt: time(9).toISOString(),
  })
  await db.assemblyReports.add({
    id: 'report', taskId: 'assembly', employeeId: employee.id, quantity: 2, deductions: [], productionDate: day, createdAt: time(9).toISOString(),
  })
  const skuSnapshot = (hour: number, drips: number | null, sets: number) => ({
    startedAt: time(hour).toISOString(), fetchedAt: time(hour).toISOString(), rows: [{ id: drip, quantity: drips }, { id: set, quantity: sets }],
  })
  const totals = async () => moySkladSkuReport(await readAppSnapshot()).rows.map(row => row.total)
  await acceptMoySkladSkuSnapshot(skuSnapshot(10, 100, 0), settings)
  expect(await totals()).toEqual([68, 2])
  vi.setSystemTime(time(11))
  await markMoySkladAssembly('report', 1)
  const observed = skuSnapshot(12, null, 1)
  Object.assign(observed.rows[0], { unit: 'шт.', stores: [{ storeId: drip, name: 'Тестовый склад', quantity: 84 }] })
  await expect(acceptMoySkladSkuSnapshot(observed, settings)).rejects.toThrow('не покрывает')
  expect(await totals()).toEqual([68, 2])
  const report = moySkladSkuReport(await readAppSnapshot(), observed)
  expect(report).toMatchObject({ snapshotAt: time(10).toISOString(), observedAt: time(12).toISOString() })
  expect(report.rows[0]).toMatchObject({ physical: 100, local: -32, observedUnit: 'шт.', observedStores: [{ quantity: 84 }] })
  expect(report.rows[1]).toMatchObject({ physical: 0, assembled: 2, localPhysical: null })
  const partial = skuSnapshot(13, 84, 1)
  await acceptMoySkladSkuSnapshot(partial, settings)
  await acceptMoySkladSkuSnapshot(partial, settings)
  expect(await totals()).toEqual([68, 2])
  expect((await db.assemblyReports.get('report'))?.moySkladAppliedQuantity).toBe(1)
  vi.setSystemTime(time(14))
  await markMoySkladAssembly('report', 2)
  await acceptMoySkladSkuSnapshot(skuSnapshot(15, 68, 2), settings)
  expect(await totals()).toEqual([68, 2])
})

it('показывает остаток локальных партий независимо от проведённого выпуска и помечает устаревшие настройки', async () => {
  const { lot, employee, task } = await testLot()
  const product = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const store = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  const settings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: time(9).toISOString(), products: [{
    id: product, name: 'Дрип', article: '', group: '', unit: 'шт.', type: 'product', categories: ['drips' as const], active: true,
  }] } }
  await db.settings.put(settings)
  await db.lots.update(lot.id, { moySkladProductId: product })
  await produce(task.id, 20, employee.id)
  const [entry] = await db.productionEntries.toArray()
  vi.setSystemTime(time(10))
  await updateMoySkladEntry(entry.id, true, '')
  const accepted = { startedAt: time(11).toISOString(), fetchedAt: time(11).toISOString(), rows: [{
    id: product, quantity: 20, unit: 'упак.', stores: [{ storeId: store, name: 'Тестовый склад', quantity: 2 }],
  }] }
  await acceptMoySkladSkuSnapshot(accepted, settings)
  const before = moySkladSkuReport(await readAppSnapshot())
  expect(before.staleSnapshot).toBe(false)
  expect(before.rows[0]).toMatchObject({ physical: 20, local: 0, localPhysical: 20, storesUnit: 'упак.', stores: [{ quantity: 2 }] })

  await db.settings.update('settings', { moySkladUnitsPerItem: { [product]: 12 } })
  const observed = { ...accepted, startedAt: time(12).toISOString(), fetchedAt: time(12).toISOString(), scope: moySkladStockScope(settings) }
  await expect(acceptMoySkladSkuSnapshot(observed, settings))
    .rejects.toThrow('Источники или коэффициенты изменились')
  const stale = moySkladSkuReport(await readAppSnapshot())
  expect(stale.staleSnapshot).toBe(true)
  expect(stale.rows[0]).toEqual(before.rows[0])
  expect(moySkladSkuReport(await readAppSnapshot(), observed)).toMatchObject({ staleObserved: true, rows: [
    { stores: accepted.rows[0].stores, observedStores: observed.rows[0].stores },
  ] })

  await db.settings.update('settings', { moySkladSkuSnapshot: { ...accepted, rows: [{ id: product, quantity: 20 }] } })
  expect(moySkladSkuReport(await readAppSnapshot())).toMatchObject({ staleSnapshot: true, rows: [{ physical: 20, stores: undefined }] })
})

it('резервирует СМОЛ со склада МоегоСклада без настроенного источника обычных дрипов', async () => {
  const smol = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const set = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  const storeId = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
  const group = { id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', includeSubgroups: false }
  const settings = { ...DEFAULT_SETTINGS,
    moySkladSources: {
      drips: { groups: [], storeIds: [] }, sets: { groups: [], storeIds: [] },
      smols: { groups: [group], storeIds: [storeId] }, smolProducts: { groups: [], storeIds: [] },
    },
    moySkladCatalog: { updatedAt: time(9).toISOString(), products: (['smols', 'sets'] as const).map((category, index) => ({
      id: index ? set : smol, name: index ? 'СМОЛ ×6' : 'СМОЛ 30 г', article: '', group: '', unit: 'шт.', type: 'product', categories: [category], active: true,
    })) },
  }
  await db.settings.put(settings)
  await acceptMoySkladSkuSnapshot({
    startedAt: time(10).toISOString(), fetchedAt: time(10).toISOString(), rows: [{ id: smol, quantity: 60 }],
  }, settings)
  await addManualComposition('smol6', [
    { id: 'part', country: 'МойСклад', coffeeName: 'СМОЛ 30 г', formatId: 'smol30', moySkladProductId: smol, quantityPerSet: 6 },
  ], set)
  const [composition] = await db.manualCompositions.toArray()
  const planId = await createAssemblyPlan([{ composition, quantity: 1 }], day)
  await confirmAssemblyPlan(planId)
  const task = (await db.assemblyTasks.where('planId').equals(planId).first())!
  const smolBalance = async () => moySkladSkuReport(await readAppSnapshot()).rows.find(row => row.id === smol)
  expect(await smolBalance()).toMatchObject({ available: 54, reserved: 6 })
  await cancelAssemblyTask(task.id, 'Проверка освобождения резерва СМОЛ')
  expect(await smolBalance()).toMatchObject({ available: 60, reserved: 0 })
})

it('резервирует и списывает складские дрипы без локального выпуска и без двойного списания после проведения', async () => {
  const drip = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const set = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  const storeId = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
  const group = { id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', includeSubgroups: false }
  const settings = { ...DEFAULT_SETTINGS,
    moySkladSources: {
      drips: { groups: [group], storeIds: [storeId] }, sets: { groups: [group], storeIds: [storeId] },
      smols: { groups: [], storeIds: [] }, smolProducts: { groups: [], storeIds: [] },
    },
    moySkladCatalog: { updatedAt: time(9).toISOString(), products: (['drips', 'sets'] as const).map((category, index) => ({
      id: index ? set : drip, name: category, article: '', group: '', unit: 'шт', type: 'product', categories: [category], active: true,
    })) },
  }
  await db.settings.put(settings)
  const employee = await addEmployee('Анна', 'Лотова')
  const skuSnapshot = (hour: number, drips: number, sets: number) => ({
    startedAt: time(hour).toISOString(), fetchedAt: time(hour).toISOString(), rows: [{ id: drip, quantity: drips }, { id: set, quantity: sets }],
  })
  await acceptMoySkladSkuSnapshot(skuSnapshot(10, 20, 0), settings)
  await addManualComposition('limit', [
    { id: 'part', country: 'МойСклад', coffeeName: 'Дрип', formatId: 'drip', moySkladProductId: drip, quantityPerSet: 3 },
  ], set)
  const [composition] = await db.manualCompositions.toArray()
  const first = await createAssemblyPlan([{ composition, quantity: 5 }], day)
  const second = await createAssemblyPlan([{ composition, quantity: 5 }], day)
  const confirmations = await Promise.allSettled([confirmAssemblyPlan(first), confirmAssemblyPlan(second)])
  expect(confirmations.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  const task = (await db.assemblyTasks.toArray()).find(row => row.status === 'confirmed')!
  const readDrip = async () => moySkladSkuReport(await readAppSnapshot()).rows.find(row => row.id === drip)
  expect(await readDrip()).toMatchObject({ localPhysical: null, physical: 20, available: 5, reserved: 15 })
  await expect(acceptMoySkladSkuSnapshot(skuSnapshot(11, 10, 0), settings))
    .rejects.toThrow('активный резерв сборки: drips: остаток 10 шт. меньше резерва 15 шт.')
  await reportAssembly(task.id, employee.id, 2)
  const [report] = await db.assemblyReports.toArray()
  expect(report.deductions).toMatchObject([{ inventoryLotId: 'moysklad-sku:' + drip, quantity: 6 }])
  expect(await readDrip()).toMatchObject({ physical: 20, available: 5, reserved: 9, local: -6 })

  vi.setSystemTime(time(12))
  await markMoySkladAssembly(report.id, 2)
  expect(await readDrip()).toMatchObject({ physical: 20, available: 5, local: -6 })
  await acceptMoySkladSkuSnapshot(skuSnapshot(13, 14, 2), settings)
  expect(await readDrip()).toMatchObject({ physical: 14, available: 5, reserved: 9, local: 0 })
  expect(await db.inventory.get('moysklad-sku:' + drip)).toMatchObject({ quantity: 14, reserved: 9 })
  await cancelAssemblyTask(task.id, 'Остаток отменён')
  expect(await readDrip()).toMatchObject({ available: 14, reserved: 0 })

  vi.setSystemTime(time(14))
  const lot = await createLot({ country: 'Эфиопия', name: 'Гуджи', moySkladProductId: drip,
    roastDate: '2025-10-06', degassingDays: 3, weightKg: 0.484,
    allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.484 }],
  })
  const production = (await db.productionTasks.where('lotId').equals(lot.id).first())!
  await produce(production.id, 6, employee.id)
  const [entry] = await db.productionEntries.toArray()
  await updateMoySkladEntry(entry.id, true, '')
  await acceptMoySkladSkuSnapshot(skuSnapshot(15, 20, 2), settings)
  expect(await readDrip()).toMatchObject({ available: 20, localPhysical: 6 })
  const tooLarge = await createAssemblyPlan([{ composition, quantity: 7 }], '2025-10-10')
  await expect(confirmAssemblyPlan(tooLarge)).rejects.toThrow('не хватает 1 шт.')
  const mixed = await createAssemblyPlan([{ composition, quantity: 3 }], day)
  await confirmAssemblyPlan(mixed)
  const mixedTask = (await db.assemblyTasks.where('planId').equals(mixed).first())!
  await reportAssembly(mixedTask.id, employee.id, 3)
  const [mixedReport] = await db.assemblyReports.where('taskId').equals(mixedTask.id).toArray()
  expect(mixedReport.deductions.map(item => item.quantity)).toEqual([6, 3])
})

it('при расхождении проведённого выпуска блокирует новый резерв до сверки и сохраняет старый', async () => {
  const { task, lot, employee } = await testLot()
  const id = lot.moySkladProductId!
  const settings = (await db.settings.get('settings'))!
  const source = { groups: [{ id: crypto.randomUUID(), includeSubgroups: false }], storeIds: [crypto.randomUUID()] }
  const empty = { groups: [], storeIds: [] }
  settings.moySkladSources = { drips: source, sets: empty, smols: empty, smolProducts: empty }
  await db.settings.put(settings)
  await produce(task.id, 20, employee.id)
  const [entry] = await db.productionEntries.toArray()
  await updateMoySkladEntry(entry.id, 20, '')
  const accept = (hour: number, quantity: number) => acceptMoySkladSkuSnapshot({
    startedAt: time(hour).toISOString(), fetchedAt: time(hour).toISOString(), rows: [{ id, quantity }],
  }, settings)
  await accept(10, 20)
  const composition: ManualComposition = {
    id: 'coffee', kind: 'x6', name: 'Шесть', enabled: true, createdAt: time(9).toISOString(),
    items: [{ id: 'a', formatId: 'drip', country: lot.country, coffeeName: lot.name, moySkladProductId: id, quantityPerSet: 6 }],
  }
  await db.manualCompositions.add(composition)
  const plan = () => createAssemblyPlan([{ composition, quantity: 1 }], day)
  await confirmAssemblyPlan(await plan())
  await accept(11, 0)
  const second = await plan()
  await expect(confirmAssemblyPlan(second)).rejects.toThrow('Сверьте остатки')
  expect((await db.inventory.toArray())[0]).toMatchObject({ quantity: 20, reserved: 6 })
  await accept(12, 20)
  await confirmAssemblyPlan(second)
  expect((await db.inventory.toArray())[0].reserved).toBe(12)
})
