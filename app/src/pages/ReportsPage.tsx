import { displayLot } from '@/ui/lotLabel'
import { ProductivityReport } from '@/ui/ProductivityReport'
import { useSearchParams } from 'react-router'
import { ShiftCorrectionDialog, type ShiftCorrection } from '@/ui/ShiftCorrectionDialog'
import { useState } from 'react'
import { Archive, ChevronRight } from 'lucide-react'
import { useAppData, type AppData } from '@/hooks/useAppData'
import { formatNumber } from '@/domain/calculations'
import { isCalendarDate } from '@/domain/calendar'
import { formatDateRu } from '@/domain/dateFormat'
import { assemblyByComposition, buildShiftDayReport, productionByLot, type ShiftDayReport } from '@/domain/shiftReport'
import { assemblyReportDay, productionEntryDay, workshopToday } from '@/domain/workshopDay'
import { useAdmin } from '@/ui/AdminContext'
import { Button, Card, Modal, PageHeader } from '@/ui/components'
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
  const shift = buildShiftDayReport(data, appliedDate)
  const dayEntries = data.productionEntries.filter((entry) => productionEntryDay(entry) === appliedDate)
  const dayReports = data.assemblyReports.filter((report) => assemblyReportDay(report) === appliedDate)

  function chooseDate(next: string) {
    if (!isCalendarDate(next)) return
    const updated: Record<string, string> = { date: next }
    if (params.get('assemblyReport')) updated.assemblyReport = params.get('assemblyReport')!
    setParams(updated)
  }

  return <>
    <PageHeader title="Отчёты" description={null} />
    {unlocked && <section className="mb-8" aria-label="Выработка сотрудников">
      <div className="section-title"><h2>Выработка сотрудников</h2></div>
      <Card><ProductivityReport data={data} /></Card>
    </section>}
    <Card className="report-date-panel" aria-label="Дата отчёта">
      <DateField label="Дата отчёта" value={appliedDate} onChange={chooseDate} required hint="Календарный день цеха (Europe/Moscow)" />
      <p className="text-sm text-muted" role="status">Показано за {displayDate(appliedDate)}{appliedDate === today ? ' · сегодня' : ''}{shift.archived ? ' · архив закрытой смены и поздние вводы' : ''}</p>
      <Button disabled={appliedDate === today} size="sm" variant="secondary" onClick={() => setParams({ date: today })}>Сегодня</Button>
    </Card>
    <div className="report-layout">
      <section aria-labelledby="day-report-title">
        <div className="section-title"><h2 id="day-report-title">Отчёт за {displayDate(appliedDate)}</h2></div>
        {data.loading ? <Card><p className="text-muted" role="status">Загружаем отчёт…</p></Card>
          : shift.produced.length === 0 && shift.assembled.length === 0
            ? <Card><p className="text-muted">За этот день операций нет.</p><ShiftDetails data={data} shift={shift} /></Card>
            : <ShiftDetails data={data} shift={shift} />}
        {unlocked && <section className="mt-4 grid gap-4" aria-label="Записи дня">
          <h3 className="font-semibold">Записи дня</h3>
          {dayEntries.length === 0 && dayReports.length === 0 && <p className="text-sm text-muted">Записей нет. Факт за вчера можно внести из формы сборки.</p>}
          {dayEntries.map((entry) => {
            const lot = data.lots.find(({ id }) => id === entry.lotId)
            return <div className="detail-line" key={entry.id}>
              <span>{lot ? displayLot(lot.country, lot.name) : 'Лот'} · сборка/выпуск {displayDate(productionEntryDay(entry))} · {formatNumber(entry.quantity)} шт.</span>
              <Button size="sm" variant="secondary" onClick={() => setCorrection({ type: 'production', entry })}>Исправить выпуск</Button>
            </div>
          })}
          {dayReports.map((entry) => {
            const task = data.assemblyTasks.find(({ id }) => id === entry.taskId)
            return task && <div className="detail-line" key={entry.id}>
              <span>{task.name} · {displayDate(entry.productionDate)} · {formatNumber(entry.quantity)} наб.</span>
              <Button size="sm" variant="secondary" onClick={() => setCorrection({ type: 'assembly', entry, task })}>Исправить факт сборки</Button>
            </div>
          })}
        </section>}
      </section>
      <aside aria-labelledby="archive-title">
        <div className="section-title"><h2 id="archive-title">Старый архив</h2><Archive size={19} aria-hidden="true" /></div>
        {!data.dailyReports.length ? <Card><p className="text-muted">Архивных отчётов закрытых смен пока нет.</p></Card> : <ul className="grid gap-2">
          {[...data.dailyReports].sort((a, b) => b.date.localeCompare(a.date)).map((report) => <li key={report.id}>
            <button className="surface archive-report" type="button" onClick={() => setParams({ date: report.date })}>
              <span>
                <time dateTime={report.date}>{displayDate(report.date)}</time>
                <span className="archive-report-totals">Выпущено: {formatNumber(report.produced.reduce((sum, entry) => sum + entry.quantity, 0))} шт.<br />Собрано: {formatNumber(report.assembled.reduce((sum, item) => sum + item.fact, 0))} наб.</span>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </li>)}
        </ul>}
      </aside>
    </div>
    {linkedReport && !correction && <Modal title="Отчёт сборки" onClose={() => setParams({ date: appliedDate })}>
      <p>{data.assemblyTasks.find(({ id }) => id === linkedReport.taskId)?.name} · {formatNumber(linkedReport.quantity)} наб. · {displayDate(linkedReport.productionDate)}</p>
    </Modal>}
    {correction && unlocked && <ShiftCorrectionDialog edit={correction} employees={data.employees} onClose={() => setCorrection(undefined)} />}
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
