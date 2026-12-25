import { createTestLot as createLot } from './catalogFixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSessionKey } from '@/domain/adminSession'
import { isPrivateLabel, purposesForFormat, taskDemands } from '@/domain/calculations'
import { DEFAULT_PURPOSES, DEFAULT_SETTINGS, SCHEMA_VERSION, type AppSettings, type AssemblyTask } from '@/domain/types'
import { migrateLegacyPurposes, purposeName, purposeUsage, resolvePurposeKey } from '@/domain/purposes'
import { db, exportBackup, importBackup } from '@/persistence/db'
import { migrateStoredData } from '@/persistence/migrations'
import { addEmployee, addPurpose, produce, renamePurpose } from '@/persistence/repository'
import { readAppSnapshot } from '@/persistence/snapshot'

const base = {
  country: 'Колумбия', name: 'Эль Параисо', roastDate: '2025-10-06', weightKg: 0.242, degassingDays: 3,
  allocations: [{ formatId: 'drip' as const, purpose: 'x16', weightKg: 0.242 }],
}

const legacyNames: Record<string, string> = {
  x6: '×6', x16: '×16', x30: '×30', stm: 'СТМ', mega: 'Мега',
  subscription: 'Подписка', limit: 'Лимита', smol30: '30 г', smol60: '60 г',
}
const toLegacy = (value: string) => legacyNames[value] ?? value

function admin(value = true) {
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === adminSessionKey && value ? 'yes' : null })
}

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) await table.clear()
    await db.settings.put(DEFAULT_SETTINGS)
  })
  admin()
})

afterEach(() => vi.unstubAllGlobals())

describe('назначения: ключи, переименование и миграция', () => {
  it('переносит старые названия в постоянные ключи, включая пользовательские назначения', () => {
    const legacy = {
      settings: { purposes: [...DEFAULT_PURPOSES.map((item) => item.name), 'Особое'] },
      allocations: [{ purpose: '×16' }, { purpose: 'Особое' }],
      productionTasks: [{ purpose: 'СТМ' }],
      inventory: [{ purpose: '×16', sourceLotId: 'lot', formatId: 'drip', moySkladKey: JSON.stringify(['lot', 'drip', '×16']) }],
      expectedReservations: [{ purpose: '×16' }],
      productionEntries: [{ purposeQuantities: { '×16': 3, 'Особое': 1 } }],
      inventoryTransactions: [{ fromPurpose: '×16', toPurpose: '×6' }],
      dailyReports: [{ produced: [{ purposeQuantities: { '×30': 2 } }] }],
    }
    const migrated = migrateLegacyPurposes(legacy)
    const catalog = migrated.settings.purposes as unknown as Array<{ key: string; name: string }>
    expect(catalog.find((item) => item.name === '×16')).toEqual({ key: 'x16', name: '×16' })
    expect(catalog.find((item) => item.name === 'СТМ')).toEqual({ key: 'stm', name: 'СТМ' })
    const custom = catalog.find((item) => item.name === 'Особое')!
    expect(custom.key).toMatch(/^custom-/)
    expect(migrated.allocations).toEqual([{ purpose: 'x16' }, { purpose: custom.key }])
    expect(migrated.productionTasks).toEqual([{ purpose: 'stm' }])
    expect(migrated.inventory[0].purpose).toBe('x16')
    expect(migrated.inventory[0].moySkladKey).toBe(JSON.stringify(['lot', 'drip', 'x16']))
    expect(migrated.expectedReservations).toEqual([{ purpose: 'x16' }])
    expect(migrated.productionEntries).toEqual([{ purposeQuantities: { x16: 3, [custom.key]: 1 } }])
    expect(migrated.inventoryTransactions).toEqual([{ fromPurpose: 'x16', toPurpose: 'x6' }])
    expect(migrated.dailyReports).toEqual([{ produced: [{ purposeQuantities: { x30: 2 } }] }])
    const again = migrateLegacyPurposes(migrated)
    expect(again.settings.purposes).toEqual(catalog)
    expect(again.allocations).toEqual(migrated.allocations)
  })

  it('переименовывает назначение сквозным образом, сохраняет ключ и пишет журнал', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 4, employee.id)
    expect(purposeUsage(await readAppSnapshot(), 'x16')).toMatchObject({ lots: 1, tasks: 1, inventory: 1, entries: 1 })
    await expect(renamePurpose('x16', '   ')).rejects.toThrow('Введите название')
    await expect(renamePurpose('x16', '×6')).rejects.toThrow('уже есть')
    await expect(renamePurpose('x16', 'я'.repeat(41))).rejects.toThrow('длиннее')
    await renamePurpose('x16', 'Коллекция')
    const settings = (await db.settings.get('settings'))!
    expect(settings.purposes.find((item) => item.key === 'x16')).toEqual({ key: 'x16', name: 'Коллекция' })
    expect(purposeName(settings.purposes, 'x16')).toBe('Коллекция')
    expect((await db.allocations.toArray())[0].purpose).toBe('x16')
    expect((await db.inventory.toArray())[0].purpose).toBe('x16')
    expect((await db.productionEntries.toArray())[0].purposeQuantities).toEqual({ x16: 4 })
    const audit = (await db.auditEvents.toArray()).find((event) => event.entityType === 'purpose')!
    expect(audit.description).toContain('«×16»')
    expect(audit.description).toContain('«Коллекция»')
    expect(audit.description).toContain('лотов 1')
    admin(false)
    await expect(renamePurpose('x16', 'Снова')).rejects.toThrow('только администратор')
    await expect(addPurpose('Новое')).rejects.toThrow('только администратор')
  })

  it('добавляет назначение с собственным постоянным ключом', async () => {
    await addPurpose('Подарочный')
    const settings = (await db.settings.get('settings'))!
    const added = settings.purposes.find((item) => item.name === 'Подарочный')!
    expect(added.key).toMatch(/^custom-/)
    await expect(addPurpose('подарочный')).rejects.toThrow('уже есть')
    expect(purposeUsage(await readAppSnapshot(), added.key)).toMatchObject({ lots: 0, tasks: 0, inventory: 0 })
  })

  it('после переименования сохраняет связь вида набора ×16 со стоком и правила СТМ и форматов', async () => {
    await renamePurpose('x16', 'Коллекция')
    await renamePurpose('stm', 'Закрытая марка')
    await renamePurpose('smol30', 'Тридцать грамм')
    const settings = (await db.settings.get('settings'))!
    expect(purposesForFormat('smol30', settings.purposes)).toEqual(['smol30'])
    expect(purposesForFormat('drip', settings.purposes)).toContain('stm')
    expect(purposesForFormat('drip', settings.purposes)).not.toContain('smol30')
    expect(isPrivateLabel('stm')).toBe(true)
    const lot = await createLot({ ...base, weightKg: 0.242, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.242 }] })
    const employee = await addEmployee('Анна', 'Громова')
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 20, employee.id)
    const assemblyTask = {
      id: 'assembly', planId: 'plan', compositionId: 'composition', compositionKind: 'x16',
      compositionSnapshot: [{ id: 'item', country: lot.country, coffeeName: lot.name, moySkladProductId: lot.moySkladProductId, formatId: 'drip', quantityPerSet: 4 }],
      name: 'Коллекция ×16', plannedQuantity: 1, completedQuantity: 0, status: 'confirmed', productionDate: '2025-10-09',
      createdAt: new Date().toISOString(),
    } as AssemblyTask
    const demands = taskDemands([assemblyTask])
    expect(demands.map(({ purpose }) => purpose)).toEqual(['x16'])
    const { allocateStock } = await import('@/domain/calculations')
    const allocation = allocateStock(demands, await db.inventory.toArray())
    expect(allocation.shortages).toEqual([])
    expect(allocation.allocations.reduce((sum, row) => sum + row.quantity, 0)).toBe(4)
    const smol = await createLot({ ...base, name: 'Смол', allocations: [{ formatId: 'smol30', purpose: 'smol30', weightKg: 0.242 }] })
    expect((await db.productionTasks.where('lotId').equals(smol.id).first())?.purpose).toBe('smol30')
  })

  it('принимает старую резервную копию со строковыми назначениями и переводит её в ключи', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 4, employee.id)
    const exported = await exportBackup()
    const old = structuredClone(exported) as unknown as { schemaVersion: number; exportedAt: string; data: Record<string, Array<Record<string, unknown>>> }
    old.schemaVersion = 8
    old.data.settings[0] = { ...old.data.settings[0], purposes: DEFAULT_PURPOSES.map((item) => item.name) }
    for (const row of old.data.allocations) row.purpose = toLegacy(String(row.purpose))
    for (const row of old.data.productionTasks) if (row.purpose) row.purpose = toLegacy(String(row.purpose))
    for (const row of old.data.inventory) row.purpose = toLegacy(String(row.purpose))
    for (const row of old.data.expectedReservations) row.purpose = toLegacy(String(row.purpose))
    for (const row of old.data.productionEntries) {
      const quantities = row.purposeQuantities as Record<string, number> | undefined
      if (quantities) row.purposeQuantities = Object.fromEntries(Object.entries(quantities).map(([key, value]) => [toLegacy(key), value]))
    }
    for (const row of old.data.inventoryTransactions) {
      if (row.fromPurpose) row.fromPurpose = toLegacy(String(row.fromPurpose))
      if (row.toPurpose) row.toPurpose = toLegacy(String(row.toPurpose))
    }
    await importBackup(old)
    const settings = (await db.settings.get('settings'))!
    expect(settings.schemaVersion).toBe(SCHEMA_VERSION)
    expect(settings.purposes.find((item) => item.key === 'x16')?.name).toBe('×16')
    expect((await db.allocations.toArray())[0].purpose).toBe('x16')
    expect((await db.inventory.toArray())[0].purpose).toBe('x16')
    expect((await db.productionEntries.toArray())[0].purposeQuantities).toEqual({ x16: 4 })
  })

  it('серверная миграция переводит сохранённые старые назначения в ключи', async () => {
    const legacy = { ...DEFAULT_SETTINGS, schemaVersion: 8, purposes: DEFAULT_PURPOSES.map((item) => item.name) } as unknown as AppSettings
    await db.settings.put(legacy)
    await db.allocations.add({ id: 'allocation', lotId: 'lot', formatId: 'drip', purpose: '×16', weightKg: 1 })
    await db.productionTasks.add({
      id: 'task', lotId: 'lot', formatId: 'drip', purpose: '×16', sourceWeightKg: 1, plannedQuantity: 10,
      producedQuantity: 2, writtenOffKg: 0, readyDate: '2025-10-09', plannedDate: '2025-10-09',
      actualDegassingDays: 3, scheduleDecision: 'none', approved: true, inBU: false, status: 'open', createdAt: new Date().toISOString(),
    })
    await db.inventory.add({
      id: 'stock', sourceLotId: 'lot', productionTaskId: 'task', country: 'Колумбия', coffeeName: 'Эль Параисо',
      formatId: 'drip', purpose: '×16', quantity: 2, reserved: 0, manufacturedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(), inBU: false,
    })
    expect(await migrateStoredData()).toBe(true)
    expect(await migrateStoredData()).toBe(false)
    const settings = (await db.settings.get('settings'))!
    expect(settings.schemaVersion).toBe(SCHEMA_VERSION)
    expect(settings.purposes.find((item) => item.key === 'x16')?.name).toBe('×16')
    expect((await db.allocations.get('allocation'))?.purpose).toBe('x16')
    expect((await db.productionTasks.get('task'))?.purpose).toBe('x16')
    expect((await db.inventory.get('stock'))?.purpose).toBe('x16')
  })
})

it('связывает старое и новое название лимитки с одним ключом', () => {
  expect(resolvePurposeKey(DEFAULT_PURPOSES, 'Лимита')).toBe('limit')
  expect(resolvePurposeKey(DEFAULT_PURPOSES, 'Лимитка')).toBe('limit')
  expect(migrateLegacyPurposes({ settings: { purposes: ['Лимита'] } }).settings.purposes)
    .toContainEqual({ key: 'limit', name: 'Лимитка' })
})
