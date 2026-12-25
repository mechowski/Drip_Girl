import { compositionItemIdentity } from './compositions'
import type { AssemblyTask, DailyReport } from './types'

export function productionByLot(entries: DailyReport['produced']) {
  const lots = new Map<string, { quantity: number; byTask: Map<string, number> }>()
  for (const entry of entries) {
    const row = lots.get(entry.lotId) ?? { quantity: 0, byTask: new Map() }
    row.quantity += entry.quantity
    row.byTask.set(entry.taskId, (row.byTask.get(entry.taskId) ?? 0) + entry.quantity)
    lots.set(entry.lotId, row)
  }
  return [...lots].map(([lotId, row]) => ({ lotId, ...row }))
}

export function assemblyByComposition(rows: DailyReport['assembled'], tasks: AssemblyTask[]) {
  const tasksById = new Map(tasks.map((task) => [task.id, task]))
  const compositions = new Map<string, {
    id: string
    name: string
    fact: number
    plan: number
    remaining: number
    comments: string[]
    items?: AssemblyTask['compositionSnapshot']
  }>()
  for (const row of rows) {
    const task = tasksById.get(row.taskId)
    const items = task?.compositionSnapshot
    const ingredients = items?.map((item) => JSON.stringify([
      compositionItemIdentity(item), item.formatId, item.quantityPerSet,
    ])).sort()
    const id = task ? JSON.stringify([task.compositionId, task.compositionKind, ingredients]) : row.taskId
    const total = compositions.get(id) ?? { id, name: row.name, fact: 0, plan: 0, remaining: 0, comments: [], items }
    total.fact += row.fact
    total.plan += row.plan
    if (row.disposition !== 'released') total.remaining += row.remaining
    total.comments.push(...row.comments)
    compositions.set(id, total)
  }
  return [...compositions.values()]
}

import type { AssemblyReport, ProductionEntry, Warning } from './types'
import { assemblyReportDay, productionEntryDay } from './workshopDay'

/** Активные задания сборки, доступные на дату (очередь не копируется в полночь). */
export function summarizeAssemblyDay(tasks: AssemblyTask[], reports: AssemblyReport[], date: string): DailyReport['assembled'] {
  // Текущий счётчик уже включает сборку последующих дней.
  const later = new Map<string, number>()
  for (const report of reports) {
    if (assemblyReportDay(report) > date) later.set(report.taskId, (later.get(report.taskId) ?? 0) + report.quantity)
  }
  const openIds = new Set(tasks
    .filter((task) => task.productionDate <= date && ['confirmed', 'partial', 'transferred'].includes(task.status) && task.completedQuantity < task.plannedQuantity)
    .map((task) => task.id))
  return tasks.flatMap((task) => {
    const own = reports.filter((report) => report.taskId === task.id && assemblyReportDay(report) === date)
    if (!own.length && !openIds.has(task.id) && !(task.productionDate <= date && later.has(task.id))) return []
    const fact = own.reduce((sum, report) => sum + report.quantity, 0)
    const remaining = task.plannedQuantity - task.completedQuantity + (later.get(task.id) ?? 0)
    return [{
      taskId: task.id, name: task.name, plan: fact + remaining, fact, remaining,
      comments: own.flatMap((report) => [report.comment, report.correctionComment]).filter((comment): comment is string => Boolean(comment)),
    }]
  })
}

export interface ShiftDaySource {
  productionEntries: ProductionEntry[]
  assemblyTasks: AssemblyTask[]
  assemblyReports: AssemblyReport[]
  dailyReports: DailyReport[]
  warnings: Warning[]
}

export interface ShiftDayReport {
  produced: DailyReport['produced']
  assembled: DailyReport['assembled']
  warnings: Warning[]
  archived: boolean
}

/**
 * Отчёт за календарный день по фактическим событиям. Для дня из старого
 * архива берём сохранённый снимок и добавляем только новые события после его
 * создания: старые строки повторно не учитываются.
 */
export function buildShiftDayReport(source: ShiftDaySource, date: string): ShiftDayReport {
  const archive = source.dailyReports.find((report) => report.date === date)
  if (!archive) {
    const produced = source.productionEntries.filter((entry) => productionEntryDay(entry) === date)
    return {
      produced,
      assembled: summarizeAssemblyDay(source.assemblyTasks, source.assemblyReports, date),
      warnings: source.warnings,
      archived: false,
    }
  }
  const archivedIds = new Set(archive.produced.map((entry) => entry.id))
  const lateProduced = source.productionEntries.filter((entry) => entry.id && !archivedIds.has(entry.id) && productionEntryDay(entry) === date)
  const assembled = archive.assembled.map((row) => ({ ...row, comments: [...row.comments] }))
  const lateReports = source.assemblyReports
    .filter((report) => assemblyReportDay(report) === date && report.createdAt > archive.createdAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const report of lateReports) {
    const task = source.assemblyTasks.find((row) => row.id === report.taskId)
    let row = assembled.find((row) => row.taskId === report.taskId)
    if (!row) {
      row = { taskId: report.taskId, name: task?.name ?? 'Задание сборки', plan: report.quantity, fact: 0, remaining: 0, comments: [] }
      assembled.push(row)
    }
    row.fact += report.quantity
    row.remaining = Math.max(0, row.remaining - report.quantity)
    if (report.comment) row.comments.push(report.comment)
  }
  return { produced: [...archive.produced, ...lateProduced], assembled, warnings: archive.warnings, archived: true }
}
