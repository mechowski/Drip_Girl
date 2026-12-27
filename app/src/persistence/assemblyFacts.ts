import { formatDateRu } from '@/domain/dateFormat'
import { db } from './db'
import { consumeReservedInventory, reportAgainstExpected, reserveInventory, restoreExpectedDeduction } from './stockReservations'
import { hasAdminSession } from '@/domain/adminSession'
import { assemblyParticipantIds, assemblyParticipantNames } from '@/domain/assemblyReports'
import { available, coffeeKey, compareStockFifo, uid } from '@/domain/calculations'
import { assertAllowedAssemblyReportDate, workshopToday } from '@/domain/workshopDay'
import { type AssemblyTask, type AssemblyReport, type CompositionItem, type InventoryLot } from '@/domain/types'
import { allTables, today, audit, warn } from './repositoryShared'

function itemMatchesLot(item: CompositionItem, lot: InventoryLot): boolean {
  if (item.formatId !== lot.formatId) return false
  if (item.moySkladProductId) return item.moySkladProductId === lot.moySkladProductId
  return coffeeKey(item.country, item.coffeeName) === coffeeKey(lot.country, lot.coffeeName)
}

async function consumeReport(task: AssemblyTask, quantity: number, report: Parameters<typeof consumeReservedInventory>[2]) {
  const deductions: import('@/domain/types').DeductionDetail[] = []
  const items = [...task.compositionSnapshot]
  for (const item of items) {
    let needed = item.quantityPerSet * quantity
    const reservations = (await db.reservations.where('assemblyTaskId').equals(task.id).toArray()).filter((reservation) => reservation.status === 'active')
    const pairs = []
    for (const reservation of reservations) {
      const lot = await db.inventory.get(reservation.inventoryLotId)
      if (lot && (reservation.compositionItemId ? reservation.compositionItemId === item.id : itemMatchesLot(item, lot))) pairs.push({ reservation, lot })
    }
    pairs.sort((a, b) => compareStockFifo(a.lot, b.lot) || a.reservation.id.localeCompare(b.reservation.id))
    for (const { reservation } of pairs) {
      const left = reservation.quantity - reservation.consumedQuantity
      const amount = Math.min(needed, left)
      if (amount <= 0) continue
      deductions.push(await consumeReservedInventory(reservation, amount, report))
      needed -= amount
      if (needed === 0) break
    }
    if (needed > 0) needed = await reportAgainstExpected(task.id, item.id, report.id, needed)
    if (needed > 0) throw new Error(`Не хватает резерва для списания ${needed} шт.`)
  }
  return deductions
}

export async function correctAssemblyReport(reportId: string, newQuantity: number, correctionComment: string, options?: { expectedQuantity: number; participantIds?: string[] }) {
  if (!Number.isSafeInteger(newQuantity) || newQuantity < 0 || !correctionComment.trim()) throw new Error('Укажите неотрицательное целое количество и комментарий исправления')
  await db.transaction('rw', allTables(), async () => {
    if (!hasAdminSession()) throw new Error('Исправить отчёт может только администратор')
    const report = await db.assemblyReports.get(reportId)
    if (!report) throw new Error('Отчёт не найден')
    if (report.moySkladPostedQuantity || report.moySkladAppliedQuantity) throw new Error('Сначала сверьте техоперацию в МоемСкладе и снимите проведение отчёта')
    const task = await db.assemblyTasks.get(report.taskId)
    if (!task) throw new Error('Задание не найдено')
    if (options && report.quantity !== options.expectedQuantity) throw new Error('Отчёт уже изменился. Откройте его заново')
    const delta = newQuantity - report.quantity
    if (delta === 0) throw new Error('Количество не изменилось')
    let participantIds = assemblyParticipantIds(report)
    if (newQuantity > 0 && !participantIds.length) {
      participantIds = options?.participantIds ?? []
      await validateReportParticipants(task, participantIds)
    }
    if (delta > 0 && delta > task.plannedQuantity - task.completedQuantity) throw new Error('Исправление превышает остаток задания')
    const cancelled = task.status === 'cancelled'
    if (delta > 0 && cancelled) {
      const released = await db.reservations.where('assemblyTaskId').equals(task.id).filter(({ status }) => status === 'released').toArray()
      for (const item of task.compositionSnapshot) {
        let needed = item.quantityPerSet * delta
        const candidates = []
        for (const reservation of released) {
          const batch = await db.inventory.get(reservation.inventoryLotId)
          if (batch && (reservation.compositionItemId ? reservation.compositionItemId === item.id : itemMatchesLot(item, batch))) candidates.push(batch)
        }
        for (const batch of [...new Map(candidates.map((row) => [row.id, row])).values()].sort(compareStockFifo)) {
          const amount = Math.min(needed, available(batch))
          if (amount) await reserveInventory(batch, task, item.id, amount, new Date().toISOString())
          needed -= amount
          if (!needed) break
        }
        if (needed) throw new Error('Для увеличения факта не хватает остатка исходных партий. Сверьте последующие операции')
      }
    }
    let deductions = [...report.deductions]
    if (delta > 0) {
      deductions = [...deductions, ...await consumeReport(task, delta, { id: report.id, author: 'Администратор', reason: correctionComment, isDemo: report.isDemo })]
    } else {
      const deductionsToRestore = report.deductions.map((item) => ({ ...item }))
      const items = [...task.compositionSnapshot]
      for (const item of items) {
        let needed = await restoreExpectedDeduction(task, item.id, report.id, item.quantityPerSet * -delta)
        if (!needed) continue
        for (const deduction of [...deductionsToRestore].reverse()) {
          const lot = await db.inventory.get(deduction.inventoryLotId)
          const reservation = await db.reservations.get(deduction.reservationId)
          if (!lot || !reservation) continue
          if (reservation.compositionItemId ? reservation.compositionItemId !== item.id : !itemMatchesLot(item, lot)) continue
          const amount = Math.min(needed, deduction.quantity)
          if (amount <= 0) continue
          if (amount > reservation.consumedQuantity) throw new Error('История резерва повреждена')
          const reserved = lot.reserved + (cancelled ? 0 : amount)
          await db.inventory.update(lot.id, { quantity: lot.quantity + amount, reserved })
          await db.reservations.update(reservation.id, { consumedQuantity: reservation.consumedQuantity - amount, status: cancelled ? 'released' : 'active' })
          await db.inventoryTransactions.add({ id: uid(), inventoryLotId: lot.id, type: 'adjust', quantity: amount, previousQuantity: lot.quantity, newQuantity: lot.quantity + amount, previousReserved: lot.reserved, newReserved: reserved, assemblyTaskId: task.id, reportId, reason: correctionComment, author: 'Администратор', createdAt: new Date().toISOString(), isDemo: report.isDemo })
          deduction.quantity -= amount
          needed -= amount
          if (needed === 0) break
        }
        if (needed > 0) throw new Error('Не удалось восстановить резерв по детализации отчёта')
      }
      deductions = deductionsToRestore.filter((item) => item.quantity > 0)
    }
    const correctedAt = new Date().toISOString()
    await db.assemblyReports.update(reportId, { quantity: newQuantity, employeeId: participantIds[0], participantIds, originalQuantity: report.originalQuantity ?? report.previousQuantity ?? report.quantity, previousQuantity: report.quantity, correctionComment, correctedAt, deductions })
    const completedQuantity = task.completedQuantity + delta
    const productionDate = task.productionDate
    const status = cancelled ? 'cancelled' : completedQuantity === task.plannedQuantity ? 'completed' : completedQuantity === 0 ? 'confirmed' : 'partial'
    await db.assemblyTasks.update(task.id, { completedQuantity, status, ...(!cancelled && status !== 'completed' ? { productionDate } : {}) })
    await db.adjustments.add({ id: uid(), entityType: 'report', entityId: reportId, previousValue: report.quantity, newValue: newQuantity, reason: correctionComment.trim(), author: 'Администратор', createdAt: correctedAt, isDemo: report.isDemo })
    const reason = `Отчёт «${task.name}» исправлен: ${report.quantity} → ${newQuantity}. ${correctionComment}`
    await warn('adjustment', reason, { taskId: task.id, reportId }, report.isDemo)
    await audit('correct', 'report', reportId, reason, report.isDemo)
    await db.dailyReports.where('date').aboveOrEqual(report.productionDate).modify((daily) => {
      const snapshot = daily.assembled.find(({ taskId }) => taskId === task.id)
      if (!snapshot) return
      snapshot.remaining = Math.max(0, snapshot.remaining - delta)
      if (daily.date === report.productionDate) {
        snapshot.fact += delta
        snapshot.comments.push(reason)
      } else {
        snapshot.plan = Math.max(snapshot.fact, snapshot.plan - delta)
      }
    })
  })
}

async function validateReportParticipants(task: AssemblyTask, participantIds: string[]) {
  if (new Set(participantIds).size !== participantIds.length || (task.jointAssembly ? participantIds.length < 2 : participantIds.length !== 1)) {
    throw new Error(task.jointAssembly ? 'Выберите минимум двух разных участников' : 'Выберите одного сборщика')
  }
  const employees = await db.employees.bulkGet(participantIds)
  if (employees.some((employee) => !employee?.active)) throw new Error('Выберите активных сотрудников')
  return employees.filter((employee) => employee !== undefined)
}

async function recordAssemblyFact(task: AssemblyTask, date: string, participantIds: string[], quantity: number, comment: string, isDemo: boolean, recordedBy?: AssemblyReport['recordedBy']) {
  const zero = recordedBy === 'administrator' && quantity === 0
  if (!Number.isSafeInteger(quantity) || quantity < 0 || (quantity === 0 && !zero)) throw new Error('Введите целое положительное количество')
  if (zero && participantIds.length) throw new Error('Нулевой факт сохраняется без исполнителей')
  const employees = zero ? [] : await validateReportParticipants(task, participantIds)
  if (task.jointAssembly && await db.assemblyReports.where('taskId').equals(task.id).filter((report) => report.productionDate === date).first()) {
    throw new Error('Совместный отчёт за эту смену уже отправлен')
  }
  const remaining = task.plannedQuantity - task.completedQuantity
  if (quantity > remaining) throw new Error(`Осталось только ${remaining} наборов`)
  const id = uid()
  const report = {
    id, taskId: task.id, employeeId: participantIds[0], participantIds, recordedBy, quantity, originalQuantity: quantity,
    createdAt: new Date().toISOString(), comment: comment.trim(), productionDate: date, isDemo,
  }
  const author = recordedBy === 'administrator' ? 'Администратор'
    : assemblyParticipantNames(report, employees).join(', ')
  const deductions = zero ? [] : await consumeReport(task, quantity, { id, author, isDemo })
  const entry = { ...report, deductions }
  await db.assemblyReports.add(entry)
  if (!zero) {
    const completedQuantity = task.completedQuantity + quantity
    await db.assemblyTasks.update(task.id, { completedQuantity, status: completedQuantity === task.plannedQuantity ? 'completed' : 'partial' })
  }
  await audit('report', 'assembly', task.id, `${author}: ${quantity} наборов`, isDemo)
  return entry
}

export async function reportAssembly(taskId: string, participants: string | string[], quantity: number, comment = '', isDemo = false, reportDate = today()) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Введите целое положительное количество')
  return db.transaction('rw', allTables(), async () => {
    const task = await db.assemblyTasks.get(taskId)
    if (!task || !['confirmed', 'partial', 'transferred'].includes(task.status)) throw new Error('Задание недоступно для отчёта')
    const now = new Date()
    const date = reportDate || workshopToday(now)
    assertAllowedAssemblyReportDate(date, now)
    if (task.productionDate > workshopToday(now)) throw new Error(`Следующая смена по этому заданию: ${formatDateRu(task.productionDate)}`)
    return recordAssemblyFact(task, date, typeof participants === 'string' ? [participants] : participants, quantity, comment, isDemo || Boolean(task.isDemo))
  })
}
