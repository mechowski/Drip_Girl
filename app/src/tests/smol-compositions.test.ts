import { createTestLot as createLot, createTestAssemblyPlan as createAssemblyPlan, testCatalogProduct } from './catalogFixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSessionKey } from '@/domain/adminSession'
import { allocateStock, matchDemands, taskDemands } from '@/domain/calculations'
import { compositionItemFormatIds, compositionKindLabel, validateManualComposition } from '@/domain/compositions'
import { DEFAULT_SETTINGS, type CompositionItem, type FormatId, type ManualCompositionKind } from '@/domain/types'
import { db, exportBackup, importBackup, validateBackup } from '@/persistence/db'
import { addManualComposition, updateManualComposition } from '@/persistence/compositions'
import { addEmployee, confirmAssemblyPlan, produce, renamePurpose, reportAssembly, updateSettings } from '@/persistence/repository'

function admin(value = true) {
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === adminSessionKey && value ? 'yes' : null })
}

function item(id: string, formatId: FormatId, quantityPerSet: number, name = 'Руанда Перископ'): CompositionItem {
  return { id, country: 'Руанда', coffeeName: name, formatId, quantityPerSet, inventoryLotId: `lot-${id}` }
}

async function produceFormat(name: string, formatId: 'smol30' | 'smol60', quantity: number, employeeId: string) {
  const lot = await createLot({
    country: 'Руанда', name, roastDate: '2025-11-02', weightKg: quantity * 0.07, degassingDays: 3,
    allocations: [{ formatId, purpose: formatId, weightKg: quantity * 0.07 }],
  })
  const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
  await produce(task.id, quantity, employeeId)
  return lot
}

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => { for (const table of db.tables) await table.clear() })
  await db.settings.put({ ...DEFAULT_SETTINGS, nonWorkingDays: [], workingOverrides: [] })
  admin()
})

afterEach(() => vi.unstubAllGlobals())

describe('ручные составы СМОЛ: правила и единые теги', () => {
  it('проверяет состав Смол ×6: один лот, шесть пакетов формата 30 или 60 г', () => {
    expect(compositionItemFormatIds('smol6')).toEqual(['smol30', 'smol60'])
    expect(() => validateManualComposition('Смол', 'smol6', [item('a', 'smol30', 6)])).not.toThrow()
    expect(() => validateManualComposition('Смол', 'smol6', [item('a', 'smol60', 6)])).not.toThrow()
    expect(() => validateManualComposition('Смол', 'smol6', [item('a', 'smol30', 5)])).toThrow('шесть пакетов')
    expect(() => validateManualComposition('Смол', 'smol6', [item('a', 'smol30', 3), item('b', 'smol30', 3)])).toThrow('один лот')
    expect(() => validateManualComposition('Смол', 'smol6', [item('a', 'drip', 6)])).toThrow('СМОЛ 30 г и СМОЛ 60 г')
  })

  it('проверяет состав Смол ассорти ×6: позиции СМОЛ с суммой ровно 6', () => {
    expect(compositionItemFormatIds('smolAssorti6')).toEqual(['smol30', 'smol60'])
    expect(() => validateManualComposition('Ассорти', 'smolAssorti6', [item('a', 'smol30', 3), item('b', 'smol60', 3)])).not.toThrow()
    expect(() => validateManualComposition('Ассорти', 'smolAssorti6', [item('a', 'smol30', 1), item('b', 'smol30', 2, 'Бразилия'), item('c', 'smol60', 3)])).not.toThrow()
    expect(() => validateManualComposition('Ассорти', 'smolAssorti6', [item('a', 'smol30', 1)])).toThrow('равна 6')
    expect(() => validateManualComposition('Ассорти', 'smolAssorti6', [item('a', 'smol30', 4), item('b', 'smol60', 4)])).toThrow('равна 6')
    expect(() => validateManualComposition('Ассорти', 'smolAssorti6', [item('a', 'smol30', 5), item('b', 'mega', 1)])).toThrow('СМОЛ 30 г и СМОЛ 60 г')
    expect(() => validateManualComposition('Лимита', 'limit', [item('a', 'smol30', 6)])).toThrow('обычные дрипы и Мега')
  })

  it('подписи видов составов следуют за переименованием назначений и форматов в админке', async () => {
    const defaults = DEFAULT_SETTINGS
    expect(compositionKindLabel('limit', defaults)).toBe('Лимита')
    expect(compositionKindLabel('smol6', defaults)).toBe('Смол ×6')
    expect(compositionKindLabel('smolAssorti6', defaults)).toBe('Смол ассорти ×6')

    await renamePurpose('limit', 'Лимитка')
    await renamePurpose('x16', 'Коллекция')
    await renamePurpose('x6', 'Набор 6')
    await updateSettings({ formats: DEFAULT_SETTINGS.formats.map((format) => format.id === 'drip' ? { ...format, name: 'Классика' } : format) })
    const settings = (await db.settings.get('settings'))!
    expect(compositionKindLabel('limit', settings)).toBe('Лимитка')
    expect(compositionKindLabel('x16', settings)).toBe('Коллекция')
    expect(compositionKindLabel('x6', settings)).toBe('Классика Набор 6')
  })

  it('сохраняет новые виды составов и пропускает их через резервную копию', async () => {
    const setOne = await testCatalogProduct('Набор Смол 60', 'sets')
    const setTwo = await testCatalogProduct('Набор Смол ассорти', 'sets')
    const items60: CompositionItem[] = [{ id: 'i1', country: 'Руанда', coffeeName: 'Нгома', formatId: 'smol60', quantityPerSet: 6 }]
    const mixed: CompositionItem[] = [
      { id: 'i2', country: 'Руанда', coffeeName: 'Нгома', formatId: 'smol30', quantityPerSet: 4 },
      { id: 'i3', country: 'Бразилия', coffeeName: 'Серрадо', formatId: 'smol60', quantityPerSet: 2 },
    ]
    await addManualComposition('smol6', items60, setOne)
    await expect(addManualComposition('smolAssorti6', mixed.map((row) => ({ ...row, quantityPerSet: 1 })), setTwo)).rejects.toThrow('равна 6')
    await addManualComposition('smolAssorti6', mixed, setTwo)

    const saved = await db.manualCompositions.toArray()
    expect(saved.map(({ name, kind }) => [kind, name]).sort()).toEqual([
      ['smol6', 'Набор Смол 60'],
      ['smolAssorti6', 'Набор Смол ассорти'],
    ])
    const single = saved.find((row) => row.kind === 'smol6')!
    const assorti = saved.find((row) => row.kind === 'smolAssorti6')!
    await updateManualComposition(single.id, 'smol6' satisfies ManualCompositionKind, items60.map((row) => ({ ...row, formatId: 'smol30' as const })))

    const backup = await exportBackup()
    expect(() => validateBackup(backup)).not.toThrow()
    await db.manualCompositions.clear()
    await importBackup(backup)
    expect(await db.manualCompositions.toArray()).toHaveLength(2)
    expect((await db.manualCompositions.get(single.id))?.items[0].formatId).toBe('smol30')
    expect((await db.manualCompositions.get(assorti.id))?.kind).toBe('smolAssorti6')
  })

  it('собирает Смол ×6 и Смол ассорти ×6 из нужных форматов без переназначения 30/60 г', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lotA = await produceFormat('Нгома', 'smol30', 12, employee.id)
    await produceFormat('Нгома', 'smol60', 12, employee.id)
    await produceFormat('Поллунг', 'smol60', 12, employee.id)

    const six60: CompositionItem[] = [{ id: 's6', country: 'Руанда', coffeeName: 'Нгома', formatId: 'smol60', quantityPerSet: 6 }]
    await addManualComposition('smol6', six60, await testCatalogProduct('Смол Нгома 60 ×6', 'sets'))
    const singleComp = (await db.manualCompositions.toArray())[0]

    const mixItems: CompositionItem[] = [
      { id: 'm30', country: 'Руанда', coffeeName: 'Нгома', formatId: 'smol30', quantityPerSet: 3 },
      { id: 'm60', country: 'Руанда', coffeeName: 'Поллунг', formatId: 'smol60', quantityPerSet: 3 },
    ]
    await addManualComposition('smolAssorti6', mixItems, await testCatalogProduct('Смол ассорти ×6', 'sets'))
    const mixComp = (await db.manualCompositions.toArray()).find((row) => row.id !== singleComp.id)!

    // Создаём состав с явной привязкой к лотам Нгома/Поллунг, чтобы проверить списание конкретного стока.
    const lotB = (await db.lots.toArray()).find((row) => row.name === 'Поллунг')!
    const pinnedMix = mixItems.map((row) => ({ ...row, inventoryLotId: row.formatId === 'smol30' ? lotA.id : lotB.id }))
    await updateManualComposition(mixComp.id, 'smolAssorti6', pinnedMix)
    const updatedMix = (await db.manualCompositions.get(mixComp.id))!

    const planId = await createAssemblyPlan([{ composition: singleComp, quantity: 2 }, { composition: updatedMix, quantity: 2 }])
    await confirmAssemblyPlan(planId)

    // Зарезервировано: 12 шт. smol60 Нгома (2 × 6) и по 6 шт. smol30 Нгома и smol60 Поллунг (2 × 3).
    const stock = await db.inventory.toArray()
    const reservedByFormatAndCoffee = stock.map((row) => `${row.formatId}:${row.coffeeName}:${row.reserved}`).sort()
    expect(reservedByFormatAndCoffee).toEqual(['smol30:Нгома:6', 'smol60:Нгома:12', 'smol60:Поллунг:6'])
    expect(stock.every((row) => row.purpose === row.formatId)).toBe(true)
    expect(allocateStock(taskDemands(await db.assemblyTasks.toArray()), stock).moves).toEqual([])

    const tasks = await db.assemblyTasks.where('planId').equals(planId).toArray()
    for (const task of tasks) await reportAssembly(task.id, employee.id, 2)

    const after = await db.inventory.toArray()
    expect(after.map((row) => `${row.formatId}:${row.coffeeName}:${row.quantity}:${row.reserved}`).sort()).toEqual([
      'smol30:Нгома:6:0',
      'smol60:Нгома:0:0',
      'smol60:Поллунг:6:0',
    ])
    expect((await db.assemblyTasks.where('planId').equals(planId).toArray()).every((row) => row.status === 'completed')).toBe(true)
    expect(matchDemands(updatedMix.items, 1, 'smolAssorti6').map((row) => row.purpose)).toEqual(['smol30', 'smol60'])
  })
})
