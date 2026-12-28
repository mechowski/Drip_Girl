import { useEffect, useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import { formatNumber } from '@/domain/calculations'
import { employeeProductivity, type ProductivityOptions, type ProductivitySummary } from '@/domain/productivity'
import { buildProductivityWorkbook, productivityFileName, productivityPeriodLabel, XLSX_MIME_TYPE } from '@/domain/productivityWorkbook'
import { compositionKindLabel } from '@/domain/compositions'
import type { AppData } from '@/hooks/useAppData'
import { serverCommand, serverMode } from '@/persistence/remote'
import { Button } from './components'

function downloadWorkbook(summary: ProductivitySummary) {
  const url = URL.createObjectURL(new Blob([buildProductivityWorkbook(summary)], { type: XLSX_MIME_TYPE }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = productivityFileName(summary)
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ProductivityReport({ data, date, endDate, employeeId }: {
  data: AppData; date: string; endDate: string; employeeId: string
}) {
  const options = useMemo<ProductivityOptions>(() => ({
    period: date === endDate ? 'day' : 'range', date, endDate, employeeId: employeeId || undefined,
  }), [date, endDate, employeeId])
  const [loaded, setLoaded] = useState<{ options: ProductivityOptions; summary?: ProductivitySummary; error?: string }>()
  const isServer = serverMode()
  const localSummary = useMemo(() => isServer ? undefined : employeeProductivity(data, options), [isServer, data, options])

  useEffect(() => {
    if (!isServer) return
    let cancelled = false
    serverCommand<ProductivitySummary>('readProductivity', [options])
      .then((summary) => { if (!cancelled) setLoaded({ options, summary }) })
      .catch((reason) => {
        if (!cancelled) setLoaded({ options, error: reason instanceof Error ? reason.message : 'Не удалось загрузить выработку' })
      })
    return () => { cancelled = true }
  }, [isServer, options])

  // Выгружается только результат, загруженный с текущими фильтрами:
  // при их смене до конца загрузки кнопка недоступна.
  const response = loaded?.options === options ? loaded : undefined
  const summary = isServer ? response?.summary : localSummary
  const loading = isServer && !response

  return <div className="grid gap-4">
    {response?.error && <p role="alert" className="text-sm text-danger">{response.error}</p>}
    {loading && <p role="status" className="text-sm text-muted">Загружаем выработку…</p>}
    {summary && <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">{options.period === 'day' ? 'Московское время (МСК)' : productivityPeriodLabel(summary)}</p>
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
