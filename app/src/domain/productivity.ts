import { assemblyParticipantIds } from './assemblyReports'
import { isCalendarDate } from './calendar'
import type { AssemblyReport, AssemblyTask, Employee, ProductionEntry } from './types'

export const MOSCOW_TIME_ZONE = 'Europe/Moscow'

export type ProductivityRole = 'dripper' | 'assembler'
export type ProductivityPeriodType = 'day' | 'week' | 'month' | 'range'

export interface ProductivityPeriodBounds {
  from: string
  to: string
}

export interface ProductivityPeriod extends ProductivityPeriodBounds {
  type: ProductivityPeriodType
  date: string
}

export interface EmployeeProductivity {
  employeeId: string
  /** Фамилия и имя из справочника; null, если сотрудник не найден */
  name: string | null
  /** Активность из справочника; false и для неизвестных сотрудников */
  active: boolean
  /** Дрип-пакеты, фактически изготовленные этим сотрудником */
  producedDrips: number
  /** Наборы, фактически собранные этим сотрудником (точная доля) */
  assembledSets: number
  /** Дрипы в собранных наборах по сохранённому составу задания (точная доля) */
  assembledDrips: number
}

export interface ProductivityTotals {
  producedDrips: number
  assembledSets: number
  assembledDrips: number
}

export interface ProductivitySummary {
  period: ProductivityPeriod
  totals: ProductivityTotals
  employees: EmployeeProductivity[]
  byFormat: Record<string, Record<string, number>>
}

export interface ProductivityInput {
  productionEntries: ProductionEntry[]
  assemblyReports: AssemblyReport[]
  assemblyTasks: AssemblyTask[]
  employees: Employee[]
}

export interface ProductivityOptions {
  period: ProductivityPeriodType
  /** Опорная дата периода в формате ГГГГ-ММ-ДД */
  date: string
  endDate?: string
  /** Фильтр по сотруднику; без него статистика собирается по всем */
  employeeId?: string
}

const moscowDateParts = new Intl.DateTimeFormat('ru-RU', {
  timeZone: MOSCOW_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
})

/** Календарный день момента времени по часовому поясу Europe/Moscow */
export function moscowDayKey(timestamp: string): string {
  const parts = Object.fromEntries(moscowDateParts.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

const DAY_MS = 24 * 60 * 60 * 1000

function utcDayKey(time: number): string {
  return new Date(time).toISOString().slice(0, 10)
}

/** Календарные границы периода: неделя с понедельника, месяц по календарю */
export function productivityPeriodBounds(type: ProductivityPeriodType, date: string, endDate?: string): ProductivityPeriodBounds {
  if (!isCalendarDate(date)) throw new Error('Укажите корректную дату в формате ГГГГ-ММ-ДД')
  if (type === 'range') {
    if (typeof endDate !== 'string' || !isCalendarDate(endDate) || endDate < date) throw new Error('Укажите корректный конец периода')
    return { from: date, to: endDate }
  }
  const [year, month, day] = date.split('-').map(Number)
  const start = Date.UTC(year, month - 1, day)
  if (type === 'day') return { from: date, to: date }
  if (type === 'week') {
    const mondayOffset = (new Date(start).getUTCDay() + 6) % 7
    const from = start - mondayOffset * DAY_MS
    return { from: utcDayKey(from), to: utcDayKey(from + 6 * DAY_MS) }
  }
  return { from: utcDayKey(Date.UTC(year, month - 1, 1)), to: utcDayKey(Date.UTC(year, month, 0)) }
}

/**
 * Фактическая выработка за календарный период в Europe/Moscow.
 * Выпуск и сборка относятся к
 * сохранённой производственной дате отчёта (при её отсутствии — к московскому
 * дню регистрации). Исправленные записи учитываются по актуальному количеству
 * и к первоначальной дате работы. Демонстрационные записи исключены.
 * Совместная сборка делит наборы и дрипы поровну между участниками, а общий
 * итог по отчёту добавляется один раз. Записи отключённых сотрудников учитываются.
 */
export function employeeProductivity(input: ProductivityInput, options: ProductivityOptions): ProductivitySummary {
  const { period, date, employeeId } = options
  const bounds = productivityPeriodBounds(period, date, options.endDate)
  const totals: ProductivityTotals = { producedDrips: 0, assembledSets: 0, assembledDrips: 0 }
  const rows = new Map<string, EmployeeProductivity>()
  const formatCounts = new Map<string, Map<string, number>>()
  const addFormat = (id: string, format: string, quantity: number) => {
    const counts = formatCounts.get(id) ?? new Map<string, number>()
    counts.set(format, (counts.get(format) ?? 0) + quantity)
    formatCounts.set(id, counts)
  }
  const directory = new Map(input.employees.map((employee) => [employee.id, employee]))

  const addToEmployee = (id: string, patch: (row: EmployeeProductivity) => void) => {
    let row = rows.get(id)
    if (!row) {
      const person = directory.get(id)
      row = {
        employeeId: id,
        name: person ? `${person.lastName} ${person.firstName}`.trim() : null,
        active: person?.active ?? false,
        producedDrips: 0, assembledSets: 0, assembledDrips: 0,
      }
      rows.set(id, row)
    }
    patch(row)
  }

  for (const entry of input.productionEntries) {
    if (entry.isDemo || !entry.quantity) continue
    if (employeeId && entry.responsibleId !== employeeId) continue
    const day = entry.productionDate && isCalendarDate(entry.productionDate) ? entry.productionDate : moscowDayKey(entry.createdAt)
    if (day < bounds.from || day > bounds.to) continue
    totals.producedDrips += entry.quantity
    addToEmployee(entry.responsibleId, (row) => { row.producedDrips += entry.quantity })
  }

  const tasksById = new Map(input.assemblyTasks.map((task) => [task.id, task]))
  for (const report of input.assemblyReports) {
    const task = tasksById.get(report.taskId)
    if (report.isDemo || task?.isDemo || !report.quantity) continue
    const day = isCalendarDate(report.productionDate) ? report.productionDate : moscowDayKey(report.createdAt)
    if (day < bounds.from || day > bounds.to) continue
    const participants = assemblyParticipantIds(report)
    const dripsPerSet = (task?.compositionSnapshot ?? [])
      .reduce((sum, item) => sum + item.quantityPerSet, 0)
    const drips = report.quantity * dripsPerSet
    if (employeeId) {
      if (!participants.includes(employeeId)) continue
      const setsShare = report.quantity / participants.length
      const dripsShare = drips / participants.length
      addFormat(employeeId, task?.compositionKind ?? 'unknown', setsShare)
      totals.assembledSets += setsShare
      totals.assembledDrips += dripsShare
      addToEmployee(employeeId, (row) => { row.assembledSets += setsShare; row.assembledDrips += dripsShare })
    } else {
      totals.assembledSets += report.quantity
      totals.assembledDrips += drips
      for (const participant of participants) {
        const setsShare = report.quantity / participants.length
        const dripsShare = drips / participants.length
        addFormat(participant, task?.compositionKind ?? 'unknown', setsShare)
        addToEmployee(participant, (row) => { row.assembledSets += setsShare; row.assembledDrips += dripsShare })
      }
    }
  }

  const employees = [...rows.values()].sort((a, b) => {
    if (a.name === null) return b.name === null ? a.employeeId.localeCompare(b.employeeId) : 1
    if (b.name === null) return -1
    return a.name.localeCompare(b.name, 'ru') || a.employeeId.localeCompare(b.employeeId)
  })
  return { period: { type: period, date, ...bounds }, totals, employees, byFormat: Object.fromEntries([...formatCounts].map(([id, counts]) => [id, Object.fromEntries(counts)])) }
}
