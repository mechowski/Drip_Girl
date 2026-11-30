import { useEffect, useMemo, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { formatNumber } from '@/domain/calculations'
import { isCalendarDate } from '@/domain/calendar'
import { employeeProductivity, moscowDayKey, type ProductivityPeriodType, type ProductivitySummary } from '@/domain/productivity'
import { buildProductivityWorkbook, productivityFileName, productivityPeriodLabel, XLSX_MIME_TYPE } from '@/domain/productivityWorkbook'
import type { AppData } from '@/hooks/useAppData'
import { serverCommand, serverMode } from '@/persistence/remote'
import { Button, Field, Input } from './components'

const formatLabels: Record<string, string> = { x16: '×16', x30: '×30', x6: '×6', mega6: 'Мега ×6', subscription: 'Подписка', limit: 'Лимита', unknown: 'Формат неизвестен' }

function downloadWorkbook(summary: ProductivitySummary) {
  const url = URL.createObjectURL(new Blob([buildProductivityWorkbook(summary)], { type: XLSX_MIME_TYPE }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = productivityFileName(summary)
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ProductivityReport({ data }: { data: AppData }) {
  const [period, setPeriod] = useState<ProductivityPeriodType>('day')
  const [date, setDate] = useState(() => moscowDayKey(new Date().toISOString()))
  const [employeeId, setEmployeeId] = useState('')
  const [loaded, setLoaded] = useState<{ revision: number; summary?: ProductivitySummary; error?: string }>()
  const [revision, setRevision] = useState(0)
  const invalidate = () => setRevision((value) => value + 1)
  const isServer = serverMode()
  // В серверном режиме снимок обновляется по таймеру; пересчёт выработки
  // привязан только к фильтрам, локальный режим пересчитывает из снимка сразу.
  const localData = isServer ? undefined : data
  const dateValid = isCalendarDate(date)
  const localSummary = useMemo(() => localData && dateValid
    ? employeeProductivity(localData, { period, date, employeeId: employeeId || undefined })
    : undefined, [localData, dateValid, period, date, employeeId])

  useEffect(() => {
    if (!isServer || !dateValid) return
    const options = { period, date, employeeId: employeeId || undefined }
    let cancelled = false
    serverCommand<ProductivitySummary>('readProductivity', [options])
      .then((summary) => { if (!cancelled) setLoaded({ revision, summary }) })
      .catch((reason) => {
        if (!cancelled) setLoaded({ revision, error: reason instanceof Error ? reason.message : 'Не удалось загрузить выработку' })
      })
    return () => { cancelled = true }
  }, [isServer, dateValid, period, date, employeeId, revision])

  // Выгружается только результат, загруженный с текущими фильтрами:
  // при их смене до конца загрузки кнопка недоступна.
  const response = dateValid && loaded?.revision === revision ? loaded : undefined
  const summary = isServer ? response?.summary : localSummary
  const loading = isServer && dateValid && !response

  return <div className="grid gap-4">
    <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
      <Field label="Период"><select className="field-control" value={period} onChange={(event) => { setPeriod(event.target.value as ProductivityPeriodType); invalidate() }}>
        <option value="day">День</option><option value="week">Неделя</option><option value="month">Месяц</option>
      </select></Field>
      <Field label="Дата"><Input type="date" required value={date} onChange={(event) => { setDate(event.target.value); invalidate() }} /></Field>
      <Field label="Сотрудник"><select className="field-control" value={employeeId} onChange={(event) => { setEmployeeId(event.target.value); invalidate() }}>
        <option value="">Все</option>{data.employees.filter((row) => !row.isDemo).map((row) =>
          <option key={row.id} value={row.id}>{row.lastName} {row.firstName}{row.active ? '' : ' · отключён'}</option>)}
      </select></Field>
      {isServer && <Button type="button" variant="secondary" disabled={loading || !dateValid} onClick={invalidate}>
        <RefreshCw size={17} aria-hidden="true" />Обновить
      </Button>}
    </div>
    {!dateValid && <p role="alert" className="text-sm text-danger">Укажите корректную дату в формате ГГГГ-ММ-ДД.</p>}
    {response?.error && <p role="alert" className="text-sm text-danger">{response.error}</p>}
    {loading && <p role="status" className="text-sm text-muted">Загружаем выработку…</p>}
    {summary && <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">{productivityPeriodLabel(summary)}</p>
        <Button disabled={loading || !summary.employees.length} onClick={() => downloadWorkbook(summary)}>
          <Download size={17} aria-hidden="true" />Скачать Excel (.xlsx)
        </Button>
      </div>
      <div className="grid gap-3 rounded-md bg-secondary p-4 sm:grid-cols-3">
        <div>
          <p className="text-sm text-muted">Дрипов в наборах</p>
          <p className="mt-1 text-3xl font-bold text-accent-foreground">{formatNumber(summary.totals.assembledDrips)}</p>
        </div>
        <div>
          <p className="text-sm text-muted">Изготовлено дрипов</p>
          <p className="mt-1 text-2xl font-semibold">{formatNumber(summary.totals.producedDrips)}</p>
        </div>
        <div>
          <p className="text-sm text-muted">Собрано наборов</p>
          <p className="mt-1 text-2xl font-semibold">{formatNumber(summary.totals.assembledSets)}</p>
        </div>
      </div>
      {summary.employees.length ? <ul className="grid gap-2">{summary.employees.map((row) => <li key={row.employeeId} className="grid gap-1 break-words rounded-md border p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <strong>{row.name ?? 'Неизвестный сотрудник'}{row.name && !row.active ? ' · отключён' : ''}</strong>
          <span className="font-semibold text-accent-foreground">Дрипов в наборах: {formatNumber(row.assembledDrips)}</span>
        </div>
        <span className="text-sm text-muted">
          {row.producedDrips > 0 && <>Изготовлено: {formatNumber(row.producedDrips)} шт.{row.assembledSets > 0 ? ' · ' : ''}</>}
          {row.assembledSets > 0 && <>Собрано: {formatNumber(row.assembledSets)} наб.</>}
        </span>
        {Object.entries(summary.byFormat[row.employeeId] ?? {}).map(([kind, count]) => <span key={kind} className="text-sm text-muted">{formatLabels[kind] ?? kind}: {formatNumber(count)} наб.</span>)}
      </li>)}</ul> : <p className="text-sm text-muted">За этот период нет выработки — выгрузка в Excel недоступна.</p>}
    </div>}
  </div>
}
