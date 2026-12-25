import { workshopToday } from '@/domain/workshopDay'
import type { AssemblyTask } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'

export function canReportAssembly(task: AssemblyTask, data: AppData) {
  const today = workshopToday()
  return ['confirmed', 'partial', 'transferred'].includes(task.status) && task.productionDate <= today
    && data.employees.filter(({ active }) => active).length >= (task.jointAssembly ? 2 : 1)
    && (!task.jointAssembly || !data.assemblyReports.some((report) => report.taskId === task.id && report.productionDate === today))
}
