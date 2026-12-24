import { useState } from 'react'
import { format, parseISO } from 'date-fns'
import { ru } from 'date-fns/locale'
import { ChevronRight, Plus } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { useAppData } from '@/hooks/useAppData'
import { formatNumber } from '@/domain/calculations'
import { purposeName } from '@/domain/purposes'
import { hasLotCatalog } from '@/domain/moySkladSources'
import { serverMode } from '@/persistence/remote'
import { useAdmin } from '@/ui/AdminContext'
import { Badge, Card, Empty, Modal, PageHeader } from '@/ui/components'
import { QuickViewLink } from '@/ui/QuickViewLink'

import { LotCard } from '@/ui/LotCard'
import { ShiftCalendar } from '@/ui/ShiftCalendar'
import { buildShiftCalendarEntries } from '@/ui/shiftCalendarEntries'
import { CalendarContent } from '@/pages/CalendarPage'
import { ProductionContent } from '@/ui/ProductionWork'
import { isCalendarDate } from '@/domain/calendar'
import { LotDetailsDialog, LotFormDialog } from '@/ui/LotDialogs'
import { ProductionReceiptNotice, ProductionTaskDialog, type ProductionDialogMode, type ProductionReceipt } from '@/ui/ProductionTaskDialog'

type AssemblyPreview = { id: string; title: string; detail: string; to: string }

type ProductionPreview = { row: QueueRow; purpose: string; format: string }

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
  const today = format(now, 'yyyy-MM-dd')
  const closed = data.productionDays.some((day) => day.date === today && day.status === 'closed')
  const ready: QueueRow[] = []
  const decisions: QueueRow[] = []
  const upcoming: QueueRow[] = []
  const production = new Map<string, QueueRow[]>()
  const tasks = data.productionTasks.filter((task) => task.status === 'open').sort((a, b) => a.plannedDate.localeCompare(b.plannedDate))

  for (const task of tasks) {
    const formatDef = data.settings.formats.find((item) => item.id === task.formatId)
    const needsPacking = task.scheduleDecision === 'bu' && !task.inBU
    const needsDecision = !task.approved || needsPacking
    if (needsDecision && !unlocked) continue
    const canStart = !needsDecision && task.plannedDate <= today
    const action = !unlocked ? 'Открыть задачу' : needsPacking
      ? task.approved ? 'Запаковать в Б/у' : 'Подтвердить упаковку'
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
    const lotRows = production.get(task.lotId)
    if (lotRows) lotRows.push(row)
    else production.set(task.lotId, [row])
  }

  for (const task of data.assemblyTasks) {
    if (!['confirmed', 'partial', 'transferred'].includes(task.status)) continue
    const isUpcoming = task.productionDate > today
    const row: QueueRow = {
      id: task.id, name: task.name,
      status: isUpcoming ? format(parseISO(task.productionDate), 'd MMMM', { locale: ru }) : 'Резерв подтверждён',
      quantity: `${formatNumber(task.plannedQuantity - task.completedQuantity)} наб.`,
      action: 'Открыть сборку', to: `/assembly#task-${task.id}`, tone: isUpcoming ? 'neutral' : 'accent',
    }
    if (isUpcoming) upcoming.push(row)
    else ready.push(row)
  }
  for (const plan of unlocked ? data.assemblyPlans : []) {
    if (plan.status === 'draft') decisions.push({
      id: plan.id, name: 'План сборки', status: 'Ожидает резерва', quantity: '',
      action: 'Открыть план', to: `/assembly#plan-${plan.id}`, tone: 'warning',
    })
  }

  const calendarEntries = buildShiftCalendarEntries(data, unlocked)
  const productionToday = new Map<string, ProductionPreview[]>()
  let productionCount = 0
  const assemblyToday: AssemblyPreview[] = []
  const lotNames = new Map(data.lots.map((lot) => [lot.id, `${lot.country} / ${lot.name}`]))

  for (const task of tasks) {
    const row = production.get(task.lotId)?.find(({ id }) => id === task.id)
    const formatName = data.settings.formats.find(({ id }) => id === task.formatId)?.name
    if (row && task.plannedDate <= today) {
      productionCount++
      if (productionCount <= 3) {
        const previews = productionToday.get(task.lotId) ?? []
        previews.push({ row, purpose: task.purpose ? purposeName(data.settings.purposes, task.purpose) : 'Фасовка', format: formatName ?? '' })
        productionToday.set(task.lotId, previews)
      }
    }
  }

  for (const task of data.assemblyTasks) {
    if (task.productionDate <= today && ['confirmed', 'partial', 'transferred'].includes(task.status)) {
      assemblyToday.push({
        id: task.id, title: task.name, to: `/assembly#task-${task.id}`,
        detail: `Осталось ${formatNumber(task.plannedQuantity - task.completedQuantity)} наб.`,
      })
    }
  }

  const produced = data.productionEntries.filter((entry) => format(new Date(entry.createdAt), 'yyyy-MM-dd') === today).reduce((sum, entry) => sum + entry.quantity, 0)
  const assembled = data.assemblyReports.filter((report) => report.productionDate === today).reduce((sum, report) => sum + report.quantity, 0)
  const reserved = data.inventory.reduce((sum, lot) => sum + lot.reserved, 0)
  const unread = unlocked ? data.warnings.filter((warning) => !warning.read).length : 0
  const canOfferNewLot = serverMode() || hasLotCatalog(data.settings.moySkladCatalog)

  return <>
    <PageHeader title="Сегодня" description={format(now, 'EEEE, d MMMM', { locale: ru })} action={<div className="header-actions">
      <Badge tone={closed ? 'neutral' : 'success'}>{closed ? 'Смена закрыта' : 'Смена открыта'}</Badge>
      {unlocked && canOfferNewLot && <QuickViewLink className="button button-primary" to="/today?production=1&new=1"><Plus size={17} aria-hidden="true" />Новый лот</QuickViewLink>}
    </div>} />
    {unlocked && !canOfferNewLot && <p className="notice mb-4" role="status">В локальном режиме словарь МоегоСклада не загружается, поэтому создать новый лот здесь нельзя. Создание лотов доступно в серверном режиме.</p>}
    <section className="shift-summary" aria-labelledby="shift-summary-title">
      <h2 id="shift-summary-title">Итоги смены</h2>
      <div className={`stats-strip${unlocked ? '' : ' shift-totals-operator'}`}>
        <div><span>Выпущено дрипов</span><strong>{formatNumber(produced)} шт.</strong></div>
        <div><span>Собрано наборов</span><strong>{formatNumber(assembled)} наб.</strong></div>
        <div><span>В резерве</span><strong>{formatNumber(reserved)} шт.</strong></div>
        {unlocked && <div><span>Предупреждения</span><strong>{unread}</strong></div>}
      </div>
    </section>
    <div className="shift-overview">
      <Card className="shift-overview-panel shift-overview-queue">
        <OverviewHeading title="Производство дрипов" onOpen={openProduction} />
        <OverviewCount count={productionCount} />
        {Array.from(productionToday, ([lotId, items]) => {
          const sharedFormat = items.every((item) => item.format === items[0].format) ? items[0].format : ''
          return <div className="shift-preview-lot" key={lotId}>
            <h3>{lotNames.get(lotId) ?? 'Производственная задача'}</h3>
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
      <ShiftCalendar now={now} entries={calendarEntries} onOpenCalendar={() => openCalendar()} onOpenDay={(date) => openCalendar(date)} />
      <div className="shift-queues">
        <ShiftQueue title="Можно начать" rows={ready} empty="Готовых задач пока нет." />
        {unlocked && <ShiftQueue title="Требует решения" rows={decisions} empty="Ожидающих решений нет." />}
        <ShiftQueue title="Дальше по плану" rows={upcoming} empty="Будущих задач пока нет." />
      </div>
    </div>
    {production.size > 0 && <section className="shift-production" aria-labelledby="shift-production-title">
      <div className="lot-list-heading"><h2 id="shift-production-title">Лоты в работе</h2><span>{production.size}</span></div>
      <div className="lot-panel-list">{Array.from(production, ([lotId, rows]) => {
        const lot = data.lots.find((item) => item.id === lotId)
        return <LotCard key={lotId} lotId={lot?.id} title={lot ? `${lot.country} / ${lot.name}` : 'Производственная задача'}>
          <ul className="shift-lot-rows">{rows.map((row) => <ShiftQueueRow key={row.id} row={row} />)}</ul>
        </LotCard>
      })}</div>
    </section>}
    {!data.lots.length && <Empty title="Пока нет лотов" text="После регистрации лота здесь появится его производственная задача." />}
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
  return <p className="shift-overview-count"><strong>{formatNumber(count)}</strong><span>Задач к работе</span></p>
}

function ShiftOverview({ title, entries, to }: { title: string; entries: AssemblyPreview[]; to: string }) {
  return <Card className="shift-overview-panel shift-overview-queue">
    <OverviewHeading title={title} to={to} />
    <OverviewCount count={entries.length} />
    {entries.length > 0 && <ul className="shift-preview-lot">
      {entries.slice(0, 3).map((entry) => <li className="shift-preview-row" key={entry.id}>
        <div><strong>{entry.title}</strong><p>{entry.detail}</p></div>
        <QuickViewLink className="button button-sm button-secondary" to={entry.to}>Открыть</QuickViewLink>
      </li>)}
    </ul>}
  </Card>
}

function ShiftQueue({ title, rows, empty }: { title: string; rows: QueueRow[]; empty: string }) {
  return <Card className="shift-queue">
    <h2 className="card-title">{title}</h2>
    {rows.length ? <ul>{rows.map((row) => <ShiftQueueRow key={row.id} row={row} />)}</ul> : <p className="mt-2 text-sm text-muted">{empty}</p>}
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
