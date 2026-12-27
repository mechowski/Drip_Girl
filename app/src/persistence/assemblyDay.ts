import { isCalendarDate } from '@/domain/calendar'
import { assemblyReportsForDate } from './db'

export async function readAssemblyDay(date: string) {
  if (typeof date !== 'string' || !isCalendarDate(date)) throw new Error('Некорректная дата цеха')
  const rows = await assemblyReportsForDate(date)
  return {
    version: 1,
    date,
    generatedAt: new Date().toISOString(),
    reports: rows.map(({ id, taskId, quantity, correctedAt }) => ({
      id, taskId, quantity, ...(correctedAt && { correctedAt }),
    })),
  }
}
