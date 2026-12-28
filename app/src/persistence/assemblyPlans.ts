import { taskPriority } from '@/domain/priority'
import { formatDateRu } from '@/domain/dateFormat'
import { db, hasOuterWriteTransaction } from './db'
import { releaseExpectedReservations, reserveInventory } from './stockReservations'
import { assemblyStock, stockConflicts } from '@/domain/moySkladAssemblyStock'
import { readAppSnapshot } from './snapshot'
import { previewAssemblyReservation } from '@/domain/expectedOutput'
import { hasAdminSession } from '@/domain/adminSession'
import { available, describeShortage, needsStockReassignment, uid } from '@/domain/calculations'
import { checkDistinctProducts, moySkladSetName } from '@/domain/compositions'
import { isCalendarDate } from '@/domain/calendar'
import { type AppSettings, type AssemblyTask, type CompositionItem, type ImportedComposition, type ManualComposition } from '@/domain/types'
import { allTables, today, audit, warn, getSettings } from './repositoryShared'
import { recordReassignment } from './inventory'

function requireCompositionProductLinks(
  composition: Pick<ManualComposition | ImportedComposition, 'kind' | 'name' | 'moySkladProductId' | 'items'>,
  catalog: AppSettings['moySkladCatalog'],
): string {
  if (!composition.moySkladProductId) {
    throw new Error(`Выберите товар Моего склада для готового набора «${composition.name}»`)
  }
  const missing = composition.items.find((item) => !item.moySkladProductId)
  if (missing) {
    throw new Error(`Выберите товар Моего склада для позиции «${missing.country} / ${missing.coffeeName}» состава «${composition.name}»`)
  }
  checkDistinctProducts(composition.kind, composition.items)
  return moySkladSetName(composition, catalog) ?? composition.name
}

export async function createAssemblyPlan(entries: Array<{ composition: ManualComposition | ImportedComposition; quantity: number; priority?: number; comment?: string; jointAssembly?: boolean }>, date = today(), isDemo = false, replacePlanId?: string) {
  if (!isCalendarDate(date)) throw new Error('Укажите корректную дату плана')
  if (!entries.length) throw new Error('Добавьте хотя бы один состав в план')
  if (entries.some((entry) => !Number.isSafeInteger(entry.quantity) || entry.quantity <= 0)) throw new Error('Количество наборов должно быть целым положительным числом')
  const planId = replacePlanId ?? uid()
  await db.transaction('rw', allTables(), async () => {
    const productionDate = date
    if (replacePlanId) {
      const plan = await db.assemblyPlans.get(replacePlanId)
      if (plan?.status !== 'draft') throw new Error('Только черновик можно пересчитать')
      await db.assemblyTasks.where('planId').equals(planId).filter(({ status }) => status === 'pending').modify({ status: 'cancelled' })
      await db.assemblyPlans.update(planId, { date: productionDate })
    } else {
      await db.assemblyPlans.add({ id: planId, date: productionDate, status: 'draft', createdAt: new Date().toISOString(), isDemo })
    }
    const { moySkladCatalog } = await getSettings()
    for (const entry of entries) {
      const table = 'sheetConnectionId' in entry.composition ? db.importedCompositions : db.manualCompositions
      const composition = await table.get(entry.composition.id)
      if (!composition?.enabled || ('removed' in composition && composition.removed)) throw new Error(`Состав «${entry.composition.name}» отключён или обновился. Добавьте актуальный состав`)
      const name = requireCompositionProductLinks(composition, moySkladCatalog)
      await db.assemblyTasks.add({ id: uid(), priority: taskPriority(entry.priority), planId, compositionId: composition.id, compositionKind: composition.kind, moySkladProductId: composition.moySkladProductId, compositionSnapshot: composition.items, jointAssembly: entry.jointAssembly, name, plannedQuantity: entry.quantity, completedQuantity: 0, status: 'pending', productionDate, comment: entry.comment?.trim(), createdAt: new Date().toISOString(), isDemo: isDemo || Boolean(composition.isDemo) })
    }
    await audit(replacePlanId ? 'update' : 'create', 'assembly', planId, `План сборки: ${entries.length} заданий`, isDemo)
  })
  return planId
}

class ReservationPlanError extends Error {
  readonly warning: 'unmatched' | 'shortage' | 'reassign'
  readonly taskId?: string

  constructor(warning: ReservationPlanError['warning'], message: string, taskId?: string) {
    super(message)
    this.warning = warning
    this.taskId = taskId
  }
}

async function reserveAssemblyTasks(tasks: AssemblyTask[], date: string, approvedMoves?: string, approvedExpected?: string, splitFrom?: string) {
  // При разделении согласие относится к исходному заданию, резерв — к новому.
  const taskIndex = new Map(tasks.map(task => [splitFrom ?? task.id, task]))
  const previewTasks = splitFrom ? [{ ...tasks[0], id: splitFrom }] : tasks
  const day = today()
  const data = await readAppSnapshot()
  const conflicts = stockConflicts(data)
  for (const task of tasks) {
    for (const item of task.compositionSnapshot) {
      const conflict = conflicts.get(item.moySkladProductId ?? '')
      if (conflict) throw new Error(conflict)
    }
  }
  const inventory = assemblyStock(data, conflicts)
  const preview = previewAssemblyReservation(previewTasks, { ...data, inventory }, date, day)
  const issue = preview.shortages[0]
  if (issue) throw new ReservationPlanError(issue.reason === 'unmatched' || issue.reason === 'ambiguous' ? 'unmatched' : 'shortage', describeShortage(issue), issue.demand.taskId)
  if (preview.expected.length) {
    if (!hasAdminSession()) throw new Error('Резерв под ожидаемый выпуск может подтвердить только администратор')
    if (preview.approvalKey !== approvedExpected) throw new Error('Проверьте и подтвердите актуальное покрытие ожидаемым выпуском')
  }
  if (preview.physical.moves.length && preview.physical.approvalKey !== approvedMoves) {
    throw new ReservationPlanError('reassign', 'Проверьте и подтвердите использование остатков другого назначения', preview.physical.moves[0].demand.taskId)
  }
  const createdAt = new Date().toISOString()
  const settings = await getSettings()
  const pools = new Map(preview.physical.allocations.filter(({ lot }) => lot.moySkladSkuPool).map(({ lot }) => [lot.id, lot]))
  for (const { demand, lot } of preview.physical.allocations) {
    if (!lot.moySkladSkuPool) continue
    const task = demand.taskId ? taskIndex.get(demand.taskId) : undefined
    if (task?.isDemo) throw new Error('В тестовой сборке нельзя резервировать рабочий остаток МоегоСклада')
    if (!task?.moySkladProductId || task.compositionSnapshot.some(item => !item.moySkladProductId)) {
      throw new Error(`Для сборки со стока МоегоСклада привяжите набор и все дрипы состава «${demand.name}»`)
    }
  }
  if (pools.size) await db.inventory.bulkPut([...pools.values()])
  for (const { demand, lot, quantity } of preview.physical.allocations) {
    const task = demand.taskId && taskIndex.get(demand.taskId)
    const current = await db.inventory.get(lot.id)
    if (!task || !current || quantity > available(current)) throw new Error('Сток изменился. Пересчитайте план')
    const stock = demand.purpose && needsStockReassignment(demand, current) ? await recordReassignment(current, demand.purpose, quantity, task.id, settings) : current
    await reserveInventory(stock, task, demand.item.id, quantity, createdAt)
  }
  for (const { demand, lot, quantity } of preview.expected) {
    const task = demand.taskId && taskIndex.get(demand.taskId)
    if (!task) throw new Error('Задание сборки не найдено')
    await db.expectedReservations.add({
      id: uid(), assemblyTaskId: task.id, compositionItemId: demand.item.id, productionTaskId: lot.productionTaskId,
      purpose: lot.purpose, quantity, reported: [], createdAt, isDemo: task.isDemo,
    })
  }
  return preview
}

export async function recordReservationWarning(error: unknown) {
  // Сервер вызывает этот обработчик повторно после отката внешней транзакции.
  if (!(error instanceof ReservationPlanError) || hasOuterWriteTransaction()) return
  await db.transaction('rw', db.warnings, async () => {
    const known = await db.warnings.filter((item) => !item.read && item.type === error.warning && item.taskId === error.taskId && item.message === error.message).first()
    if (!known) await warn(error.warning, error.message, { taskId: error.taskId })
  })
}

export async function confirmAssemblyPlan(planId: string, approvedMoves?: string, approvedExpected?: string) {
  try {
    await db.transaction('rw', allTables(), async () => {
      const plan = await db.assemblyPlans.get(planId)
      const tasks = await db.assemblyTasks.where('planId').equals(planId).filter(({ status }) => status !== 'cancelled').toArray()
      if (!plan || plan.status !== 'draft' || !tasks.length || tasks.some(({ status, compositionSnapshot }) => status !== 'pending' || !compositionSnapshot.length)) throw new Error('План уже подтверждён или пуст')
      const settings = await getSettings()
      const { moySkladCatalog } = settings
      for (const task of tasks) {
        const composition = task.compositionKind === 'x16' || task.compositionKind === 'x30'
          ? await db.importedCompositions.get(task.compositionId)
          : await db.manualCompositions.get(task.compositionId)
        if (!composition?.enabled || ('removed' in composition && composition.removed) || composition.kind !== task.compositionKind) {
          throw new Error(`Состав «${task.name}» изменился или отключён. Пересчитайте план`)
        }
        const catalogName = requireCompositionProductLinks(composition, moySkladCatalog)
        if (catalogName !== task.name ||
          composition.moySkladProductId !== task.moySkladProductId ||
          JSON.stringify(composition.items.map(stockIdentity)) !== JSON.stringify(task.compositionSnapshot.map(stockIdentity))) {
          throw new Error(`Состав «${task.name}» изменился или отключён. Пересчитайте план`)
        }
      }
      const date = plan.date
      const preview = await reserveAssemblyTasks(tasks, date, approvedMoves, approvedExpected)
      for (const task of tasks) await db.assemblyTasks.update(task.id, { status: 'confirmed', productionDate: date })
      await db.assemblyPlans.update(planId, { status: 'confirmed', date })
      await audit('confirm', 'assembly', planId, preview.expected.length ? 'План подтверждён под ожидаемый выпуск' : 'План подтверждён, сток зарезервирован', plan.isDemo)
    })
  } catch (error) {
    await recordReservationWarning(error)
    throw error
  }
}

export interface AssemblyTaskEditInput {
  compositionId: string
  quantity: number
  priority?: number
  jointAssembly?: boolean
  comment?: string
  date: string
}

export interface AssemblyTaskEditApproval {
  moves?: string
  expected?: string
}

// Административное редактирование задания сборки. Черновик плана меняется
// обычным пересчётом; подтверждённое задание без отчётов освобождает свои
// резервы и проверяется по актуальному стоку заново; задание с отчётами
// закрывает остаток и создаёт новое задание на несобранное количество.
export async function updateAssemblyTask(taskId: string, input: AssemblyTaskEditInput, approval?: AssemblyTaskEditApproval | null) {
  if (!hasAdminSession()) throw new Error('Изменить задание сборки может только администратор')
  if (!input || typeof input !== 'object') throw new Error('Некорректные параметры задания')
  if (typeof input.compositionId !== 'string' || !input.compositionId) throw new Error('Выберите состав')
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) throw new Error('Количество наборов должно быть целым положительным числом')
  if (!isCalendarDate(input.date)) throw new Error('Укажите корректную дату задания')
  try {
    await db.transaction('rw', allTables(), async () => {
      const task = await db.assemblyTasks.get(taskId)
      if (!task) throw new Error('Задание не найдено')
      if (task.status === 'completed' || task.status === 'cancelled') {
        throw new Error('Завершённое или отменённое задание нельзя изменить. Создайте новое задание в плане сборки.')
      }
      const priority = taskPriority(input.priority === undefined ? task.priority : input.priority)
      const priorityChange = priority !== taskPriority(task.priority) ? `приоритет: ${taskPriority(task.priority)} → ${priority}` : ''
      if (priorityChange && task.compositionId === input.compositionId && task.plannedQuantity === input.quantity &&
        task.productionDate === input.date && Boolean(task.jointAssembly) === Boolean(input.jointAssembly) &&
        (task.comment ?? '') === (input.comment?.trim() ?? '')) {
        await db.assemblyTasks.update(taskId, { priority })
        await audit('update', 'assembly', taskId, priorityChange, task.isDemo)
        return
      }
      const settings = await getSettings()
      const composition = await db.importedCompositions.get(input.compositionId) ?? await db.manualCompositions.get(input.compositionId)
      if (!composition?.enabled || ('removed' in composition && composition.removed)) throw new Error('Состав отключён или обновлён. Выберите актуальный состав')
      const name = requireCompositionProductLinks(composition, settings.moySkladCatalog)
      const reports = await db.assemblyReports.where('taskId').equals(taskId).toArray()
      const hasReports = task.completedQuantity > 0 || reports.length > 0
      const productionDate = input.date
      if (hasReports && input.quantity < task.completedQuantity) {
        throw new Error(`Количество не может быть меньше уже собранного: собрано ${task.completedQuantity} шт.`)
      }
      const comment = input.comment?.trim() || undefined
      const jointAssembly = Boolean(input.jointAssembly)
      const auditParts: string[] = priorityChange ? [priorityChange] : []
      if (task.name !== name || task.compositionId !== composition.id) auditParts.push(`состав: «${task.name}» → «${name}»`)
      if (task.plannedQuantity !== input.quantity) auditParts.push(`количество: ${task.plannedQuantity} → ${input.quantity}`)
      if (Boolean(task.jointAssembly) !== jointAssembly) auditParts.push(`совместная сборка: ${task.jointAssembly ? 'да' : 'нет'} → ${jointAssembly ? 'да' : 'нет'}`)
      if ((task.comment ?? '') !== (comment ?? '')) auditParts.push(`комментарий: «${task.comment ?? ''}» → «${comment ?? ''}»`)
      if (task.productionDate !== productionDate) auditParts.push(`дата: ${formatDateRu(task.productionDate)} → ${formatDateRu(productionDate)}`)
      const auditText = `Задание «${task.name}» изменено: ${auditParts.join('; ') || 'без изменений'}`

      if (task.status === 'pending') {
        // Черновик плана: резервов ещё нет, пересчитываем поля задания.
        await db.assemblyTasks.put({
          ...task, priority, compositionId: composition.id, compositionKind: composition.kind, compositionSnapshot: composition.items,
          moySkladProductId: composition.moySkladProductId, name, plannedQuantity: input.quantity, jointAssembly, comment, productionDate,
        })
        const plan = await db.assemblyPlans.get(task.planId)
        if (plan?.status === 'draft' && plan.date !== productionDate) {
          await db.assemblyPlans.update(plan.id, { date: productionDate })
          const siblings = await db.assemblyTasks.where('planId').equals(plan.id).filter(({ status }) => status === 'pending').toArray()
          for (const sibling of siblings) if (sibling.id !== task.id && sibling.productionDate !== productionDate) await db.assemblyTasks.update(sibling.id, { productionDate })
        }
        await audit('update', 'assembly', task.id, auditText, task.isDemo)
        return
      }

      if (!hasReports) {
        // Подтверждённое задание без отчётов: освобождаем только его резервы и резервируем заново.
        await releaseTaskReservations(task, 'Изменение задания сборки')
        const updated: AssemblyTask = {
          ...task, priority, compositionId: composition.id, compositionKind: composition.kind, compositionSnapshot: composition.items,
          moySkladProductId: composition.moySkladProductId, name, plannedQuantity: input.quantity, jointAssembly, comment,
          productionDate, status: 'confirmed',
        }
        await db.assemblyTasks.put(updated)
        const preview = await reserveAssemblyTasks([updated], productionDate, approval?.moves, approval?.expected)
        await db.assemblyTasks.update(task.id, { status: 'confirmed' })
        await audit('update', 'assembly', task.id, `${auditText}${preview.expected.length ? ' · резерв под ожидаемый выпуск' : ''}`, task.isDemo)
        return
      }

      const structural = composition.id !== task.compositionId || input.quantity !== task.plannedQuantity || jointAssembly !== Boolean(task.jointAssembly)
      if (!structural) {
        await db.assemblyTasks.update(task.id, { priority, comment, productionDate })
        await audit('update', 'assembly', task.id, auditText, task.isDemo)
        return
      }

      // По заданию уже есть отчёты: закрываем остаток прежнего задания и создаём новое на несобранное количество.
      const remainder = input.quantity - task.completedQuantity
      await releaseTaskReservations(task, 'Закрыт остаток при изменении задания')
      if (task.completedQuantity > 0) await db.assemblyTasks.update(task.id, { plannedQuantity: task.completedQuantity, status: 'completed' })
      else await db.assemblyTasks.update(task.id, { status: 'cancelled' })
      await audit('update', 'assembly', task.id, `${auditText}; прежнее задание закрыто по остатку (собрано ${task.completedQuantity} шт.)`, task.isDemo)
      if (remainder <= 0) return
      const nextTask: AssemblyTask = {
        id: uid(), planId: task.planId, compositionId: composition.id, compositionKind: composition.kind,
        compositionSnapshot: composition.items, moySkladProductId: composition.moySkladProductId,
        priority, jointAssembly, name, plannedQuantity: remainder, completedQuantity: 0, status: 'confirmed',
        comment, productionDate, createdAt: new Date().toISOString(), isDemo: task.isDemo,
      }
      await db.assemblyTasks.add(nextTask)
      const preview = await reserveAssemblyTasks([nextTask], productionDate, approval?.moves, approval?.expected, task.id)
      await audit('create', 'assembly', nextTask.id,
        `Создано задание «${name}» на остаток ${remainder} наб. после изменения задания «${task.name}»${preview.expected.length ? ' · резерв под ожидаемый выпуск' : ''}`, task.isDemo)
    })
  } catch (error) {
    await recordReservationWarning(error)
    throw error
  }
}

function stockIdentity(item: CompositionItem) {
  return [item.id, item.country, item.coffeeName, item.formatId, item.quantityPerSet, item.moySkladProductId]
}

export async function cancelAssemblyTask(taskId: string, reason: string) {
  if (!reason.trim()) throw new Error('Укажите причину отмены')
  await db.transaction('rw', allTables(), async () => {
    const task = await db.assemblyTasks.get(taskId)
    if (!task || ['completed', 'cancelled'].includes(task.status)) throw new Error('Задание уже завершено или отменено')
    await releaseAssemblyRemainder(task, reason)
  })
}

async function releaseTaskReservations(task: AssemblyTask, reason: string) {
  const reservations = await db.reservations.where('assemblyTaskId').equals(task.id).toArray()
  for (const reservation of reservations.filter((item) => item.status === 'active')) {
    const lot = await db.inventory.get(reservation.inventoryLotId)
    const amount = reservation.quantity - reservation.consumedQuantity
    if (!lot || lot.reserved < amount) throw new Error('Резерв повреждён: операция отменена')
    const reserved = lot.reserved - amount
    await db.inventory.update(lot.id, { reserved })
    await db.reservations.update(reservation.id, { status: 'released' })
    await db.inventoryTransactions.add({ id: uid(), inventoryLotId: lot.id, type: 'release', quantity: amount, previousQuantity: lot.quantity, newQuantity: lot.quantity, previousReserved: lot.reserved, newReserved: reserved, assemblyTaskId: task.id, reason, author: 'Администратор', createdAt: new Date().toISOString(), isDemo: task.isDemo })
  }
  await releaseExpectedReservations(task.id)
}

async function releaseAssemblyRemainder(task: AssemblyTask, reason: string) {
  await releaseTaskReservations(task, reason)
  await db.assemblyTasks.update(task.id, { status: 'cancelled' })
  await audit('cancel', 'assembly', task.id, `Задание отменено: ${reason}`, task.isDemo)
}
