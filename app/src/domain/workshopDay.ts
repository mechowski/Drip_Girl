import { isCalendarDate } from './calendar'
import { MOSCOW_TIME_ZONE, moscowDayKey } from './productivity'
import type { AssemblyReport, ProductionEntry } from './types'

export { MOSCOW_TIME_ZONE }

/** Календарный день момента времени по часовому поясу цеха (Europe/Moscow). */
export function workshopDayKey(value: string | Date = new Date()): string {
  if (typeof value === 'string') {
    if (isCalendarDate(value)) return value
    return moscowDayKey(value)
  }
  return moscowDayKey(value.toISOString())
}

/** Сегодняшний календарный день цеха. */
export function workshopToday(now: Date = new Date()): string {
  return workshopDayKey(now)
}

/** Сдвинуть календарный день без перехода через UTC-полночь. */
export function addCalendarDays(date: string, amount: number): string {
  if (!isCalendarDate(date)) throw new Error('Укажите корректную дату в формате ГГГГ-ММ-ДД')
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10)
}

/** Сборщик вносит факт за сегодня или вчера по календарю цеха, включая выходные и границы года. */
export function assemblyReportDateBounds(now: Date = new Date()) {
  const today = workshopToday(now)
  return { today, yesterday: addCalendarDays(today, -1) }
}

export function isAllowedAssemblyReportDate(date: string, now: Date = new Date()): boolean {
  if (!isCalendarDate(date)) return false
  const { today, yesterday } = assemblyReportDateBounds(now)
  return date === today || date === yesterday
}

export function assertAllowedAssemblyReportDate(date: string, now: Date = new Date()) {
  if (!isCalendarDate(date)) throw new Error('Укажите корректную дату сборки')
  if (!isAllowedAssemblyReportDate(date, now)) throw new Error('Дата сборки должна быть сегодняшней или вчерашней')
}

/** Фактический день выпуска: сохранённая дата, а для старых записей — день регистрации по времени цеха. */
export function productionEntryDay(entry: Pick<ProductionEntry, 'productionDate' | 'createdAt'>): string {
  if (entry.productionDate && isCalendarDate(entry.productionDate)) return entry.productionDate
  return workshopDayKey(entry.createdAt)
}


/** Фактический день сборки: сохранённая дата, а для старых записей без неё — день регистрации. */
export function assemblyReportDay(report: Pick<AssemblyReport, 'productionDate' | 'createdAt'>): string {
  if (report.productionDate && isCalendarDate(report.productionDate)) return report.productionDate
  return workshopDayKey(report.createdAt)
}
