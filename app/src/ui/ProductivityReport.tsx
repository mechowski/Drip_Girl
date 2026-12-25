import { useEffect, useMemo, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { formatNumber } from '@/domain/calculations'
import { isIsoDate } from '@/domain/dateFormat'
import { employeeProductivity, moscowDayKey, type ProductivityPeriodType, type ProductivitySummary } from '@/domain/productivity'
import { buildProductivityWorkbook, productivityFileName, productivityPeriodLabel, XLSX_MIME_TYPE } from '@/domain/productivityWorkbook'
import { compositionKindLabel } from '@/domain/compositions'
import type { AppData } from '@/hooks/useAppData'
import { serverCommand, serverMode } from '@/persistence/remote'
import { Button, Field } from './components'
import { DateField } from './DateField'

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
  const dateValid = isIsoDate(date)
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
      <DateField label="Дата" required value={date} onChange={(value) => { setDate(value); invalidate() }} />
      <Field label="Сотрудник"><select className="field-control" value={employeeId} onChange={(event) => { setEmployeeId(event.target.value); invalidate() }}>
        <option value="">Все</option>{data.employees.filter((row) => !row.isDemo).map((row) =>
          <option key={row.id} value={row.id}>{row.lastName} {row.firstName}{row.active ? '' : ' · отключён'}</option>)}
      </select></Field>
      {isServer && <Button type="button" variant="secondary" disabled={loading || !dateValid} onClick={invalidate}>
        <RefreshCw size={17} aria-hidden="true" />Обновить
      </Button>}
    </div>
    {response?.error && <p role="alert" className="text-sm text-danger">{response.error}</p>}
    {loading && <p role="status" className="text-sm text-muted">Загружаем выработку…</p>}
    {summary && <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">{period === 'day' ? 'Московское время (МСК)' : productivityPeriodLabel(summary)}</p>
        {!loading && !summary.employees.length && <p id="export-reason" className="text-sm text-muted">За этот период нет выработки — выгрузка в Excel недоступна.</p>}
        <Button aria-describedby={!loading && !summary.employees.length ? 'export-reason' : undefined} disabled={loading || !summary.employees.length} onClick={() => downloadWorkbook(summary)}>
          <Download size={17} aria-hidden="true" />Скачать Excel (.xlsx)
        </Button>
      </div>
      <div className="report-ledger">
        <table className="stock-table" aria-label="Выработка за период">
          <thead><tr><th scope="col">Сотрудник</th><th scope="col">Изготовлено дрипов</th><th scope="col">Собрано наборов</th><th scope="col">Дрипов в наборах</th></tr></thead>
          <tbody>{summary.employees.map(row => <tr key={row.employeeId}>
            <th scope="row">{row.name ?? 'Неизвестный сотрудник'}{row.name && !row.active ? ' · отключён' : ''}
              {Object.entries(summary.byFormat[row.employeeId] ?? {}).map(([kind, count]) => <span key={kind} className="block text-sm font-normal text-muted">{compositionKindLabel(kind, data.settings)}: {formatNumber(count)} наб.</span>)}
            </th>
            <td><span>Изготовлено дрипов</span>{formatNumber(row.producedDrips)}</td>
            <td><span>Собрано наборов</span>{formatNumber(row.assembledSets)}</td>
            <td><span>Дрипов в наборах</span>{formatNumber(row.assembledDrips)}</td>
          </tr>)}</tbody>
          <tfoot><tr>
            <th scope="row">Итого</th>
            <td><span>Изготовлено дрипов</span>{formatNumber(summary.totals.producedDrips)}</td>
            <td><span>Собрано наборов</span>{formatNumber(summary.totals.assembledSets)}</td>
            <td><span>Дрипов в наборах</span>{formatNumber(summary.totals.assembledDrips)}</td>
          </tr></tfoot>
        </table>
      </div>
    </div>}
  </div>
}
