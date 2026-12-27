import { db } from './db'
import { settleExpectedReservations } from './stockReservations'
import { fitsExpectedReservations } from '@/domain/expectedOutput'
import { coffeeDiscrepancy, isPrivateLabel, matchesTaskAllocation, remainingCoffee, splitProductionReceipt, uid } from '@/domain/calculations'
import { type InventoryLot, type ProductionEntry, type ProductionTask } from '@/domain/types'
import { allTables, today, audit, warn, getSettings } from './repositoryShared'

export async function produce(taskId: string, quantity: number, responsibleId: string, comment = '', isDemo = false) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Количество должно быть целым положительным числом')
  return db.transaction('rw', allTables(), async () => {
    const task = await db.productionTasks.get(taskId)
    if (!task || task.status !== 'open') throw new Error('Задача недоступна')
    if (!task.approved) throw new Error('Сначала подтвердите производственную дату')
    if (task.scheduleDecision === 'bu' && !task.inBU) throw new Error('Сначала отметьте, что кофе запакован в Б/у')
    const currentDay = today()
    if (task.plannedDate > currentDay) throw new Error('Задача ещё не доступна для выпуска')
    const employee = await db.employees.get(responsibleId)
    if (!employee?.active) throw new Error('Выберите активного ответственного')
    const lot = await db.lots.get(task.lotId)
    const settings = await getSettings()
    const format = settings.formats.find((item) => item.id === task.formatId)
    if (!lot || !format) throw new Error('Данные лота или формата повреждены')

    const producedQuantity = task.producedQuantity + quantity
    if (!Number.isSafeInteger(producedQuantity)) throw new Error('Слишком большое количество продукции')
    const createdAt = new Date().toISOString()
    const demo = isDemo || task.isDemo
    const previousEntries = await db.productionEntries.where('taskId').equals(taskId).toArray()
    const relevant = await db.allocations.where('lotId').equals(lot.id).filter((item) => matchesTaskAllocation(task, item)).toArray()
    const coefficientSnapshot = task.coefficientSnapshot ?? previousEntries[0]?.coefficientSnapshot ?? format.coefficient
    const purposeQuantities = task.purpose === undefined
      ? splitProductionReceipt(quantity, relevant, coefficientSnapshot, task.producedQuantity, previousEntries)
      : { [task.purpose]: quantity }
    const entry: ProductionEntry = { id: uid(), taskId, lotId: lot.id, quantity, responsibleId, coefficientSnapshot: format.coefficient, purposeQuantities, productionDate: currentDay, createdAt, comment, isDemo: demo }
    await db.productionEntries.add(entry)
    for (const [purpose, part] of Object.entries(purposeQuantities)) {
      const inventoryLot: InventoryLot = { id: uid(), sourceLotId: lot.id, moySkladProductId: lot.moySkladProductId, productionTaskId: taskId, productionEntryId: entry.id, country: lot.country, coffeeName: lot.name, formatId: task.formatId, purpose, shared: !isPrivateLabel(purpose), quantity: part, reserved: 0, manufacturedAt: createdAt, createdAt, inBU: task.inBU, isDemo: demo }
      await db.inventory.add(inventoryLot)
      await db.inventoryTransactions.add({ id: uid(), inventoryLotId: inventoryLot.id, type: 'receipt', quantity: part, previousQuantity: 0, newQuantity: part, author: `${employee.lastName} ${employee.firstName}`, createdAt, isDemo: demo })
      await settleExpectedReservations(inventoryLot)
    }
    const entries = [...previousEntries, entry]
    const changed = { ...task, producedQuantity, coefficientSnapshot, responsibleId }
    const remainder = remainingCoffee(changed, format, entries)
    const status: ProductionTask['status'] = producedQuantity >= task.plannedQuantity || remainder <= 1e-9 ? 'completed' : 'open'
    await db.productionTasks.update(taskId, { producedQuantity, coefficientSnapshot, status, responsibleId })
    if (coffeeDiscrepancy(changed, format, entries)) await warn('discrepancy', `${lot.country} / ${lot.name}: фактический расход превысил расчётный остаток`, { lotId: lot.id, taskId }, demo)
    await audit('produce', 'production', taskId, `Изготовлено ${quantity} шт. (${format.name})`, demo)
    return { task: { ...changed, status }, remainder, received: quantity }
  })
}

export async function writeOffProduction(taskId: string, weightKg: number, reason: string) {
  if (!Number.isFinite(weightKg) || weightKg <= 0 || !reason.trim()) throw new Error('Укажите положительный вес и причину списания')
  await db.transaction('rw', allTables(), async () => {
    const task = await db.productionTasks.get(taskId)
    if (!task || task.status === 'cancelled') throw new Error('Задача не найдена или отменена')
    const settings = await getSettings()
    const format = settings.formats.find((item) => item.id === task.formatId)
    if (!format) throw new Error('Формат задачи не найден')
    const entries = await db.productionEntries.where('taskId').equals(taskId).toArray()
    const remaining = remainingCoffee(task, format, entries)
    if (weightKg > remaining + 1e-9) throw new Error('Нельзя списать больше расчётного остатка')
    const deduction = Math.min(weightKg, remaining)
    if (deduction <= 0) throw new Error('Остаток кофе уже исчерпан')
    const writtenOffKg = task.writtenOffKg + deduction
    const nextRemaining = remainingCoffee({ ...task, writtenOffKg }, format, entries)
    const claims = await db.expectedReservations.where('productionTaskId').equals(taskId).toArray()
    if (claims.length) {
      const allocations = await db.allocations.where('lotId').equals(task.lotId).toArray()
      if (!fitsExpectedReservations({ ...task, writtenOffKg }, settings, allocations, entries, claims)) {
        throw new Error('После списания выпуска не хватит на подтверждённый резерв сборки')
      }
    }
    const status = nextRemaining <= 1e-9 ? 'completed' : task.status
    await db.productionTasks.update(taskId, { writtenOffKg, status })
    await db.adjustments.add({ id: uid(), entityType: 'production', entityId: task.id, previousValue: remaining, newValue: nextRemaining, reason: reason.trim(), createdAt: new Date().toISOString(), isDemo: task.isDemo })
    await audit('writeoff', 'production', taskId, `Списано ${deduction} кг: ${reason.trim()}`, task.isDemo)
  })
}
