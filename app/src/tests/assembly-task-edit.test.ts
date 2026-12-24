import { createTestLot as createLot, fixtureProductId, testCatalogProduct } from './catalogFixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSessionKey } from '@/domain/adminSession'
import { allocateStock, taskDemands } from '@/domain/calculations'
import { assemblyStock } from '@/domain/moySkladAssemblyStock'
import { previewAssemblyReservation } from '@/domain/expectedOutput'
import { DEFAULT_SETTINGS, type InventoryLot } from '@/domain/types'
import { db } from '@/persistence/db'
import { addEmployee, addManualComposition, cancelAssemblyTask, confirmAssemblyPlan, createAssemblyPlan, produce, reportAssembly, updateAssemblyTask } from '@/persistence/repository'
import { readAppSnapshot } from '@/persistence/snapshot'

const planDate = '2025-10-09'

async function prepare() {
  const employee = (await db.employees.toArray())[0] ?? await addEmployee('Анна', 'Лотова')
  const lot = await createLot({
    country: 'Эфиопия', name: 'Гуджи', roastDate: '2025-10-06', degassingDays: 3,
    weightKg: 0.242, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.242 }],
  })
  const productionTask = (await db.productionTasks.where('lotId').equals(lot.id).first())!
  await produce(productionTask.id, 20, employee.id)
  const set = await testCatalogProduct('Гуджи ×6', 'sets')
  await addManualComposition('x6', [{ id: 'guji', country: lot.country, coffeeName: lot.name, moySkladProductId: lot.moySkladProductId, formatId: 'drip', quantityPerSet: 6 }], set)
  const composition = (await db.manualCompositions.toArray()).find((row) => row.items.some((item) => item.moySkladProductId === lot.moySkladProductId))!
  return { employee, lot, productionTask, composition }
}

async function confirmedPlan(quantity = 2) {
  const prepared = await prepare()
  const planId = await createAssemblyPlan([{ composition: prepared.composition, quantity }], planDate)
  const task = (await db.assemblyTasks.where('planId').equals(planId).first())!
  await confirmAssemblyPlan(planId)
  return { ...prepared, planId, task }
}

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

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('редактирование задания сборки', () => {
  it('меняет состав, количество, совместную сборку, комментарий и дату в черновике плана', async () => {
    const { composition } = await prepare()
    const planId = await createAssemblyPlan([{ composition, quantity: 1 }], planDate)
    const task = (await db.assemblyTasks.where('planId').equals(planId).first())!
    await db.productionDays.put({ id: 'closed-day', date: '2025-10-10', status: 'closed', nextWorkingDate: '2025-10-13' })
    await updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 3, jointAssembly: true, comment: 'Исправлено', date: '2025-10-10' })
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({
      plannedQuantity: 3, jointAssembly: true, comment: 'Исправлено', productionDate: '2025-10-13', status: 'pending',
    })
    expect(await db.assemblyPlans.get(planId)).toMatchObject({ date: '2025-10-13', status: 'draft' })
    expect(await db.reservations.count()).toBe(0)
    await confirmAssemblyPlan(planId)
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ status: 'confirmed', plannedQuantity: 3, productionDate: '2025-10-13' })
    expect((await db.inventory.toArray()).reduce((sum, row) => sum + row.reserved, 0)).toBe(18)
  })

  it('пересоздаёт резерв подтверждённого задания без отчётов и откатывает нехватку стока', async () => {
    const { composition, task } = await confirmedPlan(2)
    expect((await db.inventory.toArray())[0]).toMatchObject({ reserved: 12 })
    await updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 3, jointAssembly: false, comment: 'Больше наборов', date: planDate })
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ plannedQuantity: 3, status: 'confirmed', comment: 'Больше наборов' })
    const reservations = await db.reservations.where('assemblyTaskId').equals(task.id).toArray()
    expect(reservations.filter(({ status }) => status === 'active').map(({ quantity }) => quantity)).toEqual([18])
    expect(reservations.filter(({ status }) => status === 'released')).toHaveLength(1)
    expect((await db.inventory.toArray())[0]).toMatchObject({ reserved: 18 })
    await expect(updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 4, jointAssembly: false, comment: '', date: planDate }))
      .rejects.toThrow('Недостаточно стока')
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ plannedQuantity: 3, comment: 'Больше наборов' })
    expect((await db.inventory.toArray())[0]).toMatchObject({ reserved: 18 })
    expect((await db.reservations.where('assemblyTaskId').equals(task.id).toArray()).filter(({ status }) => status === 'active')).toHaveLength(1)
    const events = await db.auditEvents.toArray()
    expect(events.some(({ description }) => description.includes('количество: 2 → 3'))).toBe(true)
  })

  it('требует подтверждения переназначения при изменении подтверждённого задания', async () => {
    const set = await testCatalogProduct('Гуджи ×6', 'sets')
    await addManualComposition('x6', [{ id: 'guji', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip', quantityPerSet: 6, moySkladProductId: fixtureProductId('Гуджи') }], set)
    const composition = (await db.manualCompositions.toArray())[0]
    const stock: InventoryLot = {
      id: 'legacy-stock', sourceLotId: 'legacy-stock', productionTaskId: 'manufacture', country: 'Эфиопия', coffeeName: 'Гуджи',
      formatId: 'drip', purpose: 'x16', quantity: 20, reserved: 0, manufacturedAt: new Date().toISOString(), createdAt: new Date().toISOString(), inBU: false,
      moySkladProductId: fixtureProductId('Гуджи'),
    }
    await db.inventory.add(stock)
    const planId = await createAssemblyPlan([{ composition, quantity: 1 }], planDate)
    const task = (await db.assemblyTasks.where('planId').equals(planId).first())!
    const first = allocateStock(taskDemands([task]), await db.inventory.toArray())
    await confirmAssemblyPlan(planId, first.approvalKey)
    const input = { compositionId: composition.id, quantity: 2, jointAssembly: false, comment: '', date: planDate }
    await expect(updateAssemblyTask(task.id, input)).rejects.toThrow('подтвердите использование')
    const data = await readAppSnapshot()
    const updatedTask = { ...task, plannedQuantity: 2, status: 'confirmed' as const }
    const freed = new Map<string, number>()
    for (const row of data.reservations.filter((item) => item.assemblyTaskId === task.id && item.status === 'active')) {
      freed.set(row.inventoryLotId, (freed.get(row.inventoryLotId) ?? 0) + (row.quantity - row.consumedQuantity))
    }
    const inventory = assemblyStock(data).map((lot) => freed.has(lot.id) ? { ...lot, reserved: Math.max(0, lot.reserved - (freed.get(lot.id) ?? 0)) } : lot)
    const preview = previewAssemblyReservation([updatedTask], { ...data, inventory, expectedReservations: data.expectedReservations.filter((row) => row.assemblyTaskId !== task.id) }, planDate, planDate)
    expect(preview.physical.moves.length).toBeGreaterThan(0)
    await updateAssemblyTask(task.id, input, { moves: preview.physical.approvalKey })
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ plannedQuantity: 2, status: 'confirmed' })
    expect((await db.inventory.toArray()).reduce((sum, row) => sum + row.reserved, 0)).toBe(12)
  })

  it('закрывает остаток задания с отчётами и создаёт новое задание на несобранное количество', async () => {
    const { composition, employee, task, planId } = await confirmedPlan(3)
    await reportAssembly(task.id, employee.id, 1)
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ status: 'partial', completedQuantity: 1 })
    expect((await db.inventory.toArray())[0]).toMatchObject({ quantity: 14, reserved: 12 })
    await updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 2, jointAssembly: false, comment: 'Остаток одним заданием', date: '2025-10-10' })
    const tasks = await db.assemblyTasks.where('planId').equals(planId).toArray()
    const old = tasks.find(({ id }) => id === task.id)!
    expect(old).toMatchObject({ status: 'completed', plannedQuantity: 1, completedQuantity: 1 })
    expect(old.compositionSnapshot).toEqual(composition.items)
    const fresh = tasks.find(({ id }) => id !== task.id)!
    expect(fresh).toMatchObject({
      status: 'confirmed', plannedQuantity: 1, completedQuantity: 0, comment: 'Остаток одним заданием', productionDate: '2025-10-10', jointAssembly: false,
    })
    expect(await db.assemblyReports.where('taskId').equals(task.id).count()).toBe(1)
    expect((await db.inventory.toArray())[0]).toMatchObject({ quantity: 14, reserved: 6 })
    expect((await db.reservations.where('assemblyTaskId').equals(fresh.id).toArray()).filter(({ status }) => status === 'active').map(({ quantity }) => quantity)).toEqual([6])
    expect((await db.auditEvents.toArray()).some(({ description }) => description.includes('Создано задание'))).toBe(true)
  })

  it('не даёт уменьшить количество ниже уже собранного и не меняет завершённое задание', async () => {
    const { composition, employee, task } = await confirmedPlan(2)
    await reportAssembly(task.id, employee.id, 2)
    expect((await db.assemblyTasks.get(task.id))?.status).toBe('completed')
    await expect(updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 3, jointAssembly: false, comment: '', date: planDate }))
      .rejects.toThrow('Завершённое или отменённое задание нельзя изменить')
    const second = await confirmedPlan(2)
    await reportAssembly(second.task.id, second.employee.id, 1)
    await expect(updateAssemblyTask(second.task.id, { compositionId: second.composition.id, quantity: 0, jointAssembly: false, comment: '', date: planDate }))
      .rejects.toThrow('целым положительным')
    await expect(updateAssemblyTask(second.task.id, { compositionId: second.composition.id, quantity: 1, jointAssembly: false, comment: 'Только факт', date: planDate }))
      .resolves.toBeUndefined()
    expect(await db.assemblyTasks.get(second.task.id)).toMatchObject({ status: 'completed', plannedQuantity: 1, completedQuantity: 1 })
    const cancelled = await confirmedPlan(1)
    await cancelAssemblyTask(cancelled.task.id, 'Проверка')
    await expect(updateAssemblyTask(cancelled.task.id, { compositionId: cancelled.composition.id, quantity: 2, jointAssembly: false, comment: '', date: planDate }))
      .rejects.toThrow('Завершённое или отменённое задание нельзя изменить')
  })

  it('запрещает редактирование оператору и пишет изменение в журнал', async () => {
    const { composition, task } = await confirmedPlan(2)
    admin(false)
    await expect(updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 3, jointAssembly: false, comment: '', date: planDate }))
      .rejects.toThrow('только администратор')
    admin()
    await updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 3, jointAssembly: true, comment: 'Админ', date: planDate })
    const events = await db.auditEvents.toArray()
    const event = events.find(({ description }) => description.includes('количество: 2 → 3'))!
    expect(event.description).toContain('совместная сборка')
    expect(event.description).toContain('комментарий')
  })

  it('требует подтвердить ожидаемый выпуск при изменении задания', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${planDate}T12:00:00`))
    const employee = await addEmployee('Анна', 'Лотова')
    const lot = await createLot({
      country: 'Эфиопия', name: 'Гуджи', roastDate: '2025-10-06', degassingDays: 3,
      weightKg: 0.0121 * 24, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.0121 * 24 }],
    })
    const productionTask = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(productionTask.id, 4, employee.id)
    const set = await testCatalogProduct('Гуджи ×6', 'sets')
    await addManualComposition('x6', [{ id: 'guji', country: lot.country, coffeeName: lot.name, moySkladProductId: lot.moySkladProductId, formatId: 'drip', quantityPerSet: 6 }], set)
    const composition = (await db.manualCompositions.toArray())[0]
    const planId = await createAssemblyPlan([{ composition, quantity: 2 }], planDate)
    const task = (await db.assemblyTasks.where('planId').equals(planId).first())!
    const data = await readAppSnapshot()
    const first = previewAssemblyReservation([task], { ...data, inventory: assemblyStock(data) }, planDate, planDate)
    expect(first.expected.map(({ quantity }) => quantity)).toEqual([8])
    await confirmAssemblyPlan(planId, undefined, first.approvalKey)
    const input = { compositionId: composition.id, quantity: 3, jointAssembly: false, comment: '', date: planDate }
    await expect(updateAssemblyTask(task.id, input)).rejects.toThrow('подтвердите актуальное покрытие')
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ plannedQuantity: 2 })
    const current = await readAppSnapshot()
    const updatedTask = { ...task, plannedQuantity: 3, status: 'confirmed' as const }
    const freed = new Map<string, number>()
    for (const row of current.reservations.filter((item) => item.assemblyTaskId === task.id && item.status === 'active')) {
      freed.set(row.inventoryLotId, (freed.get(row.inventoryLotId) ?? 0) + (row.quantity - row.consumedQuantity))
    }
    const inventory = assemblyStock(current).map((row) => freed.has(row.id) ? { ...row, reserved: Math.max(0, row.reserved - (freed.get(row.id) ?? 0)) } : row)
    const preview = previewAssemblyReservation([updatedTask], { ...current, inventory, expectedReservations: current.expectedReservations.filter((row) => row.assemblyTaskId !== task.id) }, planDate, planDate)
    expect(preview.expected.map(({ quantity }) => quantity)).toEqual([14])
    await updateAssemblyTask(task.id, input, { expected: preview.approvalKey })
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ plannedQuantity: 3, status: 'confirmed' })
    expect(await db.expectedReservations.toArray()).toMatchObject([{ assemblyTaskId: task.id, quantity: 14, purpose: 'x16' }])
    expect((await db.reservations.where('assemblyTaskId').equals(task.id).toArray()).filter(({ status }) => status === 'active').map(({ quantity }) => quantity)).toEqual([4])
  })
})
