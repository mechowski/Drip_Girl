import { displayLot } from '@/ui/lotLabel'
import { useRef, useState, type FormEvent } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { toast } from 'sonner'
import type { AssemblyTask } from '@/domain/types'
import { useAppData } from '@/hooks/useAppData'
import { reportAssembly } from '@/persistence/actions'
import { assemblyReportDateBounds, isAllowedAssemblyReportDate } from '@/domain/workshopDay'
import { AssemblyParticipants } from './AssemblyParticipants'
import { DateField } from './DateField'
import { Button, Field, Input, Modal, Textarea } from './components'

export function AssemblyReportDialog({ task, onClose }: { task: AssemblyTask; onClose: () => void }) {
  const data = useAppData()
  const awaitingOutput = data.expectedReservations.some(({ assemblyTaskId }) => assemblyTaskId === task.id)
  const remaining = task.plannedQuantity - task.completedQuantity
  const bounds = assemblyReportDateBounds()
  // Каждое новое открытие формы начинается с сегодняшнего дня; время
  // создания отчёта записывается отдельно и не заменяет дату сборки.
  const [reportDate, setReportDate] = useState(bounds.today)
  const dateError = reportDate && !isAllowedAssemblyReportDate(reportDate) ? 'Сборку можно внести только за сегодня или вчера' : ''
  const dateValid = isAllowedAssemblyReportDate(reportDate)
  const [quantity, setQuantity] = useState(remaining)
  const [participantIds, setParticipantIds] = useState<string[]>([])
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const today = bounds.today
  const statusAllowed = ['confirmed', 'partial', 'transferred'].includes(task.status) && task.productionDate <= today
  const enoughEmployees = data.employees.filter(({ active }) => active).length >= (task.jointAssembly ? 2 : 1)
  const jointTaken = task.jointAssembly && data.assemblyReports.some((report) => report.taskId === task.id && report.productionDate === reportDate)
  const canSubmit = dateValid && statusAllowed && enoughEmployees && !jointTaken && participantIds.length >= (task.jointAssembly ? 2 : 1)
  const units = Number.isFinite(quantity) && quantity > 0 ? quantity : 0
  const snapshotTotal = task.compositionSnapshot.reduce((sum, item) => sum + item.quantityPerSet * units, 0)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || saving.current || !canSubmit) return
    saving.current = true
    setBusy(true)
    try {
      await reportAssembly(task.id, participantIds, quantity, comment, false, reportDate)
      toast.success(awaitingOutput ? 'Отчёт принят' : 'Отчёт принят, сток списан по FIFO')
      onClose()
    } catch (error) {
      // Введённые значения остаются в форме, чтобы можно было повторить отправку.
      toast.error(error instanceof Error ? error.message : 'Ошибка операции')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  return <Modal title={`Отчёт: ${task.name}`} onClose={() => { if (!busy) onClose() }}>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="notice">Осталось {remaining} наборов. {awaitingOutput
        ? 'Дрипы из ожидаемого выпуска спишутся при его внесении на сток.'
        : 'Списание произойдёт при отправке отчёта.'}</div>
      <section aria-label="Состав из снимка задания" className="grid gap-2">
        <h3 className="font-semibold">Состав на {units} наб. (из снимка задания)</h3>
        <ul className="grid gap-1 text-sm">
          {task.compositionSnapshot.map((item) => <li key={item.id} className="flex flex-wrap justify-between gap-2">
            <span>{displayLot(item.country, item.coffeeName)}</span>
            <span className="tabular-nums text-muted">{item.quantityPerSet} × {units} = {item.quantityPerSet * units} шт.</span>
          </li>)}
        </ul>
        <p className="text-sm text-muted">Всего к списанию: {snapshotTotal} дрипов. Текущий рецепт не влияет на снимок задания.</p>
      </section>
      <DateField label="Дата сборки" value={reportDate} onChange={setReportDate} required hint="Сегодня или вчера; дата влияет на отчёт дня, время ввода записывается отдельно" error={dateError} />
      <AssemblyParticipants employees={data.employees} joint={task.jointAssembly} selected={participantIds} onChange={setParticipantIds} />
      <Field label="Фактически собрано наборов"><Input required type="number" min="1" max={remaining} value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} /></Field>
      <Field label="Комментарий или брак"><Textarea value={comment} onChange={(event) => setComment(event.target.value)} /></Field>
      {!dateValid && <p className="text-sm text-danger" role="alert">Дата сборки должна быть сегодняшней или вчерашней.</p>}
      {statusAllowed && !enoughEmployees && <p className="text-sm text-muted">Для отчёта нужны активные сотрудники{task.jointAssembly ? ' (минимум два)' : ''}.</p>}
      {jointTaken && <p className="text-sm text-muted">За выбранный день совместный отчёт уже отправлен.</p>}
      <Button disabled={busy || !canSubmit}><CheckCircle2 size={17} />Отправить отчёт</Button>
    </form>
  </Modal>
}
