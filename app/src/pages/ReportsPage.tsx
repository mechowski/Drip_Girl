import { displayLot } from '@/ui/lotLabel'
import { ProductivityReport } from '@/ui/ProductivityReport'
import { useSearchParams } from 'react-router'
import { ShiftCorrectionDialog, type ShiftCorrection } from '@/ui/ShiftCorrectionDialog'
import { useState } from 'react'
import { ReportCalendar } from '@/ui/ReportCalendar'
import { assemblyParticipantIds, assemblyParticipantNames } from '@/domain/assemblyReports'
import { useAppData, type AppData } from '@/hooks/useAppData'
import { formatNumber } from '@/domain/calculations'
import { isCalendarDate } from '@/domain/calendar'
import { formatDateRangeRu, formatDateRu } from '@/domain/dateFormat'
import { assemblyByComposition, buildShiftDayReport, productionByLot, type ShiftDayReport } from '@/domain/shiftReport'
import { assemblyReportDay, productionEntryDay, workshopToday } from '@/domain/workshopDay'
import { useAdmin } from '@/ui/AdminContext'
import { Button, Card, Field, Modal, PageHeader } from '@/ui/components'
import { DateField } from '@/ui/DateField'

const displayDate = (date: string) => formatDateRu(date)

export default function ReportsPage() {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const [params, setParams] = useSearchParams()
  const [correction, setCorrection] = useState<ShiftCorrection>()
  const today = workshopToday()
  const linkedReport = data.assemblyReports.find(({ id }) => id === params.get('assemblyReport'))
  const legacyReport = data.dailyReports.find(({ id }) => id === params.get('report'))
  const dateParam = params.get('date')
  const appliedDate = dateParam && isCalendarDate(dateParam) ? dateParam
    : legacyReport?.date ?? (linkedReport ? assemblyReportDay(linkedReport) : undefined) ?? today
  const [revision, setRevision] = useState(0)
  const [employeeId, setEmployeeId] = useState('')
  const end = params.get('to')
  const to = unlocked && end && isCalendarDate(end) && end >= appliedDate ? end : appliedDate
  const logTitle = appliedDate === to ? 'Записи дня' : 'Записи периода'
  const shift = unlocked ? undefined : buildShiftDayReport(data, appliedDate)
  const records = unlocked ? [
    ...data.productionEntries.filter(entry => !employeeId || entry.responsibleId === employeeId)
      .map(entry => ({ type: 'production' as const, entry, day: productionEntryDay(entry) })),
    ...data.assemblyReports.filter(entry => !employeeId || assemblyParticipantIds(entry).includes(employeeId))
      .map(entry => ({ type: 'assembly' as const, entry, day: assemblyReportDay(entry) })),
  ].filter(({ day }) => day >= appliedDate && day <= to)
    .sort((a, b) => b.day.localeCompare(a.day) || b.entry.createdAt.localeCompare(a.entry.createdAt)) : []

  function chooseDate(next: string) {
    if (!isCalendarDate(next)) return
    const updated: Record<string, string> = { date: next }
    if (params.get('assemblyReport')) updated.assemblyReport = params.get('assemblyReport')!
    setParams(updated)
  }

  return <>
    <PageHeader title="Отчёты" description={null} />
    {unlocked && <div className="report-layout">
      <section aria-label="Выработка сотрудников" className="min-w-0">
        <div className="section-title"><h2>Отчёт за {formatDateRangeRu(appliedDate, to)}</h2></div>
        <Card className="grid items-start gap-4 xl:grid-cols-[auto_minmax(0,1fr)]">
          <ReportCalendar from={appliedDate} to={to} today={today}
            onChange={(date, last) => setParams(date === last ? { date } : { date, to: last })} />
          <div className="grid min-w-0 gap-4">
            <Field label="Сотрудник"><select className="field-control" value={employeeId} onChange={event => setEmployeeId(event.target.value)}>
              <option value="">Все</option>{data.employees.filter(row => !row.isDemo).map(row =>
                <option key={row.id} value={row.id}>{row.lastName} {row.firstName}{row.active ? '' : ' · отключён'}</option>)}
            </select></Field>
            <ProductivityReport key={revision} data={data} date={appliedDate} endDate={to} employeeId={employeeId} />
          </div>
        </Card>
      </section>
      <aside>
        <div className="section-title"><h2>{logTitle}</h2></div>
        <Card>
          <section aria-label={logTitle} className="max-h-[70vh] overflow-y-auto">
            {data.loading ? <p role="status">Загружаем записи…</p> : !records.length && <p className="text-muted">Записей нет.</p>}
            {records.map(({ type, entry, day }) => {
              const lot = type === 'production' && data.lots.find(({ id }) => id === entry.lotId)
              const task = type === 'assembly' && data.assemblyTasks.find(({ id }) => id === entry.taskId)
              const names = assemblyParticipantNames(type === 'assembly' ? entry : { employeeId: entry.responsibleId }, data.employees)
              return <div className="detail-line flex-wrap" key={type + entry.id}>
                <div>
                  <strong>{lot ? displayLot(lot.country, lot.name) : task ? task.name : type === 'production' ? 'Лот' : 'Набор'}</strong>
                  <p className="text-sm">{names.join(', ')}</p>
                  <p className="text-sm text-muted">{displayDate(day)} · {formatNumber(entry.quantity)} {type === 'production' ? 'шт.' : 'наб.'}</p>
                </div>
                {type === 'production'
                  ? <Button size="sm" variant="secondary" onClick={() => setCorrection({ type, entry })}>Исправить выпуск</Button>
                  : task && <Button size="sm" variant="secondary" onClick={() => setCorrection({ type, entry, task })}>Исправить факт сборки</Button>}
              </div>
            })}
          </section>
        </Card>
      </aside>
    </div>}
    {shift && <>
    <Card className="report-date-panel" aria-label="Дата отчёта">
      <DateField label="Дата отчёта" value={appliedDate} onChange={chooseDate} required hint="Календарный день цеха (Europe/Moscow)" />
      <p className="text-sm text-muted" role="status">Показано за {displayDate(appliedDate)}{appliedDate === today ? ' · сегодня' : ''}{shift.archived ? ' · архив закрытой смены и поздние вводы' : ''}</p>
      <Button disabled={appliedDate === today} size="sm" variant="secondary" onClick={() => setParams({ date: today })}>Сегодня</Button>
    </Card>
    <section className="report-layout report-day" aria-labelledby="day-report-title">
        <div className="section-title"><h2 id="day-report-title">Отчёт за {displayDate(appliedDate)}</h2></div>
        {data.loading ? <Card><p className="text-muted" role="status">Загружаем отчёт…</p></Card>
          : shift.produced.length === 0 && shift.assembled.length === 0
            ? <Card><p className="text-muted">За этот день операций нет.</p><ShiftDetails data={data} shift={shift} /></Card>
            : <ShiftDetails data={data} shift={shift} />}
    </section>
    </>}
    {linkedReport && !correction && <Modal title="Отчёт сборки" onClose={() => setParams({ date: appliedDate })}>
      <p>{data.assemblyTasks.find(({ id }) => id === linkedReport.taskId)?.name} · {formatNumber(linkedReport.quantity)} наб. · {displayDate(linkedReport.productionDate)}</p>
    </Modal>}
    {correction && unlocked && <ShiftCorrectionDialog edit={correction} employees={data.employees} onClose={() => {
      setCorrection(undefined)
      setRevision(value => value + 1)
    }} />}
  </>
}

function ShiftDetails({ data, shift }: { data: AppData; shift: Pick<ShiftDayReport, 'produced' | 'assembled'> }) {
  const produced = productionByLot(shift.produced)
  const assembled = assemblyByComposition(shift.assembled, data.assemblyTasks)
  const duplicateNames = new Set(assembled.filter((row, index) => assembled.findIndex(({ name }) => name === row.name) !== index).map(({ name }) => name))
  return <div className="grid gap-4 lg:grid-cols-2">
    <Card>
      <div className="section-title"><h3 className="font-semibold">Изготовление</h3><span>{formatNumber(produced.reduce((sum, row) => sum + row.quantity, 0))} шт.</span></div>
      {!produced.length && <p className="text-muted">Операций выпуска нет.</p>}
      <div className="divide-y divide-border">{produced.map((row) => {
        const lot = data.lots.find((item) => item.id === row.lotId)
        const formats = new Map<string, number>()
        for (const [taskId, quantity] of row.byTask) {
          const task = data.productionTasks.find(({ id }) => id === taskId)
          const name = data.settings.formats.find(({ id }) => id === task?.formatId)?.name
          if (name) formats.set(name, (formats.get(name) ?? 0) + quantity)
        }
        return <div className="history-line" key={row.lotId}>
          <div><strong>{lot ? displayLot(lot.country, lot.name) : 'Лот'}</strong>
            {lot && <p>Обжарка {displayDate(lot.roastDate)}</p>}
            {formats.size > 1 && <p>{[...formats].map(([name, quantity]) => `${name} · ${formatNumber(quantity)} шт.`).join(', ')}</p>}
          </div>
          <strong>{formatNumber(row.quantity)} шт.</strong>
        </div>
      })}</div>
    </Card>
    <Card>
      <div className="section-title"><h3 className="font-semibold">Сборка</h3><span>{formatNumber(assembled.reduce((sum, item) => sum + item.fact, 0))} наб.</span></div>
      {!assembled.length && <p className="text-muted">Заданий и отчётов нет.</p>}
      <div className="divide-y divide-border">{assembled.map((item) => <div className="history-line" key={item.id}>
        <div><strong>{item.name}</strong>
          {duplicateNames.has(item.name) && item.items && <p>{item.items.map(({ country, coffeeName, quantityPerSet }) => `${displayLot(country, coffeeName)} · ${quantityPerSet} шт.`).join(', ')}</p>}
          {item.comments.map((comment, index) => <p key={index}>{comment}</p>)}
        </div>
        <div><strong>Собрано {formatNumber(item.fact)} из {formatNumber(item.plan)}</strong>{item.remaining > 0 && <p>Осталось {formatNumber(item.remaining)} наб.</p>}</div>
      </div>)}</div>
    </Card>
  </div>
}
