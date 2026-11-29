import { useState, type FormEvent } from 'react'
import { formatNumber } from '@/domain/calculations'
import { employeeProductivity, moscowDayKey, type ProductivityPeriodType, type ProductivitySummary } from '@/domain/productivity'
import type { AppData } from '@/hooks/useAppData'
import { serverCommand, serverMode } from '@/persistence/remote'
import { Button, Field, Input } from './components'

const formatLabels: Record<string, string> = { x16: '×16', x30: '×30', x6: '×6', mega6: 'Мега ×6', subscription: 'Подписка', limit: 'Лимита', unknown: 'Формат неизвестен' }

export function ProductivityReport({ data }: { data: AppData }) {
  const [period, setPeriod] = useState<ProductivityPeriodType>('day')
  const [date, setDate] = useState(() => moscowDayKey(new Date().toISOString()))
  const [employeeId, setEmployeeId] = useState('')
  const [result, setResult] = useState<ProductivitySummary>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function load(event: FormEvent) {
    event.preventDefault()
    setLoading(true)
    setError('')
    const options = { period, date, employeeId: employeeId || undefined }
    try {
      setResult(serverMode() ? await serverCommand<ProductivitySummary>('readProductivity', [options])
        : employeeProductivity(data, options))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось загрузить выработку')
    } finally { setLoading(false) }
  }

  return <div className="grid gap-4">
    <form className="grid gap-3 md:grid-cols-3" onSubmit={event => void load(event)}>
      <Field label="Период"><select className="field-control" value={period} onChange={event => setPeriod(event.target.value as ProductivityPeriodType)}>
        <option value="day">День</option><option value="week">Неделя</option><option value="month">Месяц</option>
      </select></Field>
      <Field label="Дата"><Input type="date" required value={date} onChange={event => setDate(event.target.value)} /></Field>
      <Field label="Сотрудник"><select className="field-control" value={employeeId} onChange={event => setEmployeeId(event.target.value)}>
        <option value="">Все</option>{data.employees.filter(row => !row.isDemo).map(row =>
          <option key={row.id} value={row.id}>{row.lastName} {row.firstName}{row.active ? '' : ' · отключён'}</option>)}
      </select></Field>
      <div><Button disabled={loading}>{loading ? 'Загружаем…' : 'Показать'}</Button></div>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <div className="grid gap-4">
      <p className="text-sm text-muted">{result.period.from} — {result.period.to} · Europe/Moscow</p>
      <p>Всего: {formatNumber(result.totals.producedDrips)} дрипов изготовлено · {formatNumber(result.totals.assembledSets)} наборов собрано · {formatNumber(result.totals.assembledDrips)} дрипов в наборах</p>
      {result.employees.length ? <ul className="grid gap-2">{result.employees.map(row => <li key={row.employeeId} className="grid gap-1 break-words rounded-md border p-3">
        <strong>{row.name ?? 'Неизвестный сотрудник'}{row.name && !row.active ? ' · отключён' : ''}</strong>
        {row.producedDrips > 0 && <span>Изготовлено: {formatNumber(row.producedDrips)} шт.</span>}
        {row.assembledSets > 0 && <span>Собрано: {formatNumber(row.assembledSets)} наб. · {formatNumber(row.assembledDrips)} дрипов</span>}
        {Object.entries(result.byFormat[row.employeeId] ?? {}).map(([kind, count]) => <span key={kind}>{formatLabels[kind] ?? kind}: {formatNumber(count)} наб.</span>)}
      </li>)}</ul> : <p>За этот период нет выработки.</p>}
    </div>}
  </div>
}
