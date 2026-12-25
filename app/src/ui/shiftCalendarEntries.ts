import { displayLot } from '@/ui/lotLabel'
import { formatNumber } from '@/domain/calculations'
import { purposeName } from '@/domain/purposes'
import { workshopToday } from '@/domain/workshopDay'
import type { AppData } from '@/hooks/useAppData'

export type ShiftSection = 'production' | 'assembly'

export type ShiftCalendarEntry = {
  id: string
  title: string
  group: string
  section: ShiftSection
  label: string
  detail: string
  quantity?: string
  canProduce?: boolean
  to: string
  kind: 'production' | 'assembly' | 'degassing' | 'packing'
}

export function buildShiftCalendarEntries(data: AppData, unlocked: boolean, includeMilestones = false, now: Date = new Date()) {
  const today = workshopToday(now)
  const days = new Map<string, ShiftCalendarEntry[]>()
  const lotNames = new Map(data.lots.map((lot) => [lot.id, displayLot(lot.country, lot.name)]))
  const formats = new Map(data.settings.formats.map(({ id, name }) => [id, name]))

  function add(date: string, entry: ShiftCalendarEntry) {
    const entries = days.get(date)
    if (entries) entries.push(entry)
    else days.set(date, [entry])
  }

  for (const task of data.productionTasks) {
    if (task.status === 'cancelled') continue
    const title = lotNames.get(task.lotId) ?? 'Производственная задача'
    const to = `/today?production=1&task=${encodeURIComponent(task.id)}`
    const group = `lot-${task.lotId}`
    const formatName = formats.get(task.formatId)
    const designation = [task.purpose ? purposeName(data.settings.purposes, task.purpose) : undefined, formatName].filter(Boolean).join(' · ') || 'Обычный выпуск'
    const needsPacking = task.scheduleDecision === 'bu' && !task.inBU
    const ready = task.status === 'open' && task.approved && !needsPacking && task.plannedDate <= today
    const canProduce = ready && unlocked
    const status = task.status === 'completed' ? 'Завершено' : !task.approved ? 'Ждёт подтверждения'
      : needsPacking ? 'Ждёт упаковки в Б/у' : ready ? 'Готово к фасовке' : 'Запланировано'
    const quantity = ready ? Math.max(0, task.plannedQuantity - task.producedQuantity) : task.plannedQuantity
    add(task.plannedDate, {
      id: `produce-${task.id}`, title, group, section: 'production', label: designation, kind: 'production', canProduce,
      to: canProduce ? `${to}&action=produce` : to,
      detail: status, quantity: `${formatNumber(quantity)} шт.`,
    })
    // Открытая работа автоматически видна в текущем дне без копирования задачи.
    if (ready && task.plannedDate < today) {
      add(today, {
        id: `produce-${task.id}-today`, title, group, section: 'production', label: designation, kind: 'production', canProduce,
        to: canProduce ? `${to}&action=produce` : to,
        detail: 'Готово к фасовке', quantity: `${formatNumber(Math.max(0, task.plannedQuantity - task.producedQuantity))} шт.`,
      })
    }
    if (!includeMilestones) continue
    if (task.readyDate !== task.plannedDate) {
      add(task.readyDate, { id: `ready-${task.id}`, title, group, section: 'production', to, label: designation, kind: 'degassing', detail: 'Окончание дегазации' })
    }
    if (task.buDate) {
      add(task.buDate, { id: `pack-${task.id}`, title, group, section: 'production', to, label: designation, kind: 'packing', detail: task.inBU ? 'Упаковано в Б/у' : 'Упаковка в Б/у' })
    }
  }

  for (const task of data.assemblyTasks) {
    const draft = task.status === 'draft' || task.status === 'pending'
    if (task.status === 'cancelled' || (draft && !unlocked)) continue
    const active = ['confirmed', 'partial', 'transferred'].includes(task.status)
    const quantity = task.status === 'completed' ? task.plannedQuantity : task.plannedQuantity - task.completedQuantity
    const makeEntry = (id: string, detail: string): ShiftCalendarEntry => ({
      id, title: task.name, group: `assembly-${task.id}`, section: 'assembly', label: 'Сборка', kind: 'assembly',
      detail, quantity: `${formatNumber(quantity)} наб.`, to: draft ? `/assembly#plan-${task.planId}` : `/assembly#task-${task.id}`,
    })
    add(task.productionDate, makeEntry(`assembly-${task.id}`, draft ? 'Черновик' : task.status === 'completed' ? 'Завершено' : task.status === 'transferred' ? 'В работе' : 'План смены'))
    if (active && task.productionDate < today) add(today, makeEntry(`assembly-${task.id}-today`, 'В работе'))
  }
  return days
}
