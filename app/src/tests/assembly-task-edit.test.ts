import { createTestLot as createLot, fixtureProductId, testCatalogProduct } from './catalogFixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSessionKey } from '@/domain/adminSession'
import { allocateStock, taskDemands } from '@/domain/calculations'
import { assemblyStock } from '@/domain/moySkladAssemblyStock'
import { previewAssemblyReservation } from '@/domain/expectedOutput'
import { DEFAULT_SETTINGS, type InventoryLot } from '@/domain/types'
import { linkMoySkladComposition } from '@/persistence/compositions'
import { db, exportBackup, importBackup } from '@/persistence/db'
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
  it('сохраняет товар и название уже собранного набора при смене привязки', async () => {
    const { task, composition, employee } = await confirmedPlan(1)
    await reportAssembly(task.id, employee.id, 1)
    await linkMoySkladComposition(composition.id, await testCatalogProduct('Другой', 'sets'))
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({
      status: 'completed', name: task.name, moySkladProductId: task.moySkladProductId,
    })
  })

  it('не заменяет данные копией с резервом без задания', async () => {
    const { task } = await confirmedPlan()
    const backup = await exportBackup()
    backup.data.assemblyTasks = []
    await expect(importBackup(backup)).rejects.toThrow('активного резерва')
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ status: 'confirmed' })
  })

  it('принимает null из JSON без дополнительного подтверждения', async () => {
    const { task, composition } = await confirmedPlan()
    await updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 3, jointAssembly: false, date: planDate, comment: '' }, null)
    expect((await db.inventory.toArray())[0].reserved).toBe(18)
  })

  it('отклоняет одинаковые товары в подписке при перепривязке и планировании', async () => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      id: String(index), country: 'МС', coffeeName: String(index), quantityPerSet: 5,
      formatId: 'drip' as const, moySkladProductId: fixtureProductId(String(index)),
    }))
    items[0].moySkladProductId = await testCatalogProduct('Первый', 'drips')
    await addManualComposition('subscription', items, await testCatalogProduct('Подписка', 'sets'))
    const [composition] = await db.manualCompositions.toArray()
    await expect(linkMoySkladComposition(composition.id, items[0].moySkladProductId, '1')).rejects.toThrow('разные товары')
    items[1].moySkladProductId = items[0].moySkladProductId
    await db.manualCompositions.update(composition.id, { items })
    await expect(createAssemblyPlan([{ composition, quantity: 1 }])).rejects.toThrow('разные товары')
  })

  it('меняет состав, количество, совместную сборку, комментарий и дату в черновике плана', async () => {
    const { composition } = await prepare()
    const planId = await createAssemblyPlan([{ composition, quantity: 1 }], planDate)
    const task = (await db.assemblyTasks.where('planId').equals(planId).first())!
    await updateAssemblyTask(task.id, { compositionId: composition.id, quantity: 3, jointAssembly: true, comment: 'Исправлено', date: '2025-10-10' })
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({
      plannedQuantity: 3, jointAssembly: true, comment: 'Исправлено', productionDate: '2025-10-10', status: 'pending',
    })
    expect(await db.assemblyPlans.get(planId)).toMatchObject({ date: '2025-10-10', status: 'draft' })
    expect(await db.reservations.count()).toBe(0)
    await confirmAssemblyPlan(planId)
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ status: 'confirmed', plannedQuantity: 3, productionDate: '2025-10-10' })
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

  it('принимает согласование переназначения по исходному заданию и резервирует остаток на новом', async () => {
    const { composition, employee, task, planId } = await confirmedPlan(2)
    await reportAssembly(task.id, employee.id, 1)
    const [existing] = await db.inventory.toArray()
    await db.inventory.add({ ...existing, id: 'legacy-stock', purpose: 'x16', quantity: 6, reserved: 0, shared: false })
    const data = await readAppSnapshot()
    const preview = previewAssemblyReservation([{ ...task, plannedQuantity: 3 }], {
      ...data,
      inventory: data.inventory.map(lot => lot.id === existing.id ? { ...lot, reserved: 0 } : lot),
    }, planDate, planDate)
    expect(preview.physical.moves.map(({ quantity }) => quantity)).toEqual([4])
    const input = { compositionId: composition.id, quantity: 4, date: planDate }
    await expect(updateAssemblyTask(task.id, input)).rejects.toThrow('подтвердите использование')
    expect(await db.warnings.filter(row => row.type === 'reassign' && row.taskId === task.id).count()).toBe(1)
    expect(await db.assemblyTasks.where('planId').equals(planId).count()).toBe(1)
    await updateAssemblyTask(task.id, input, { moves: preview.physical.approvalKey })
    const tasks = await db.assemblyTasks.where('planId').equals(planId).toArray()
    expect(tasks.find(row => row.id === task.id)).toMatchObject({ status: 'completed', plannedQuantity: 1 })
    const replacement = tasks.find(row => row.id !== task.id)!
    expect(replacement).toMatchObject({ status: 'confirmed', plannedQuantity: 3 })
    const active = await db.reservations.where('assemblyTaskId').equals(replacement.id).filter(row => row.status === 'active').toArray()
    expect(active.reduce((sum, row) => sum + row.quantity, 0)).toBe(18)
    expect(await db.assemblyReports.where('taskId').equals(task.id).count()).toBe(1)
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

    await produce(productionTask.id, 12, employee.id)
    await reportAssembly(task.id, employee.id, 1)
    const partial = await readAppSnapshot()
    const released = assemblyStock(partial).map(row => {
      const reserved = partial.reservations.filter(item => item.assemblyTaskId === task.id && item.inventoryLotId === row.id && item.status === 'active')
      return { ...row, reserved: row.reserved - reserved.reduce((sum, item) => sum + item.quantity - item.consumedQuantity, 0) }
    })
    const replacement = previewAssemblyReservation([updatedTask], {
      ...partial, inventory: released, expectedReservations: partial.expectedReservations.filter(row => row.assemblyTaskId !== task.id),
    }, planDate, planDate)
    expect(replacement.expected.map(({ quantity }) => quantity)).toEqual([8])
    await updateAssemblyTask(task.id, { ...input, quantity: 4 }, { expected: replacement.approvalKey })
    const nextTask = (await db.assemblyTasks.where('planId').equals(planId).toArray()).find(row => row.id !== task.id)!
    expect(nextTask).toMatchObject({ plannedQuantity: 3, completedQuantity: 0 })
    expect(await db.expectedReservations.toArray()).toMatchObject([{ assemblyTaskId: nextTask.id, quantity: 8 }])
    expect(await db.assemblyReports.where('taskId').equals(task.id).count()).toBe(1)
  })
})

it('смена приоритета не меняет резерв подтверждённого задания', async () => {
  const { task } = await confirmedPlan()
  expect(task.priority).toBe(5)
  const before = await db.reservations.toArray()
  expect(before.length).toBeGreaterThan(0)
  const input = { compositionId: task.compositionId, quantity: task.plannedQuantity, date: task.productionDate, priority: 10 }
  await updateAssemblyTask(task.id, input)
  expect((await db.assemblyTasks.get(task.id))?.priority).toBe(10)
  expect(await db.reservations.toArray()).toEqual(before)
  await expect(updateAssemblyTask(task.id, { ...input, priority: 0 })).rejects.toThrow('Приоритет')
})
