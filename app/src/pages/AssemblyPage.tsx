import { byPriority } from '@/domain/priority'
import { PriorityField } from '@/ui/PriorityField'
import { displayLot } from '@/ui/lotLabel'
import { assemblyParticipantNames } from '@/domain/assemblyReports'
import { canReportAssembly } from '@/ui/assemblyReportAvailability'
import { useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle, ClipboardCheck, Minus, Plus, X } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useAppData } from '@/hooks/useAppData'
import { formatDateRu, formatDateTimeRu, isIsoDate } from '@/domain/dateFormat'
import { groupAssemblyTasks } from '@/domain/assemblyGroups'
import * as Popover from '@radix-ui/react-popover'
import { serverMode } from '@/persistence/remote'
import { groupCompositions, matchesCompositionSearch } from '@/domain/compositionGroups'
import { workshopToday } from '@/domain/workshopDay'
import { deleteComposition, cancelAssemblyTask, confirmAssemblyPlan, createAssemblyPlan, updateAssemblyTask, warnAdmin } from '@/persistence/actions'
import { allocateStock, compositionCapacity, describeShortage, describeStockMatch, formatNumber, matchDemands, taskDemands } from '@/domain/calculations'
import { assemblyStock, stockConflicts, isMoySkladSnapshotOverdue, moySkladStockSnapshotState } from '@/domain/moySkladAssemblyStock'
import { compositionKindLabel, moySkladSetName } from '@/domain/compositions'
import { purposeName } from '@/domain/purposes'
import { previewAssemblyReservation, reportedExpected } from '@/domain/expectedOutput'
import { QuickViewLink } from '@/ui/QuickViewLink'
import { AssemblyGroupList } from '@/ui/AssemblyGroupList'
import type { AssemblyTask, ImportedComposition, ManualComposition, PurposeDefinition } from '@/domain/types'
import { useAdmin } from '@/ui/AdminContext'
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Tabs, Textarea } from '@/ui/components'
import { DateField } from '@/ui/DateField'

import { AssemblyReportDialog } from '@/ui/AssemblyReportDialog'
import { ShiftCorrectionDialog, type ShiftCorrection } from '@/ui/ShiftCorrectionDialog'

type Composition = ImportedComposition | ManualComposition
type EditInput = { compositionId: string; quantity: number; priority: number; jointAssembly: boolean; comment: string; date: string }
const draftKey = 'assembly-cart-v1-' + (serverMode() ? 'server' : 'local')
interface DraftItem { priority?: number; id: string; comment?: string; jointAssembly?: boolean }
const statusLabels = { draft: 'Черновик', pending: 'Ожидает подтверждения', confirmed: 'Подтверждено', partial: 'Выполнено частично', completed: 'Выполнено', transferred: 'Перенесено', cancelled: 'Отменено' }
const reportable = ['confirmed', 'partial', 'transferred']
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Ошибка операции'
const isSix = (kind: string) => kind === 'x6' || kind === 'mega6'
const isPlanQuantity = (quantity: number) => Number.isSafeInteger(quantity) && quantity > 0
const shortageLabel = (available: number, requested: number) => `Доступно ${formatNumber(available)} из ${formatNumber(requested)} наборов`
const lotNames = (task: AssemblyTask) => task.compositionSnapshot.map((item) => displayLot(item.country, item.coffeeName)).join(' · ')

function readCart(): { items: DraftItem[]; quantities: Record<string, string> } {
  try {
    const cart = JSON.parse(localStorage.getItem(draftKey) ?? 'null')
    if (Array.isArray(cart?.items) && cart.items.every((item: DraftItem) => typeof item?.id === 'string') && cart.quantities) return cart
  } catch { /* Хранилище может быть недоступно. */ }
  return { items: [], quantities: {} }
}

export default function AssemblyPage() {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const { hash, state } = useLocation()
  const navigate = useNavigate()
  const [tab, setTab] = useState<'tasks' | 'plan'>('tasks')
  const activeTab = !unlocked || hash.startsWith('#task-') ? 'tasks' : hash.startsWith('#plan-') ? 'plan' : tab
  const [cart] = useState(readCart)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState(cart.items)
  const [editingPlanId, setEditingPlanId] = useState<string>()
  const [quantities, setQuantities] = useState(cart.quantities)
  useEffect(() => {
    if (!unlocked || editingPlanId) return
    try {
      if (!items.length) localStorage.removeItem(draftKey)
      else localStorage.setItem(draftKey, JSON.stringify({
        items, quantities: Object.fromEntries(items.map(({ id }) => [id, quantities[id] ?? '1'])),
      }))
    } catch { toast.error('Не удалось сохранить черновик в браузере') }
  }, [items, quantities, editingPlanId, unlocked])
  const [approval, setApproval] = useState<{ planId: string; preview: ReturnType<typeof previewAssemblyReservation> }>()
  const [toDelete, setToDelete] = useState<Composition>()
  const [busy, setBusy] = useState(false)
  const [reportTask, setReportTask] = useState<AssemblyTask>()
  const [warningTask, setWarningTask] = useState<AssemblyTask>()
  const [warningText, setWarningText] = useState('')
  const [cancelTask, setCancelTask] = useState<AssemblyTask>()
  const [cancelReason, setCancelReason] = useState('')
  const [correction, setCorrection] = useState<ShiftCorrection>()
  const [editTask, setEditTask] = useState<AssemblyTask>()
  const [editForm, setEditForm] = useState<{ compositionId: string; quantity: string; priority: number; jointAssembly: boolean; comment: string; date: string }>()
  const [editApproval, setEditApproval] = useState<{ taskId: string; input: EditInput; preview: ReturnType<typeof previewAssemblyReservation> }>()
  const [editError, setEditError] = useState('')

  const conflicts = stockConflicts(data)
  const inventory = assemblyStock(data, conflicts)
  const stockSnapshotState = moySkladStockSnapshotState(data.settings)
  const stockFetchedAt = data.settings.moySkladSkuSnapshot?.fetchedAt
  const stockSources = data.settings.moySkladSources ? Object.values(data.settings.moySkladSources) : []
  const stockNotice = stockSnapshotState === 'stale'
    ? 'Остатки Моего склада не обновлены после изменения источников — обновите их в «Админка → МойСклад». Пока доступность считается только по локальному стоку.'
    : stockSnapshotState === 'missing' && stockSources.some((source) => source.groups.length > 0 && source.storeIds.length > 0)
      ? 'Остатки Моего склада ещё не загружены — обновите их в «Админка → МойСклад». Пока доступность считается только по локальному стоку.'
      : stockSnapshotState === 'ok' && stockFetchedAt && isMoySkladSnapshotOverdue(stockFetchedAt)
        ? `Остатки МоегоСклада давно не обновлялись. Последний успешный снимок — ${formatDateTimeRu(stockFetchedAt)} МСК. Проверьте остатки перед подтверждением плана.`
        : undefined
  const today = workshopToday()
  const loading = data.loading
  useEffect(() => {
    if (!loading && hash) document.getElementById(hash.slice(1))?.focus()
  }, [hash, loading, activeTab, unlocked])
  useEffect(() => {
    if (loading || !state?.editTask) return
    const task = data.assemblyTasks.find(({ id }) => hash === `#task-${id}`)
    if (unlocked && task && !['completed', 'cancelled'].includes(task.status)) openEditTask(task)
    void navigate({ hash }, { replace: true, state: null })
  }, [loading, state, data.assemblyTasks, hash, unlocked, navigate])
  const switchTab = (next: 'tasks' | 'plan') => {
    setTab(next)
    if (hash) void navigate('/assembly', { replace: true })
  }
  const allCompositions: Composition[] = [...data.importedCompositions, ...data.manualCompositions]
  const compositions = allCompositions.filter((item) => item.enabled)
  const visible = compositions.filter(item => matchesCompositionSearch({
    ...item, name: item.name + ' ' + compositionKindLabel(item.kind, data.settings),
  }, query))
  const availableGroups = groupCompositions(visible, data.settings.purposes)
  const plan = items.flatMap(item => {
    const composition = compositions.find(entry => entry.id === item.id)
    return composition ? [{ ...item, composition }] : []
  })
  const planEntries = plan.map(({ composition, comment, priority, jointAssembly }) => ({
    composition, comment, priority, jointAssembly, quantity: Number(quantities[composition.id] ?? 1),
  }))
  const canSavePlan = planEntries.length > 0 && planEntries.every(({ quantity }) => isPlanQuantity(quantity))
  // Черновики плана (pending/draft) живут во вкладке «План», а «Задания» —
  // только подтверждённые и завершённые работы. Отменённые видит только админ.
  const visibleTasks = data.assemblyTasks.filter(({ status }) => !['pending', 'draft'].includes(status) && (unlocked || status !== 'cancelled'))
    .sort((a, b) => byPriority(a, b) || b.createdAt.localeCompare(a.createdAt))
  const groupedTasks = groupAssemblyTasks(visibleTasks, { compositions: allCompositions, purposes: data.settings.purposes })

  async function submit(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try { await action() } catch (error) { toast.error(errorText(error)) } finally { setBusy(false) }
  }

  function savePlan() {
    if (!unlocked || !canSavePlan) return
    void submit(async () => {
      await createAssemblyPlan(planEntries, undefined, false, editingPlanId)
      toast.success('Черновик дневного плана сохранён')
      resetEditor()
    })
  }

  function resetEditor() {
    const restored = editingPlanId ? readCart() : { items: [], quantities: {} }
    setItems(restored.items)
    setQuantities(restored.quantities)
    setEditingPlanId(undefined)
  }

  function editPlan(planId: string, pendingTasks: AssemblyTask[]) {
    const entries = pendingTasks.flatMap((task) => {
      const composition = compositions.find(({ id }) => id === task.compositionId)
      if (!composition) return []
      return [{ composition, quantity: task.plannedQuantity, comment: task.comment, priority: task.priority, jointAssembly: task.jointAssembly }]
    })
    setItems(entries.map(({ composition, comment, priority, jointAssembly }) => ({ id: composition.id, comment, priority, jointAssembly })))
    setQuantities(Object.fromEntries(entries.map(({ composition, quantity }) => [composition.id, String(quantity)])))
    setEditingPlanId(planId)
    if (entries.length !== pendingTasks.length) toast.info('Устаревшие составы исключены. Добавьте актуальные составы в план.')
  }

  function reserve(planId: string, approvalKey?: string, expectedApproval?: string) {
    if (!unlocked) return
    void submit(async () => {
      setApproval(undefined)
      await confirmAssemblyPlan(planId, approvalKey, expectedApproval)
      if (editingPlanId === planId) resetEditor()
      toast.success('Резерв подтверждён')
      switchTab('tasks')
    })
  }

  function openEditTask(task: AssemblyTask) {
    setEditError('')
    setEditTask(task)
    setEditForm({ priority: task.priority ?? 5, compositionId: task.compositionId, quantity: String(task.plannedQuantity), jointAssembly: Boolean(task.jointAssembly), comment: task.comment ?? '', date: task.productionDate })
  }

  function buildEditPreview(task: AssemblyTask, input: EditInput) {
    const composition = compositions.find(({ id }) => id === input.compositionId)
    if (!composition) return { error: 'Состав отключён или недоступен. Выберите актуальный состав.' }
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) return { error: 'Количество наборов должно быть целым положительным числом.' }
    const hasReports = task.completedQuantity > 0 || data.assemblyReports.some((report) => report.taskId === task.id)
    if (hasReports && input.quantity < task.completedQuantity) return { error: `Количество не может быть меньше уже собранного: собрано ${task.completedQuantity} шт.` }
    const date = input.date
    const name = moySkladSetName(composition, data.settings.moySkladCatalog) ?? composition.name
    const base: AssemblyTask = {
      ...task, compositionId: composition.id, compositionKind: composition.kind, compositionSnapshot: composition.items,
      moySkladProductId: composition.moySkladProductId, name, jointAssembly: input.jointAssembly,
      comment: input.comment.trim() || undefined, productionDate: date,
    }
    let target: AssemblyTask | undefined
    if (hasReports) {
      const structural = composition.id !== task.compositionId || input.quantity !== task.plannedQuantity || input.jointAssembly !== Boolean(task.jointAssembly)
      if (!structural) return { inplace: true as const }
      const remainder = input.quantity - task.completedQuantity
      if (remainder > 0) target = { ...base, plannedQuantity: remainder, completedQuantity: 0, status: 'confirmed', createdAt: new Date().toISOString() }
    } else {
      target = { ...base, status: 'confirmed', plannedQuantity: input.quantity, completedQuantity: 0 }
    }
    if (!target) return { closeOnly: true as const }
    // Симулируем освобождение резервов этого задания, чтобы проверить новый вариант до сохранения.
    const freed = new Map<string, number>()
    for (const reservation of data.reservations.filter((row) => row.assemblyTaskId === task.id && row.status === 'active')) {
      freed.set(reservation.inventoryLotId, (freed.get(reservation.inventoryLotId) ?? 0) + (reservation.quantity - reservation.consumedQuantity))
    }
    const previewInventory = inventory.map((lot) => freed.has(lot.id) ? { ...lot, reserved: Math.max(0, lot.reserved - (freed.get(lot.id) ?? 0)) } : lot)
    const previewData = { ...data, inventory: previewInventory, expectedReservations: data.expectedReservations.map(row =>
      row.assemblyTaskId === task.id ? { ...row, quantity: reportedExpected(row) } : row) }
    return { target, preview: previewAssemblyReservation([target], previewData, date, today) }
  }

  async function saveEdit(input: EditInput, approval?: { moves?: string; expected?: string }) {
    if (!editTask || busy) return
    setBusy(true)
    setEditError('')
    try {
      await updateAssemblyTask(editTask.id, input, approval ?? {})
      toast.success('Задание обновлено')
      setEditApproval(undefined)
      setEditTask(undefined)
      setEditForm(undefined)
    } catch (error) {
      const message = errorText(error)
      setEditError(message)
      toast.error(message)
    } finally { setBusy(false) }
  }

  function submitEdit(event: FormEvent) {
    event.preventDefault()
    if (!editTask || !editForm || busy) return
    if (!isIsoDate(editForm.date)) {
      setEditError('Укажите корректную дату задания в формате дд.мм.гггг')
      return
    }
    const input: EditInput = { priority: editForm.priority, compositionId: editForm.compositionId, quantity: Number(editForm.quantity), jointAssembly: editForm.jointAssembly, comment: editForm.comment, date: editForm.date }
    if (editTask.status === 'pending' || (input.priority !== (editTask.priority ?? 5) &&
      input.quantity === editTask.plannedQuantity && input.compositionId === editTask.compositionId &&
      input.date === editTask.productionDate && input.jointAssembly === Boolean(editTask.jointAssembly) &&
      input.comment.trim() === (editTask.comment ?? ''))) { void saveEdit(input); return }
    const prepared = buildEditPreview(editTask, input)
    if ('error' in prepared) { setEditError(prepared.error ?? 'Не удалось проверить изменение'); return }
    if ('inplace' in prepared || 'closeOnly' in prepared) { void saveEdit(input); return }
    if (prepared.preview.shortages.length) { setEditError(prepared.preview.shortages.map(describeShortage).join(' ')); return }
    if (prepared.preview.physical.moves.length || prepared.preview.expected.length) {
      setEditApproval({ taskId: editTask.id, input, preview: prepared.preview })
      return
    }
    void saveEdit(input)
  }

  function onFormSubmit(event: FormEvent, action: () => Promise<void>) {
    event.preventDefault()
    void submit(action)
  }

  function renderTask(task: AssemblyTask) {
    const remaining = task.plannedQuantity - task.completedQuantity
    const expected = data.expectedReservations.filter(({ assemblyTaskId }) => assemblyTaskId === task.id)
    const reports = data.assemblyReports.filter((item) => item.taskId === task.id)
    const reportableTask = reportable.includes(task.status)
    const canReport = canReportAssembly(task, data)
    const future = task.productionDate > today
    const jointSubmitted = task.jointAssembly && reports.some(({ productionDate }) => productionDate === today)
    return <Card>
      <div id={`task-${task.id}`} tabIndex={-1} className="task-head">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap gap-2">
            <Badge tone={task.status === 'completed' ? 'success' : task.status === 'cancelled' ? 'neutral' : 'accent'}>{statusLabels[task.status]}</Badge>
            <Badge>Приоритет {task.priority ?? 5}</Badge>
            {task.jointAssembly && <Badge>Совместная сборка</Badge>}
            {expected.length > 0 && <Badge tone="warning">Под ожидаемый выпуск</Badge>}
          </div>
          <h4 className="card-title">{task.name}</h4>
          {task.compositionSnapshot.length > 0 && <p className="mt-1 text-sm text-muted">Лоты: {lotNames(task)}</p>}
          <p className="mt-1 text-sm text-muted">Дата сборки <time dateTime={task.productionDate}>{formatDateRu(task.productionDate)}</time></p>
        </div>
        <div className="flex min-w-0 flex-col items-start gap-2 sm:items-end">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span className="whitespace-nowrap"><span className="text-muted">План:</span> <strong className="shift-number font-semibold">{formatNumber(task.plannedQuantity)} наб.</strong></span>
            <span className="whitespace-nowrap"><span className="text-muted">Сделано:</span> <strong className="shift-number font-semibold">{formatNumber(task.completedQuantity)} наб.</strong></span>
            <span className="whitespace-nowrap">{task.status === 'cancelled' ? 'Отменено' : 'Осталось'} {formatNumber(remaining)} наб.</span>
          </div>
          {reportableTask && !future && <Button disabled={!canReport} onClick={() => setReportTask(task)}><ClipboardCheck size={17} aria-hidden="true" />Внести сборку</Button>}
        </div>
      </div>
      <div className="my-4 grid gap-2">
        {task.compositionSnapshot.map((item) => <div className="composition-item" key={item.id}><span>{displayLot(item.country, item.coffeeName)} <small className="text-muted">· {item.quantityPerSet} шт. в наборе</small></span><strong>{formatNumber(item.quantityPerSet * task.plannedQuantity)} шт.</strong></div>)}
        <div className="composition-item"><span>Всего пакетов по плану</span><strong>{formatNumber(task.compositionSnapshot.reduce((sum, item) => sum + item.quantityPerSet * task.plannedQuantity, 0))} шт.</strong></div>
      </div>
      {expected.length > 0 && <p className="mb-3 text-sm text-muted">Ожидается поступление {formatNumber(expected.reduce((sum, row) => sum + row.quantity, 0))} шт.</p>}
      {task.comment && <p className="my-3 text-sm">{task.comment}</p>}
      {reports.length > 0 && <details className="mb-3"><summary className="cursor-pointer text-sm">Отчётов {reports.length}</summary>
        <div className="mt-2 grid gap-2">{reports.map((report) => {
          const participants = assemblyParticipantNames(report, data.employees).join(', ')
          return <div key={report.id} className="detail-line text-sm"><div><strong>{participants || 'Нулевой факт'} · {report.quantity} наб.</strong>
            <p className="text-muted">{formatDateTimeRu(report.createdAt)}{report.recordedBy === 'administrator' && ' · Внёс администратор'}</p>
            {report.comment && <p className="text-muted">{report.comment}</p>}{report.correctionComment && <p className="text-muted">Исправлено с {report.previousQuantity}. {report.correctionComment}</p>}</div>
            {unlocked && participants && <Button variant="ghost" size="sm" onClick={() => setCorrection({ type: 'assembly', entry: report, task })}>Исправить отчёт</Button>}
          </div>
        })}</div>
      </details>}
      <div className="mt-4 flex flex-wrap gap-2">
        {reportableTask && <>
          <Button variant="secondary" onClick={() => { setWarningText(''); setWarningTask(task) }}><AlertTriangle size={17} aria-hidden="true" />Предупредить администратора</Button>
        </>}
        {unlocked && !['completed', 'cancelled'].includes(task.status) && <Button variant="secondary" onClick={() => openEditTask(task)}>Редактировать задание</Button>}
        {unlocked && !['completed', 'cancelled'].includes(task.status) && <Button variant="ghost" onClick={() => { setCancelReason(''); setCancelTask(task) }}>Отменить остаток</Button>}
      </div>
      {unlocked && ['completed', 'cancelled'].includes(task.status) && <p className="mt-2 text-sm text-muted">Завершённое или отменённое задание не редактируется. Для нового количества создайте задание в плане сборки: <button type="button" className="underline" onClick={() => switchTab('plan')}>перейти к плану</button>.</p>}
      {reportableTask && future && <p className="mt-2 text-sm text-muted">Отчёт будет доступен {formatDateRu(task.productionDate)}.</p>}
      {reportableTask && !future && !canReport && <p className="mt-2 text-sm text-muted">{jointSubmitted ? 'Совместный отчёт за эту смену уже отправлен.' : task.jointAssembly ? 'Для совместного отчёта нужны два активных сотрудника.' : 'Для отчёта требуется активный сотрудник.'}</p>}
    </Card>
  }

  return <>
    <PageHeader title="Сборка" description="Расчёт наборов, дневной план и задания участку" />
    {unlocked && <Tabs className="mb-5" label="Раздел сборки">
      <button type="button" aria-pressed={activeTab === 'tasks'} onClick={() => switchTab('tasks')}>Задания</button>
      <button type="button" aria-pressed={activeTab === 'plan'} onClick={() => switchTab('plan')}>План</button>
    </Tabs>}
    {activeTab === 'plan' && unlocked && <>
      <section>
        <div className="section-title"><h2>Доступные составы</h2><span>{visible.length}</span></div>
        <div className="mb-3 flex flex-wrap gap-2">
          <div className="min-w-0 flex-auto">
            <Input type="search" aria-label="Поиск по всем составам" placeholder="Набор, вид или лот" value={query} onChange={event => setQuery(event.target.value)} />
          </div>
          <Popover.Root>
            <Popover.Trigger asChild><Button variant="secondary">Корзина ({plan.length})</Button></Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={8} collisionPadding={12} aria-label="Корзина плана" className="surface z-50 max-h-[min(60vh,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-24px)] overflow-auto">
                <h3 className="card-title">В плане · {plan.length}</h3>
                {!plan.length && <p className="mt-2 text-sm text-muted">Добавьте наборы из списка</p>}
                {planEntries.map(({ composition, quantity }) => <div key={composition.id} className="detail-line">
                  <span>{composition.name} · {isPlanQuantity(quantity) ? formatNumber(quantity) + ' наб.' : 'Укажите количество'}</span>
                  <Button size="sm" variant="ghost" aria-label={`Убрать ${composition.name}`} onClick={() => setItems(current => current.filter(item => item.id !== composition.id))}><Minus aria-hidden="true" size={17} /></Button>
                </div>)}
                {!!plan.length && <Popover.Close asChild><Button className="mt-2" onClick={() => requestAnimationFrame(() => document.getElementById('daily-plan')?.focus())}>К оформлению</Button></Popover.Close>}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
        {!!compositions.length && !visible.length && <Empty title="Ничего не найдено" text="Измените запрос." />}
        {Array.from(conflicts, ([id, message]) => <p key={id} role="status" className="notice my-3">{message}</p>)}
        {stockNotice && <p className="notice my-3" role="status">{stockNotice}{' '}<Link to="/admin?section=moysklad" className="underline">Открыть МойСклад</Link></p>}
        {!compositions.length ? <Empty title="Нет активных составов" text="Создайте или включите состав в одноимённом разделе." /> :
          <div className="grid gap-6">{availableGroups.map((group) => <section key={group.kind} className="grid gap-3" aria-labelledby={`available-group-${group.kind}`}>
            <h3 id={`available-group-${group.kind}`} className="m-0 text-lg font-bold leading-tight tracking-tight">{group.label} · {group.items.length}</h3>
            <div className={isSix(group.kind) ? 'card-grid six-grid' : 'card-grid'}>{group.items.map((composition) => {
              const selected = plan.some((entry) => entry.composition.id === composition.id)
              const needsProduct = !composition.isDemo && !moySkladSetName(composition, data.settings.moySkladCatalog)
              const otherDemands = planEntries.filter((entry) => entry.composition.id !== composition.id && isPlanQuantity(entry.quantity))
                .flatMap((entry) => matchDemands(entry.composition.items, entry.quantity, entry.composition.kind))
              const six = isSix(composition.kind)
              const physical = six ? undefined : compositionCapacity(composition.items, inventory.map((lot) => ({ ...lot, reserved: 0 })))
              const capacity = compositionCapacity(composition.items, inventory, otherDemands, composition.kind)
              const rawQuantity = quantities[composition.id] ?? '1'
              const quantity = Number(rawQuantity)
              const validQuantity = isPlanQuantity(quantity)
              const short = validQuantity && quantity > capacity.maximum
              const requested = validQuantity && !short ? allocateStock([...otherDemands, ...matchDemands(composition.items, quantity, composition.kind)], inventory) : undefined
              return <Card key={composition.id} className="plan-card flex flex-col">
                {six ? <>
                  <button className="icon-button absolute right-0 top-0" aria-label={`Удалить состав ${composition.name}`} onClick={() => setToDelete(composition)}><X size={16} /></button>
                  <h4 className="card-title pr-9">{composition.name}</h4>
                  <p className="my-1 text-sm text-muted">Доступно наборов · <strong>{formatNumber(capacity.maximum)}</strong></p>
                </> : physical && <>
                  <p className="eyebrow">{compositionKindLabel(composition.kind, data.settings)}</p>
                  <h4 className="card-title">{composition.name}</h4>
                  <div className="my-2 flex flex-wrap items-end justify-between gap-2">
                    <div><strong className="text-xl">{formatNumber(capacity.maximum)}</strong>{' '}<span className="text-sm text-muted">наборов доступно</span>
                      <p className="text-sm text-muted">{capacity.maximum === physical.maximum ? 'По физическому остатку' : `По физическому остатку ${formatNumber(physical.maximum)}`}</p></div>
                  </div>
                  <ul className="mb-2 grid gap-1 text-sm">{capacity.matches.map((match) =>
                    <li key={match.item.id} className={match.matched && match.available > 0 ? 'text-muted' : 'text-danger'}>{displayLot(match.item.country, match.item.coffeeName)}<small className="block text-xs">{match.item.quantityPerSet} шт. в наборе · {describeStockMatch(match)}</small></li>)}</ul>
                </>}
                {requested?.moves.length && !requested.shortages.length ? <p className="mb-2 text-sm text-muted">Понадобится подтверждение использования другого назначения.</p> : null}
                <div className="mt-auto grid gap-2">
                  {!six && capacity.limiting && <div className="rounded-md bg-muted px-2 py-1 text-xs"><strong className="block">Ограничивает</strong>{displayLot(capacity.limiting.item.country, capacity.limiting.item.coffeeName)}</div>}
                  {needsProduct && <Link className="inline-block text-sm underline" to={`/compositions?composition=${encodeURIComponent(composition.id)}`}>Привязать готовый набор в МоёмСкладе</Link>}
                  <div className="grid grid-cols-2 items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <Field label="Наборов">
                        <Input aria-label={`Количество ${composition.name}`} aria-invalid={!validQuantity} type="number" min="1" step="1" value={rawQuantity} onChange={(event) => {
                          const value = event.target.value
                          setQuantities((current) => ({ ...current, [composition.id]: value }))
                        }} />
                      </Field>
                    </div>
                    <Button aria-label={selected ? 'Убрать' : 'В план'} variant="secondary" disabled={!selected && (!validQuantity || needsProduct)} onClick={() => setItems((current) => selected
                      ? current.filter((entry) => entry.id !== composition.id)
                      : [...current, { id: composition.id }])}>
                      {selected ? <Minus size={17} aria-hidden="true" /> : <Plus size={17} aria-hidden="true" />}
                      {selected ? 'Убрать' : 'В план'}
                    </Button>
                  </div>
                  <div className={six ? 'text-xs text-danger' : 'min-h-5 text-xs text-danger'}>
                    <div role="status" className="empty:hidden">
                      {!validQuantity ? 'Введите целое положительное количество' : short && six ? 'Не хватает дрипов для сборки' : short ? shortageLabel(capacity.maximum, quantity) : null}
                    </div>
                  </div>
                </div>
              </Card>
            })}</div>
          </section>)}</div>}
      </section>
      {(plan.length > 0 || editingPlanId) && <Card className="my-5">
        <h2 id="daily-plan" tabIndex={-1} className="card-title">{editingPlanId ? 'Пересчёт дневного плана' : 'Дневной план'}</h2>
        {planEntries.map(({ composition, quantity, comment: text, priority, jointAssembly }) => <div className="my-3 grid gap-2" key={composition.id}>
          <div className="detail-line"><strong>{composition.name} · {isPlanQuantity(quantity) ? `${formatNumber(quantity)} наб.` : 'Укажите количество'}</strong><Button variant="ghost" size="sm" onClick={() => setItems((current) => current.filter((entry) => entry.id !== composition.id))}>Убрать</Button></div>
          <label className="check-filter min-h-9">
            <input type="checkbox" checked={Boolean(jointAssembly)} onChange={(event) => {
              const checked = event.target.checked
              setItems((current) => current.map((entry) => entry.id === composition.id ? { ...entry, jointAssembly: checked } : entry))
            }} />
            Совместная сборка
          </label>
          <PriorityField label={`Приоритет «${composition.name}»`} value={priority} onChange={value => setItems(current => current.map(entry => entry.id === composition.id ? { ...entry, priority: value } : entry))} />
          <Field label={`Комментарий к заданию «${composition.name}»`}><Input value={text ?? ''} onChange={(event) => setItems((current) => current.map((entry) => entry.id === composition.id ? { ...entry, comment: event.target.value } : entry))} /></Field>
        </div>)}
        <div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={resetEditor}>{editingPlanId ? 'Отменить изменения' : 'Очистить'}</Button><Button disabled={busy || !canSavePlan} onClick={savePlan}>{editingPlanId ? 'Сохранить пересчёт' : 'Сформировать план'}</Button></div>
      </Card>}
      {data.assemblyPlans.filter(({ id, status }) => status === 'draft' && id !== editingPlanId).map((item) => {
        const planTasks = data.assemblyTasks.filter(({ planId }) => planId === item.id)
          .sort((a, b) => byPriority(a, b) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        const pendingTasks = planTasks.filter(({ status }) => status === 'pending')
        if (!pendingTasks.length) return null
        const demands = taskDemands(pendingTasks)
        const preview = previewAssemblyReservation(pendingTasks, { ...data, inventory }, item.date, today)
        const groupedPlan = groupAssemblyTasks(planTasks, { compositions: allCompositions, purposes: data.settings.purposes })
        const renderDraftTask = (task: AssemblyTask) => {
          const remaining = task.plannedQuantity - task.completedQuantity
          const cancelled = task.status === 'cancelled'
          const maximum = preview.physical.shortages.length && task.status === 'pending'
            ? compositionCapacity(task.compositionSnapshot, inventory, demands.filter(({ taskId }) => taskId !== task.id), task.compositionKind).maximum
            : task.plannedQuantity
          return <div className="detail-line flex-wrap text-sm">
            <div className="min-w-0">
              <Badge>Приоритет {task.priority ?? 5}</Badge><strong>{task.name}{task.jointAssembly && !cancelled ? ' · Совместная сборка' : ''}</strong>
              {task.compositionSnapshot.length > 0 && <p className="text-muted">Лоты: {lotNames(task)}</p>}
              {task.comment && <p className="text-muted">{task.comment}</p>}
              {!cancelled && maximum < task.plannedQuantity && <p className="text-danger">{shortageLabel(maximum, task.plannedQuantity)}</p>}
            </div>
            <div className="grid shrink-0 gap-0.5 text-right">
              <span className="whitespace-nowrap"><span className="text-muted">План:</span> {formatNumber(task.plannedQuantity)} наб.</span>
              <span className="whitespace-nowrap"><span className="text-muted">Сделано:</span> {formatNumber(task.completedQuantity)} наб.</span>
              <span className="whitespace-nowrap">{cancelled ? 'Отменено' : 'Осталось'} {formatNumber(remaining)} наб.</span>
            </div>
            {!cancelled && task.status === 'pending' && <div className="flex w-full flex-wrap gap-2">
              <Button variant="secondary" size="sm" aria-label={`Редактировать задание «${task.name}»`} onClick={() => openEditTask(task)}>Редактировать</Button>
              <Button variant="ghost" size="sm" aria-label={`Отменить задание «${task.name}»`} onClick={() => { setCancelReason(''); setCancelTask(task) }}>Отменить</Button>
            </div>}
          </div>
        }
        return <div key={item.id} className="my-4" id={`plan-${item.id}`} tabIndex={-1}><Card>
          <h2 className="card-title">План на {formatDateRu(item.date)}</h2>
          <div className="my-4"><AssemblyGroupList groups={groupedPlan.groups} cancelled={groupedPlan.cancelled} itemKey={(task) => task.id} renderItem={renderDraftTask} /></div>
          {preview.shortages.map((issue, index) => <p key={index} className="mb-2 text-sm text-danger">{describeShortage(issue)}</p>)}
          {preview.expected.length > 0 && <ExpectedCoverage preview={preview} purposes={data.settings.purposes} />}
          {!preview.shortages.length && preview.physical.moves.length > 0 && <p className="notice my-3">Для запуска требуется подтвердить перенос остатков другого назначения.</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => editPlan(item.id, pendingTasks)}>Пересчитать план</Button>
            <Button disabled={busy || preview.shortages.length > 0} onClick={() => {
              if (preview.physical.moves.length || preview.expected.length) setApproval({ planId: item.id, preview })
              else reserve(item.id)
            }}>{preview.expected.length ? 'Согласовать резерв под выпуск' : 'Подтвердить резерв'}</Button>
          </div>
        </Card></div>
      })}
    </>}
    {activeTab === 'tasks' && <section>
      <div className="section-title"><h2>Задания участка</h2><span>{groupedTasks.activeCount}</span></div>
      {!visibleTasks.length ? <Empty title="Заданий пока нет" text="Подтверждённый план сборки появится здесь." /> :
        <AssemblyGroupList groups={groupedTasks.groups} cancelled={groupedTasks.cancelled} itemKey={(task) => task.id} renderItem={renderTask} />}
    </section>}
    {toDelete && unlocked && <Modal title="Удалить состав?" onClose={() => { if (!busy) setToDelete(undefined) }}>
      <p>«{toDelete.name}» исчезнет из составов и корзины. Остатки на складе, подтверждённые задания и история сохранятся.</p>
      <div className="modal-actions mt-4">
        <Button variant="secondary" disabled={busy} onClick={() => setToDelete(undefined)}>Отмена</Button>
        <Button variant="danger" disabled={busy} onClick={() => submit(async () => {
          await deleteComposition(toDelete.id, 'sheetConnectionId' in toDelete)
          setItems(current => current.filter(entry => entry.id !== toDelete.id))
          setToDelete(undefined)
          toast.success('Состав удалён')
        })}>Удалить состав</Button>
      </div>
    </Modal>}
    {approval && unlocked && <Modal title={approval.preview.expected.length ? 'Согласовать резерв под ожидаемый выпуск' : 'Согласовать переназначение'} onClose={() => setApproval(undefined)}>
      {approval.preview.expected.length > 0 && <ExpectedCoverage preview={approval.preview} purposes={data.settings.purposes} />}
      {approval.preview.physical.moves.length > 0 && <>
        <h3 className="mb-2 font-semibold">Переназначение фактического стока</h3>
        <ul className="mb-4 grid gap-2">{approval.preview.physical.moves.map(({ demand, lot, quantity }, index) => <li className="detail-line" key={index}><span>{displayLot(lot.country, lot.coffeeName)}<br /><small>{purposeName(data.settings.purposes, lot.purpose)} → {demand.purpose ? purposeName(data.settings.purposes, demand.purpose) : ''}</small></span><strong>{formatNumber(quantity)} шт.</strong></li>)}</ul>
      </>}
      <Button disabled={busy} onClick={() => reserve(approval.planId, approval.preview.physical.approvalKey, approval.preview.approvalKey)}>
        {approval.preview.expected.length
          ? (approval.preview.physical.moves.length ? 'Подтвердить резерв под выпуск и переназначение' : 'Подтвердить резерв под ожидаемый выпуск')
          : 'Подтвердить переназначение и резерв'}
      </Button>
    </Modal>}
    {reportTask && <AssemblyReportDialog task={data.assemblyTasks.find(({ id }) => id === reportTask.id) ?? reportTask} onClose={() => setReportTask(undefined)} />}
    {warningTask && <Modal title="Предупредить администратора" onClose={() => setWarningTask(undefined)}>
      <form className="grid gap-4" onSubmit={(event) => onFormSubmit(event, async () => {
        await warnAdmin(warningTask.id, warningText)
        toast.success('Предупреждение передано')
        setWarningTask(undefined)
      })}><Field label="Что случилось?"><Textarea autoFocus required value={warningText} onChange={(event) => setWarningText(event.target.value)} placeholder="Опишите проблему или брак" /></Field><Button disabled={busy}>Отправить предупреждение</Button></form>
    </Modal>}
    {cancelTask && unlocked && <Modal title="Отмена остатка задания" onClose={() => setCancelTask(undefined)}>
      <form className="grid gap-4" onSubmit={(event) => onFormSubmit(event, async () => {
        await cancelAssemblyTask(cancelTask.id, cancelReason)
        toast.success('Остаток отменён, резерв освобождён')
        setCancelTask(undefined)
      })}><div className="notice">Отчёты останутся в истории. Неиспользованный резерв будет освобождён.</div><Field label="Причина"><Textarea required value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} /></Field><Button variant="danger" disabled={busy}>Подтвердить отмену</Button></form>
    </Modal>}
    {editTask && editForm && unlocked && <Modal title="Редактировать задание" onClose={() => { if (!busy) { setEditTask(undefined); setEditForm(undefined); setEditError('') } }}>
      <form className="grid gap-4" onSubmit={submitEdit}>
        {editTask.completedQuantity > 0 && <p className="notice">По заданию уже есть отчёты. Если изменить состав, количество или совместную сборку, остаток будет закрыт, а на несобранное количество создастся новое задание. Прошлые отчёты сохранятся.</p>}
        {editTask.status === 'pending' ? <p className="text-sm text-muted">Задание ещё в черновике плана: резерв не создаётся, дата общая для черновика.</p>
          : editTask.completedQuantity === 0 && <p className="notice">Если изменить только приоритет, резерв сохранится. При других изменениях резерв будет проверен заново по актуальному стоку.</p>}
        <Field label="Состав"><select className="field-control" value={editForm.compositionId} onChange={(event) => setEditForm({ ...editForm, compositionId: event.target.value })}>
          {!compositions.some(({ id }) => id === editForm.compositionId) && <option value={editForm.compositionId}>{editTask.name} · недоступен</option>}
          {compositions.map((composition) => <option key={composition.id} value={composition.id}>{composition.name} · {compositionKindLabel(composition.kind, data.settings)}</option>)}
        </select></Field>
        <div className="form-grid">
          <Field label="Количество наборов"><Input type="number" min={Math.max(1, editTask.completedQuantity)} step="1" required value={editForm.quantity} onChange={(event) => setEditForm({ ...editForm, quantity: event.target.value })} /></Field>
          <DateField label="Дата задания" required value={editForm.date} onChange={(date) => setEditForm((current) => current ? { ...current, date } : current)} />
        </div>
        <label className="check-filter min-h-9"><input type="checkbox" checked={editForm.jointAssembly} onChange={(event) => setEditForm({ ...editForm, jointAssembly: event.target.checked })} />Совместная сборка</label>
        <PriorityField value={editForm.priority} onChange={priority => setEditForm({ ...editForm, priority })} />
        <Field label="Комментарий"><Textarea value={editForm.comment} onChange={(event) => setEditForm({ ...editForm, comment: event.target.value })} /></Field>
        {editError && <p className="text-sm text-danger" role="alert">{editError}</p>}
        <div className="modal-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => { setEditTask(undefined); setEditForm(undefined); setEditError('') }}>Отмена</Button>
          <Button disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить задание'}</Button>
        </div>
      </form>
    </Modal>}
    {editApproval && unlocked && <Modal title="Согласовать изменение задания" onClose={() => { if (!busy) setEditApproval(undefined) }}>
      {editApproval.preview.expected.length > 0 && <ExpectedCoverage preview={editApproval.preview} purposes={data.settings.purposes} />}
      {editApproval.preview.physical.moves.length > 0 && <>
        <h3 className="mb-2 font-semibold">Переназначение фактического стока</h3>
        <ul className="mb-4 grid gap-2">{editApproval.preview.physical.moves.map(({ demand, lot, quantity }, index) => <li className="detail-line" key={index}><span>{displayLot(lot.country, lot.coffeeName)}<br /><small>{purposeName(data.settings.purposes, lot.purpose)} → {demand.purpose ? purposeName(data.settings.purposes, demand.purpose) : ''}</small></span><strong>{formatNumber(quantity)} шт.</strong></li>)}</ul>
      </>}
      {editError && <p className="text-sm text-danger" role="alert">{editError}</p>}
      <div className="modal-actions">
        <Button variant="ghost" disabled={busy} onClick={() => setEditApproval(undefined)}>Отмена</Button>
        <Button disabled={busy} onClick={() => void saveEdit(editApproval.input, { moves: editApproval.preview.physical.approvalKey, expected: editApproval.preview.approvalKey })}>{editApproval.preview.expected.length ? 'Подтвердить резерв под выпуск' : 'Подтвердить переназначение'}</Button>
      </div>
    </Modal>}
    {correction && unlocked && <ShiftCorrectionDialog edit={correction} employees={data.employees} onClose={() => setCorrection(undefined)} />}
  </>
}

function ExpectedCoverage({ preview, purposes }: { preview: ReturnType<typeof previewAssemblyReservation>; purposes: readonly PurposeDefinition[] }) {
  return <div className="notice my-3">
    <h4 className="font-semibold">Покрытие сегодняшним выпуском</h4>
    <ul className="grid gap-2">
      {preview.expected.map(({ demand, lot, quantity }) => <li className="detail-line" key={JSON.stringify([demand.taskId, demand.item.id, lot.id])}>
        <div>
          <p>{demand.name} · не хватает {formatNumber(quantity)} шт.</p>
          <QuickViewLink className="underline" to={`/today?production=1&task=${encodeURIComponent(lot.productionTaskId)}`}>{displayLot(lot.country, lot.coffeeName)} · {purposeName(purposes, lot.purpose)}</QuickViewLink>
        </div>
      </li>)}
    </ul>
  </div>
}
