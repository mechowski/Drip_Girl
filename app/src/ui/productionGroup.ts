import type { ProductionTask } from '@/domain/types'

export type ProductionGroup = 'ready' | 'waiting' | 'completed' | 'cancelled'

export function groupForTask(task: ProductionTask, today: string): ProductionGroup {
  if (task.status === 'cancelled') return 'cancelled'
  if (task.status === 'completed') return 'completed'
  return task.approved && task.plannedDate <= today && (task.scheduleDecision !== 'bu' || task.inBU) ? 'ready' : 'waiting'
}
