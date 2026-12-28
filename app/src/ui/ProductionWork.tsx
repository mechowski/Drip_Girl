import { byPriority } from '@/domain/priority'
import { displayLot } from '@/ui/lotLabel'
import { useState } from 'react'
import { Check, PackageCheck, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { format, parseISO } from 'date-fns'
import { workshopToday } from '@/domain/workshopDay'
import { useAppData } from '@/hooks/useAppData'
import { useAdmin } from '@/ui/AdminContext'
import { approveSchedule, markBU } from '@/persistence/actions'
import { coffeeDiscrepancy, formatNumber, isPrivateLabel, kilograms, matchesTaskAllocation, remainingCoffee } from '@/domain/calculations'
import { purposeName } from '@/domain/purposes'
import { hasLotCatalog } from '@/domain/moySkladSources'
import { serverMode } from '@/persistence/remote'
import type { LotAllocation, ProductionTask } from '@/domain/types'
import { Badge, Button, Empty, Tabs } from '@/ui/components'
import { LotCard } from '@/ui/LotCard'
import { ProductionReceiptNotice, ProductionTaskDialog, type ProductionDialogMode, type ProductionReceipt } from '@/ui/ProductionTaskDialog'
import { QuickViewLink } from '@/ui/QuickViewLink'
import { groupForTask } from '@/ui/productionGroup'

// Карточка задачи производства с прежними действиями: подтвердить дату,
// отметить Б/у, внести выпуск, списать остаток, открыть подробности и историю.
// Используется и в едином разделе «Лоты», и в окне производства на «Сегодня».
export function ProductionTaskCard({ task, lotAllocations, today, unlocked, onReceipt }: {
  task: ProductionTask
  lotAllocations: LotAllocation[]
  today: string
  unlocked: boolean
  onReceipt?: (receipt: ProductionReceipt) => void
}) {
  const data = useAppData()
  const [selection, setSelection] = useState<ProductionDialogMode>()
  const [result, setResult] = useState<ProductionReceipt>()
  const status = groupForTask(task, today)
  const showRelease = status === 'ready'
  const formatDef = data.settings.formats.find((item) => item.id === task.formatId)
  const allocations = lotAllocations.filter((item) => matchesTaskAllocation(task, item))
  const entries = data.productionEntries.filter((item) => item.taskId === task.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const remainder = formatDef ? remainingCoffee(task, formatDef, entries) : 0
  const discrepancy = formatDef ? coffeeDiscrepancy(task, formatDef, entries) : false
  const open = task.status === 'open'
  const responsible = data.employees.find((item) => item.id === task.responsibleId)
  const lastEntry = entries[0]
  const deductions = data.adjustments.filter((item) => item.entityType === 'production' && item.entityId === task.id)
  const purposes = [...new Set(allocations.map((item) => item.purpose))]
  const purposeNames = purposes.map((item) => purposeName(data.settings.purposes, item))
  const purposeHeading = purposes.length === 0 ? (formatDef?.name || 'Назначение')
    : purposes.length === 1
      ? isPrivateLabel(purposes[0]) ? <span className="production-stm">{purposeNames[0]}</span> : purposeNames[0]
      : purposeNames.join(' / ') || formatDef?.name || 'Назначение'
  return <>
    <div className="production-task">
      <div className="production-identity">
        <h4>{purposes.length > 0 && <span className="text-muted font-medium">{purposes.length === 1 ? 'Назначение: ' : 'Назначения: '}</span>}{purposeHeading}</h4>
        <p className="text-sm text-muted">{[formatDef?.name, kilograms(task.sourceWeightKg)].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="production-state">
        <span className={status === 'ready' ? 'production-status is-ready' : 'production-status'}>
          {status === 'completed' ? 'Завершено' : task.status === 'cancelled' ? 'Отменено' : status === 'ready' ? 'Готово к фасовке' : !task.approved ? 'Ждёт подтверждения' : 'Ожидает фасовки'}
        </span>
        <Badge>Приоритет {task.priority ?? 5}</Badge>
        {task.inBU && <Badge tone="warning">Находится в Б/у</Badge>}
        {unlocked && discrepancy && <Badge tone="warning">Расхождение расхода</Badge>}
      </div>
      <div className="production-date">
        <span>Изготовление</span>
        <time dateTime={task.plannedDate}>{format(parseISO(task.plannedDate), 'dd.MM.yyyy')}</time>
        {task.buDate && !task.inBU && <span>Б/у <time dateTime={task.buDate}>{format(parseISO(task.buDate), 'dd.MM.yyyy')}</time></span>}
      </div>
      <div className="production-balance">
        <span>Осталось</span>
        <strong>{formatNumber(open ? Math.max(0, task.plannedQuantity - task.producedQuantity) : 0)} шт.</strong>
      </div>
      {open && <div className="production-actions">
        {unlocked && task.scheduleDecision === 'bu' && task.approved && !task.inBU && <Button size="sm" variant="secondary" onClick={() => void markBU(task.id).then(() => toast.success('Отмечено: находится в Б/у')).catch((error) => toast.error(error.message))}>Запаковать в Б/у</Button>}
        {unlocked && !task.approved && <Button size="sm" variant="secondary" onClick={() => void approveSchedule(task.id).then(() => toast.success(task.scheduleDecision === 'bu' ? 'Упаковка в Б/у согласована' : 'Дата подтверждена')).catch((error) => toast.error(error.message))}><Check size={16} aria-hidden="true" />{task.scheduleDecision === 'bu' ? 'Подтвердить упаковку в Б/у' : 'Подтвердить дату'}</Button>}
        {task.approved && (task.scheduleDecision !== 'bu' || task.inBU) && (showRelease ? <Button size="sm" onClick={() => setSelection('release')}><PackageCheck size={16} aria-hidden="true" />Внести выпуск</Button>
          : <QuickViewLink className="button button-secondary button-sm" to={`/today?production=1&task=${encodeURIComponent(task.id)}`}>Открыть задачу</QuickViewLink>)}
      </div>}
      <details className="production-details">
        <summary>Подробности задачи</summary>
        {unlocked && open && <Button size="sm" variant="secondary" onClick={() => setSelection('details')}>Изменить приоритет</Button>}
        <dl className="production-numbers">
          <div><dt>План</dt><dd>{formatNumber(task.plannedQuantity)} шт.</dd></div>
          <div><dt>Факт</dt><dd>{formatNumber(task.producedQuantity)} шт.</dd></div>
          <div><dt>Осталось кофе</dt><dd>≈ {kilograms(remainder)}</dd></div>
        </dl>
        <div className="text-sm text-muted">
          {responsible && <p>Ответственный: {responsible.lastName} {responsible.firstName}</p>}
          {lastEntry && <p>Последний выпуск: {format(new Date(lastEntry.createdAt), 'dd.MM.yyyy HH:mm')}</p>}
          {task.comment && <p>{task.comment}</p>}
        </div>
        {(entries.length > 0 || deductions.length > 0) && <div className="text-sm">
          <h5>История операций</h5>
          <ul className="mt-2 space-y-1">
            {entries.map((entry) => {
              const employee = data.employees.find((item) => item.id === entry.responsibleId)
              return <li key={entry.id}>{format(new Date(entry.createdAt), 'dd.MM.yyyy HH:mm')} · Изготовлено {formatNumber(entry.quantity)} шт.{employee && ` · ${employee.lastName} ${employee.firstName}`}{entry.comment && ` · ${entry.comment}`}</li>
            })}
            {deductions.map((entry) => <li key={entry.id}>{format(new Date(entry.createdAt), 'dd.MM.yyyy HH:mm')} · Списано {kilograms(entry.previousValue - entry.newValue)} · {entry.reason}</li>)}
          </ul>
        </div>}
        {unlocked && remainder > 1e-9 && task.status !== 'cancelled' && <Button size="sm" variant="secondary" onClick={() => setSelection('writeoff')}>Списать остаток</Button>}
      </details>
    </div>
    {selection && <ProductionTaskDialog key={`${task.id}-${selection}`} taskId={task.id} initialMode={selection} onClose={() => setSelection(undefined)} onReceipt={(receipt) => { if (onReceipt) onReceipt(receipt); else setResult(receipt) }} />}
    {result && !onReceipt && <ProductionReceiptNotice receipt={result} />}
  </>
}

// Производственное содержимое: фильтры и список задач по лотам. Общий
// компонент для окна «Производство дрипов» на «Сегодня».
export function ProductionContent({ onNewLot }: { onNewLot: () => void }) {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const [filter, setFilter] = useState('active')
  const [readiness, setReadiness] = useState('')
  const [formatId, setFormatId] = useState('')
  const [result, setResult] = useState<ProductionReceipt>()
  const today = workshopToday()
  const tasks = data.productionTasks
    .filter((task) => {
      if (formatId && task.formatId !== formatId) return false
      if (filter === 'all') return true
      if (filter === 'completed') return groupForTask(task, today) === 'completed'
      return task.status === 'open' && (!readiness || groupForTask(task, today) === readiness)
    })
    .sort((a, b) => byPriority(a, b) || a.plannedDate.localeCompare(b.plannedDate))
  const tasksByLot = new Map<string, ProductionTask[]>()
  for (const task of tasks) {
    const key = `${task.lotId}:${task.priority ?? 5}`
    const lotTasks = tasksByLot.get(key)
    if (lotTasks) lotTasks.push(task)
    else tasksByLot.set(key, [task])
  }
  const listTitle = filter === 'active' ? 'Лоты в работе' : filter === 'completed' ? 'Лоты с завершёнными задачами' : 'Все лоты'
  const hasTasks = data.productionTasks.length > 0
  const canOfferNewLot = serverMode() || hasLotCatalog(data.settings.moySkladCatalog)
  const newLotButton = unlocked && canOfferNewLot && <Button onClick={onNewLot}><Plus size={18} aria-hidden="true" />Новый лот</Button>
  const emptyText = !unlocked ? 'Первый лот с назначениями добавит администратор.'
    : canOfferNewLot ? 'Добавьте лот с назначениями — задачи производства появятся здесь.'
      : 'В локальном режиме словарь МоегоСклада не загружается, поэтому новый лот здесь не создать. Создание лотов доступно в серверном режиме.'
  const resetFilters = () => { setFilter('all'); setReadiness(''); setFormatId('') }
  return <>
    {result && <ProductionReceiptNotice receipt={result} />}
    {hasTasks && <div className="production-toolbar">
      <Tabs className="production-tabs" label="Показать задачи">
        {[['active', 'Открытые'], ['completed', 'Завершённые'], ['all', 'Все задачи']].map(([value, label]) =>
          <button key={value} className={filter === value ? 'active' : ''} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
      </Tabs>
      <div className="production-filters">
        {filter === 'active' && <label>Готовность<select className="field-control compact" value={readiness} onChange={(event) => setReadiness(event.target.value)}>
          <option value="">Все открытые</option><option value="ready">Готовые</option><option value="waiting">Ожидающие</option>
        </select></label>}
        <label>Формат<select className="field-control compact" value={formatId} onChange={(event) => setFormatId(event.target.value)}>
          <option value="">Все форматы</option>{data.settings.formats.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      </div>
      {newLotButton}
    </div>}
    {!hasTasks && <Empty headingLevel={2} title="Лотов с задачами пока нет" text={emptyText} action={newLotButton} />}
    {hasTasks && !tasks.length && (filter === 'active' && !readiness && !formatId
      ? <Empty headingLevel={2} title="Открытых задач нет" text="Выполненные задачи доступны в истории." action={<Button variant="secondary" onClick={() => setFilter('completed')}>Показать завершённые</Button>} />
      : <Empty headingLevel={2} title="Ничего не найдено" text="Измените состояние задач, готовность или формат." action={<Button variant="secondary" onClick={resetFilters}>Сбросить фильтры</Button>} />)}
    {tasks.length > 0 && <section aria-labelledby="production-lots">
      <div className="lot-list-heading"><h2 id="production-lots">{listTitle}</h2><span>{new Set(tasks.map(task => task.lotId)).size}</span></div>
      <div className="lot-panel-list">{Array.from(tasksByLot, ([key, items]) => {
        const lotId = items[0].lotId
        const lot = data.lots.find((item) => item.id === lotId)
        const lotAllocations = data.allocations.filter((item) => item.lotId === lotId)
        const purposes = [...new Set(lotAllocations.map((item) => item.purpose))]
        const position = (task: ProductionTask) => lotAllocations.reduce((earliest, item) =>
          matchesTaskAllocation(task, item) ? Math.min(earliest, item.position ?? earliest) : earliest, Number.MAX_SAFE_INTEGER)
        items.sort((a, b) => byPriority(a, b) || a.plannedDate.localeCompare(b.plannedDate) || position(a) - position(b))
        return <LotCard key={key} lotId={lot?.id} openAriaLabel={lot ? `Открыть лот ${lot.country} ${lot.name}` : 'Открыть лот'}
          title={lot ? displayLot(lot.country, lot.name) : 'Производственная задача'}
          subtitle={lot ? `Обжарка ${format(parseISO(lot.roastDate), 'dd.MM.yyyy')} · ${formatNumber(lot.weightKg)} кг · дегазация ${lot.degassingDays} дн.` : undefined}
          meta={lot ? <>
            <div className="lot-purpose-list">{purposes.length ? purposes.map((item) => <Badge key={item}>{purposeName(data.settings.purposes, item)}</Badge>) : <span className="text-sm text-muted">Без назначений</span>}</div>
            {lot.comment && <p className="text-sm text-muted">{lot.comment}</p>}
          </> : undefined}>
          {items.map((task) => <ProductionTaskCard key={task.id} task={task} lotAllocations={lotAllocations} today={today} unlocked={unlocked} onReceipt={setResult} />)}
        </LotCard>
      })}</div>
    </section>}
  </>
}
