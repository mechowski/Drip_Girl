import { createTestLot as createLot } from './catalogFixture'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AssemblyTask, type ExpectedReservation, type FormatId } from '@/domain/types'
import { db } from '@/persistence/db'
import { setProductionPriority, addEmployee, produce, updateLot, updateSettings, writeOffProduction } from '@/persistence/repository'

const base: { country: string; name: string; roastDate: string; weightKg: number; degassingDays: number; allocations: Array<{ formatId: FormatId; purpose: string; weightKg: number }> } = {
  country: 'Колумбия',
  name: 'Эль Параисо',
  roastDate: '2025-10-06',
  weightKg: 0.242,
  degassingDays: 3,
  allocations: [{ formatId: 'drip' as const, purpose: 'x16', weightKg: 0.242 }],
}

const edit = (overrides: Partial<typeof base> = {}) => ({ ...base, ...overrides })

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) await table.clear()
    await db.settings.put(DEFAULT_SETTINGS)
  })
})

describe('редактирование созданного лота', () => {
  it('после частичного выпуска пересчитывает будущий план, сохраняя факты', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 4, employee.id)
    const before = {
      entries: await db.productionEntries.toArray(),
      inventory: await db.inventory.toArray(),
      transactions: await db.inventoryTransactions.toArray(),
    }
    await updateLot(lot.id, {
      ...base, weightKg: 0.484, degassingDays: 5, responsibleId: employee.id, comment: 'Уточнено',
      allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.484 }],
    })
    expect(await db.lots.get(lot.id)).toMatchObject({
      weightKg: 0.484, degassingDays: 5, responsibleId: employee.id, comment: 'Уточнено',
    })
    const nextTask = (await db.productionTasks.get(task.id))!
    expect(nextTask).toMatchObject({
      id: task.id, plannedQuantity: 40, producedQuantity: 4, sourceWeightKg: 0.484,
      responsibleId: employee.id, status: 'open',
    })
    expect(nextTask.plannedDate).not.toBe(task.plannedDate)
    expect(nextTask.approved).toBe(nextTask.scheduleDecision === 'none')
    expect(await db.productionEntries.toArray()).toEqual(before.entries)
    expect(await db.inventory.toArray()).toEqual(before.inventory)
    expect(await db.inventoryTransactions.toArray()).toEqual(before.transactions)
  })

  it('не даёт уменьшить план ниже изготовленного и показывает, сколько уже выпущено', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 10, employee.id)
    await expect(updateLot(lot.id, edit({ weightKg: 0.0121, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.0121 }] })))
      .rejects.toThrow(/Нельзя уменьшить план ниже уже изготовленного.*изготовлено 10 шт\., новый план — 1 шт/)
    expect(await db.lots.get(lot.id)).toMatchObject({ weightKg: 0.242 })
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 20, producedQuantity: 10, status: 'open' })
    await updateLot(lot.id, edit({ weightKg: 0.121, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.121 }] }))
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 10, producedQuantity: 10, status: 'completed' })
  })

  it('не удаляет задачу с фактами при смене назначения или формата', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 4, employee.id)
    await expect(updateLot(lot.id, edit({ allocations: [{ formatId: 'mega', purpose: 'mega', weightKg: 0.242 }] })))
      .rejects.toThrow(/Нельзя убрать назначение с фактическими операциями.*выпущено 4 шт/)
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 20, producedQuantity: 4 })
    expect(await db.allocations.where('lotId').equals(lot.id).first()).toMatchObject({ purpose: 'x16' })
    expect(await db.productionEntries.count()).toBe(1)
    expect(await db.inventory.count()).toBe(1)
  })

  it('не даёт уменьшить вес ниже израсходованного кофе при исторических коэффициентах', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 4, employee.id)
    await updateSettings({ formats: DEFAULT_SETTINGS.formats.map((item) => item.id === 'drip' ? { ...item, coefficient: 0.02 } : item) })
    await produce(task.id, 2, employee.id)
    await expect(updateLot(lot.id, edit({ weightKg: 0.085, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.085 }] })))
      .rejects.toThrow(/ниже уже израсходованного кофе.*выпущено 6 шт/)
    expect(await db.lots.get(lot.id)).toMatchObject({ weightKg: 0.242 })
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 20, producedQuantity: 6 })
    await updateLot(lot.id, edit({ weightKg: 0.09, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.09 }] }))
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 7, producedQuantity: 6, status: 'open' })
  })

  it('учитывает списанный остаток при уменьшении веса', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 4, employee.id)
    await writeOffProduction(task.id, 0.1, 'Угар')
    await expect(updateLot(lot.id, edit({ weightKg: 0.121, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.121 }] })))
      .rejects.toThrow(/ниже уже израсходованного кофе.*выпущено 4 шт\. и списано 0,1 кг/)
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 20, producedQuantity: 4, writtenOffKg: 0.1 })
  })

  it('не ломает подтверждённый ожидаемый резерв сборки', async () => {
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    const assemblyTask = {
      id: 'assembly-expected', planId: 'plan', compositionId: 'composition', compositionKind: 'x6',
      compositionSnapshot: [], name: 'Ожидаемый набор', plannedQuantity: 2, completedQuantity: 0,
      status: 'confirmed', productionDate: '2025-10-09', createdAt: new Date().toISOString(),
    } as unknown as AssemblyTask
    await db.assemblyTasks.add(assemblyTask)
    const claim: ExpectedReservation = {
      id: 'claim', assemblyTaskId: assemblyTask.id, compositionItemId: 'item', productionTaskId: task.id,
      purpose: 'x16', quantity: 15, reported: [], createdAt: new Date().toISOString(),
    }
    await db.expectedReservations.add(claim)
    await expect(updateLot(lot.id, edit({ roastDate: '2025-10-07' }))).rejects.toThrow('резерв')
    expect((await db.productionTasks.get(task.id))?.plannedDate).toBe('2025-10-09')
    await expect(updateLot(lot.id, edit({ weightKg: 0.121, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.121 }] })))
      .rejects.toThrow(/Подтверждённые ожидаемые резервы сборки не выполняются.*Ожидаемый набор/)
    expect(await db.lots.get(lot.id)).toMatchObject({ weightKg: 0.242 })
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 20 })
    expect(await db.expectedReservations.count()).toBe(1)
  })

  it('переоткрывает полностью изготовленную задачу при увеличении веса и сохраняет историю', async () => {
    const employee = await addEmployee('Анна', 'Громова')
    const lot = await createLot(base)
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await produce(task.id, 20, employee.id)
    expect((await db.productionTasks.get(task.id))?.status).toBe('completed')
    const entries = await db.productionEntries.toArray()
    await updateLot(lot.id, edit({ weightKg: 0.363, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 0.363 }] }))
    expect(await db.productionTasks.get(task.id)).toMatchObject({
      id: task.id, plannedQuantity: 30, producedQuantity: 20, status: 'open',
    })
    expect(await db.productionEntries.toArray()).toEqual(entries)
    expect(await db.inventory.toArray()).toMatchObject([{ quantity: 20 }])
    await updateLot(lot.id, base)
    expect(await db.productionTasks.get(task.id)).toMatchObject({ plannedQuantity: 20, producedQuantity: 20, status: 'completed' })
  })
})

it('задача сохраняет свой приоритет после правки лота', async () => {
  const lot = await createLot({ ...base, priority: 10 })
  const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
  expect(task.priority).toBe(10)
  await expect(setProductionPriority(task.id, 1)).rejects.toThrow('администратор')
  vi.stubGlobal('sessionStorage', { getItem: () => 'yes' })
  try {
    await setProductionPriority(task.id, 1)
    await updateLot(lot.id, edit())
    expect((await db.productionTasks.get(task.id))?.priority).toBe(1)
    for (const value of [0, 11, 2.5]) await expect(setProductionPriority(task.id, value)).rejects.toThrow('Приоритет')
  } finally { vi.unstubAllGlobals() }
})
