import { byPriority } from '@/domain/priority'
import { displayLot } from '@/ui/lotLabel'
import { useState } from 'react'
import { format, parseISO } from 'date-fns'
import { ru } from 'date-fns/locale'
import { ChevronRight, Plus } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { useAppData } from '@/hooks/useAppData'
import { formatNumber } from '@/domain/calculations'
import { purposeName } from '@/domain/purposes'
import { hasLotCatalog } from '@/domain/moySkladSources'
import { assemblyReportDay, productionEntryDay, workshopToday } from '@/domain/workshopDay'
import { serverMode } from '@/persistence/remote'
import { useAdmin } from '@/ui/AdminContext'
import { Badge, Card, Modal, PageHeader } from '@/ui/components'
import { QuickViewLink } from '@/ui/QuickViewLink'

import { ShiftCalendar } from '@/ui/ShiftCalendar'
import { buildShiftCalendarEntries } from '@/ui/shiftCalendarEntries'
import { CalendarContent } from '@/pages/CalendarPage'
import { ProductionContent } from '@/ui/ProductionWork'
import { isCalendarDate } from '@/domain/calendar'
import { LotDetailsDialog, LotFormDialog } from '@/ui/LotDialogs'
import { ProductionReceiptNotice, ProductionTaskDialog, type ProductionDialogMode, type ProductionReceipt } from '@/ui/ProductionTaskDialog'

type AssemblyPreview = { id: string; title: string; detail: string; to: string }
type ProductionPreview = { lotId: string; row: QueueRow; purpose: string; format: string }
type QueueRow = { id: string; name: string; status: string; quantity: string; action: string; to: string; tone: 'accent' | 'warning' | 'neutral' }

export default function DashboardPage() {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const [params, setParams] = useSearchParams()
  const [taskReceipt, setTaskReceipt] = useState<ProductionReceipt>()
  const now = new Date()
  const productionOpen = params.get('production') === '1'
  const calendarParam = params.get('calendar')
  const calendarOpen = calendarParam !== null && !productionOpen
  const calendarDate = calendarParam && isCalendarDate(calendarParam) ? parseISO(calendarParam) : undefined
  const taskParam = productionOpen ? params.get('task') : null
  const taskMode: ProductionDialogMode = params.get('action') === 'produce' ? 'release' : 'details'
  const lotParam = productionOpen ? params.get('lot') : null
  const newParam = productionOpen && params.has('new')
  const openCalendar = (date?: string) => setParams((current) => {
    const next = new URLSearchParams(current)
    next.set('calendar', date ?? '')
    for (const key of ['production', 'task', 'action', 'lot', 'new']) next.delete(key)
    return next
  })
  const closeCalendar = () => setParams((current) => {
    const next = new URLSearchParams(current)
    next.delete('calendar')
    return next
  }, { replace: true })
  const openProduction = () => setParams((current) => {
    const next = new URLSearchParams(current)
    next.set('production', '1')
    next.delete('calendar')
    return next
  })
  const closeProduction = () => {
    setTaskReceipt(undefined)
    setParams((current) => {
      const next = new URLSearchParams(current)
      for (const key of ['production', 'calendar', 'task', 'action', 'lot', 'new']) next.delete(key)
      return next
    }, { replace: true })
  }
  const openNewLot = () => setParams((current) => {
    const next = new URLSearchParams(current)
    next.set('production', '1')
    next.set('new', '1')
    return next
  })
  const closeNested = (keys: string[]) => setParams((current) => {
    const next = new URLSearchParams(current)
    for (const key of keys) next.delete(key)
    return next
  }, { replace: true })
  const today = workshopToday(now)
  const decisions: QueueRow[] = []
  const productionToday = new Map<string, ProductionPreview[]>()
  const lotNames = new Map(data.lots.map(lot => [lot.id, displayLot(lot.country, lot.name)]))
  let productionCount = 0
  // Открытая работа не копируется в полночь: выборка каждый раз считается от
  // текущей даты цеха. Будущие и ожидающие решения задачи остаются в календаре
  // и в блоке решений администратора.
  const tasks = data.productionTasks.filter((task) => task.status === 'open').sort((a, b) => byPriority(a, b) || a.plannedDate.localeCompare(b.plannedDate))
  for (const task of tasks) {
    const formatDef = data.settings.formats.find((item) => item.id === task.formatId)
    const needsPacking = task.scheduleDecision === 'bu' && !task.inBU
    const needsDecision = !task.approved || needsPacking
    if (needsDecision && !unlocked) continue
    const canStart = !needsDecision && task.plannedDate <= today
    const action = needsPacking ? (task.approved ? 'Запаковать в Б/у' : 'Подтвердить упаковку')
      : needsDecision ? 'Подтвердить дату' : canStart ? 'Внести выпуск' : 'Открыть задачу'
    const row: QueueRow = {
      id: task.id,
      name: [formatDef?.name, task.purpose ? purposeName(data.settings.purposes, task.purpose) : undefined].filter(Boolean).join(' / ') || 'Изготовление',
      status: !task.approved ? 'Ждёт подтверждения' : needsPacking ? 'Ждёт упаковки' : canStart ? 'Готово к фасовке' : format(parseISO(task.plannedDate), 'd MMMM', { locale: ru }),
      quantity: `${formatNumber(Math.max(0, task.plannedQuantity - task.producedQuantity))} шт.`,
      action,
      to: `/today?production=1&task=${encodeURIComponent(task.id)}`,
      tone: needsDecision ? 'warning' : canStart ? 'accent' : 'neutral',
    }
    if (task.plannedDate > today) {
      if (needsDecision) decisions.push({ ...row, name: [lotNames.get(task.lotId), row.name].filter(Boolean).join(' · ') })
      continue
    }
    productionCount++
    const key = `${task.lotId}:${task.priority ?? 5}`
    const previews = productionToday.get(key) ?? []
    previews.push({
      lotId: task.lotId,
      row,
      purpose: `${task.purpose ? purposeName(data.settings.purposes, task.purpose) : 'Фасовка'} · Приоритет ${task.priority ?? 5}`,
      format: [formatDef?.name, `${formatNumber(task.sourceWeightKg)}\u00a0кг`].filter(Boolean).join(' · '),
    })
    productionToday.set(key, previews)
  }

  const assemblyToday: AssemblyPreview[] = []
  for (const task of [...data.assemblyTasks].sort(byPriority)) {
    if (!['confirmed', 'partial', 'transferred'].includes(task.status)) continue
    if (task.productionDate <= today) {
      assemblyToday.push({
        id: task.id, title: task.name, to: `/assembly#task-${task.id}`,
        detail: `Приоритет ${task.priority ?? 5} · Осталось ${formatNumber(task.plannedQuantity - task.completedQuantity)} из ${formatNumber(task.plannedQuantity)} наб.`,
      })
    }
  }
  for (const plan of unlocked ? data.assemblyPlans : []) {
    if (plan.status === 'draft') decisions.push({
      id: plan.id, name: 'План сборки', status: 'Ожидает резерва', quantity: '',
      action: 'Открыть план', to: `/assembly#plan-${plan.id}`, tone: 'warning',
    })
  }

  const calendarEntries = buildShiftCalendarEntries(data, unlocked, false, now)
  const produced = data.productionEntries.filter((entry) => productionEntryDay(entry) === today).reduce((sum, entry) => sum + entry.quantity, 0)
  const assembled = data.assemblyReports.filter((report) => assemblyReportDay(report) === today).reduce((sum, report) => sum + report.quantity, 0)
  const reserved = data.inventory.reduce((sum, lot) => sum + lot.reserved, 0)
  const unread = unlocked ? data.warnings.filter((warning) => !warning.read).length : 0
  const canOfferNewLot = serverMode() || hasLotCatalog(data.settings.moySkladCatalog)

  return <>
    <PageHeader title="Сегодня" description={format(parseISO(today), 'EEEE, d MMMM', { locale: ru })} action={<div className="header-actions">
      {unlocked && canOfferNewLot && <QuickViewLink className="button button-primary" to="/today?production=1&new=1"><Plus size={17} aria-hidden="true" />Новый лот</QuickViewLink>}
    </div>} />
    {unlocked && !canOfferNewLot && <p className="notice mb-4" role="status">В локальном режиме словарь МоегоСклада не загружается. Новый лот здесь создать нельзя. Используйте серверный режим.</p>}
    {decisions.length > 0 && <div className="mb-4"><ShiftQueue title="Требует решения" rows={decisions} /></div>}
    <div className="shift-overview">
      <div className="shift-work">
        <Card className="shift-overview-panel shift-overview-queue">
          <OverviewHeading title="Производство дрипов" onOpen={openProduction} />
          <OverviewCount count={productionCount} />
          {productionCount === 0 && <p className="text-sm text-muted">На сегодня выпусков нет.</p>}
          {Array.from(productionToday, ([key, items]) => {
            const lotId = items[0].lotId
            const sharedFormat = items.length === 1 ? items[0].format : ''
            return <div className="shift-preview-lot" key={key}>
              <div className="shift-lot-title">
                <h3>{lotNames.get(lotId) ?? 'Производственная задача'}</h3>
                {lotNames.has(lotId) && <QuickViewLink to={`/today?production=1&lot=${encodeURIComponent(lotId)}`}>Открыть лот</QuickViewLink>}
              </div>
              {sharedFormat && <p>{sharedFormat}</p>}
              <ul>{items.map(({ row, purpose, format }) => {
                const canProduce = row.action === 'Внести выпуск'
                return <li className="shift-preview-row" key={row.id}>
                  <div><strong>{purpose}</strong>{!sharedFormat && format && <p>{format}</p>}<p>{row.status}</p></div>
                  <span>{row.quantity}</span>
                  <QuickViewLink className={`button button-sm ${canProduce ? 'button-primary' : 'button-secondary'}`} to={canProduce ? `${row.to}&action=produce` : row.to}>
                    {canProduce ? 'Произвести' : 'Открыть'}
                  </QuickViewLink>
                </li>
              })}</ul>
            </div>
          })}
        </Card>
        <ShiftOverview title="Сборка наборов" entries={assemblyToday} to="/assembly" />
        {(productionCount === 0 || assemblyToday.length === 0) && <p className="text-sm text-muted">Будущие задания видны в календаре.</p>}
      </div>
      <div className="grid min-w-0 gap-4">
        <section className="surface shift-summary" aria-labelledby="shift-summary-title">
          <h2 id="shift-summary-title">Итоги смены</h2>
          <div className={`stats-strip${unlocked ? '' : ' shift-totals-operator'}`}>
            <div><span>Выпущено дрипов</span><strong>{formatNumber(produced)} шт.</strong></div>
            <div><span>Собрано наборов</span><strong>{formatNumber(assembled)} наб.</strong></div>
            {unlocked && <div><span>В резерве</span><strong>{formatNumber(reserved)} шт.</strong></div>}
            {unlocked && <div><span>Предупреждения</span><strong>{unread}</strong></div>}
          </div>
        </section>
        <ShiftCalendar now={now} entries={calendarEntries} onOpenCalendar={() => openCalendar()} onOpenDay={(date) => openCalendar(date)} />
      </div>
    </div>
    {productionOpen && <Modal title="Производство дрипов" onClose={closeProduction} wide>
      {taskReceipt && <ProductionReceiptNotice receipt={taskReceipt} />}
      <ProductionContent onNewLot={openNewLot} />
    </Modal>}
    {productionOpen && lotParam && <LotDetailsDialog key={lotParam} lotId={lotParam} onClose={() => closeNested(['lot'])} />}
    {productionOpen && newParam && unlocked && <LotFormDialog onClose={() => closeNested(['new'])} />}
    {productionOpen && taskParam && <ProductionTaskDialog key={`${taskParam}-${taskMode}`} taskId={taskParam} initialMode={taskMode} onClose={() => closeNested(['task', 'action'])} onReceipt={setTaskReceipt} />}
    {calendarOpen && <Modal title="Календарь" onClose={closeCalendar} wide>
      <CalendarContent now={now} initialDay={calendarDate} />
    </Modal>}
  </>
}

function OverviewHeading({ title, to, onOpen }: { title: string; to?: string; onOpen?: () => void }) {
  return <h2>{onOpen
    ? <button type="button" className="shift-panel-link" onClick={onOpen}>{title}<ChevronRight size={18} aria-hidden="true" /></button>
    : to ? <Link className="shift-panel-link" to={to}>{title}<ChevronRight size={18} aria-hidden="true" /></Link> : null}</h2>
}

function OverviewCount({ count }: { count: number }) {
  if (!count) return null
  return <p className="shift-overview-count"><span>Задач к работе</span><strong>{formatNumber(count)}</strong></p>
}

function ShiftOverview({ title, entries, to }: { title: string; entries: AssemblyPreview[]; to: string }) {
  return <Card className="shift-overview-panel shift-overview-queue">
    <OverviewHeading title={title} to={to} />
    <OverviewCount count={entries.length} />
    {entries.length === 0 && <p className="text-sm text-muted">На сегодня сборок нет.</p>}
    {entries.length > 0 && <ul className="shift-preview-lot">
      {entries.map((entry) => <li className="shift-preview-row" key={entry.id}>
        <div><strong>{entry.title}</strong><p>{entry.detail}</p></div>
        <QuickViewLink className="button button-sm button-secondary" to={entry.to}>Открыть</QuickViewLink>
      </li>)}
    </ul>}
  </Card>
}

function ShiftQueue({ title, rows }: { title: string; rows: QueueRow[] }) {
  return <Card className="shift-queue">
    <h2 className="card-title">{title}</h2>
    <ul>{rows.map((row) => <ShiftQueueRow key={row.id} row={row} />)}</ul>
  </Card>
}

function ShiftQueueRow({ row }: { row: QueueRow }) {
  const canProduce = row.action === 'Внести выпуск'
  return <li className="shift-row">
    <strong>{row.name}</strong>
    <div><Badge tone={row.tone}>{row.status}</Badge></div>
    <span className="shift-number">{row.quantity}</span>
    <QuickViewLink className={`button button-sm ${row.tone === 'accent' ? 'button-primary' : 'button-secondary'}`} to={canProduce ? `${row.to}&action=produce` : row.to}>{canProduce ? 'Произвести' : row.action}</QuickViewLink>
  </li>
}
