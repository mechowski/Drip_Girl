// Чистая группировка заданий сборки и доступность отчёта.
// Закрытия смены больше нет: отчёт доступен по дате задания и активным
// сотрудникам, без проверок productionDays.

import { taskPriority } from './priority'
import type { PurposeDefinition } from './types'
import { COMPOSITION_GROUP_ORDER, compositionGroupKey, compositionGroupLabel, type CompositionGroupKey } from './compositionGroups'

export const CANCELLED_ASSEMBLY_STATUS = 'cancelled'
export const REPORTABLE_ASSEMBLY_STATUSES: readonly string[] = ['confirmed', 'partial', 'transferred']

export interface AssemblyGroupable {
  priority?: number
  id: string
  status: string
  compositionKind?: string | null
  compositionId?: string
}

export interface AssemblyCompositionRef {
  id: string
  kind?: unknown
}

export interface AssemblyGroup<T> {
  kind: CompositionGroupKey
  label: string
  tasks: T[]
}

export interface GroupedAssemblyTasks<T> {
  groups: AssemblyGroup<T>[]
  cancelled: T[]
  activeCount: number
  cancelledCount: number
}

// Основной источник вида — задание (compositionKind). Если в старых данных
// поле отсутствует или пустое, смотрим вид связанного состава. Явно
// неизвестный непустой формат остаётся в «Другое».
export function assemblyTaskGroupKey<T extends Pick<AssemblyGroupable, 'compositionKind' | 'compositionId'>>(
  task: T,
  compositions?: readonly AssemblyCompositionRef[],
): CompositionGroupKey {
  if (typeof task.compositionKind === 'string' && task.compositionKind.trim()) return compositionGroupKey(task.compositionKind)
  if (task.compositionId && compositions?.length) {
    return compositionGroupKey(compositions.find(({ id }) => id === task.compositionId)?.kind)
  }
  return 'other'
}

// Активные задания раскладываются по фиксированному порядку групп,
// отменённые выносятся в отдельный список внизу и не входят в счётчики.
export function groupAssemblyTasks<T extends AssemblyGroupable>(
  tasks: readonly T[],
  options: { compositions?: readonly AssemblyCompositionRef[]; purposes?: readonly PurposeDefinition[] } = {},
): GroupedAssemblyTasks<T> {
  const buckets = new Map<number, Map<CompositionGroupKey, T[]>>()
  const cancelled: T[] = []
  for (const task of tasks) {
    if (task.status === CANCELLED_ASSEMBLY_STATUS) {
      cancelled.push(task)
      continue
    }
    const key = assemblyTaskGroupKey(task, options.compositions)
    const priority = taskPriority(task.priority)
    const byKind = buckets.get(priority) ?? new Map<CompositionGroupKey, T[]>()
    buckets.set(priority, byKind)
    const bucket = byKind.get(key)
    if (bucket) bucket.push(task)
    else byKind.set(key, [task])
  }
  const groups = [...buckets.entries()].sort(([a], [b]) => b - a).flatMap(([, byKind]) => COMPOSITION_GROUP_ORDER.flatMap((kind) => {
    const groupTasks = byKind.get(kind)
    return groupTasks?.length ? [{ kind, label: compositionGroupLabel(kind, options.purposes), tasks: groupTasks }] : []
  }))
  return {
    groups,
    cancelled,
    activeCount: groups.reduce((sum, group) => sum + group.tasks.length, 0),
    cancelledCount: cancelled.length,
  }
}

// Псевдоним с прежним названием из плана: те же задания, та же функция.
export const groupAssemblyItems = groupAssemblyTasks

export type AssemblyReportUnavailableReason = 'status' | 'future' | 'employees' | 'joint-submitted'

export interface AssemblyReportAvailabilityInput {
  status: string
  productionDate: string
  jointAssembly?: boolean
  today: string
  activeEmployeeCount: number
  jointReportedToday: boolean
}

export interface AssemblyReportAvailability {
  available: boolean
  reason?: AssemblyReportUnavailableReason
}

// Доступность отчёта в текущем дне: подтверждённое незавершённое задание
// не позже сегодняшней даты, достаточно активных сотрудников и для
// совместной сборки ещё не было отчёта за сегодня.
export function assemblyReportAvailability(input: AssemblyReportAvailabilityInput): AssemblyReportAvailability {
  if (!REPORTABLE_ASSEMBLY_STATUSES.includes(input.status)) return { available: false, reason: 'status' }
  if (input.productionDate > input.today) return { available: false, reason: 'future' }
  if (input.activeEmployeeCount < (input.jointAssembly ? 2 : 1)) return { available: false, reason: 'employees' }
  if (input.jointAssembly && input.jointReportedToday) return { available: false, reason: 'joint-submitted' }
  return { available: true }
}
