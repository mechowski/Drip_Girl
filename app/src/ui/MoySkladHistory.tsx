import { useState, type FormEvent } from 'react'
import { formatNumber } from '@/domain/calculations'
import { moscowDayKey } from '@/domain/productivity'
import { serverCommand } from '@/persistence/remote'
import type { MoySkladSources } from '@/domain/types'
import { Button, Field, Input } from './components'

interface HistoryRow {
  id: string
  storeId: string
  name: string
  article: string
  unit: string
  quantity?: number | null
  opening?: number | null
  income?: number | null
  outcome?: number | null
  closing?: number | null
}

const amount = (value?: number | null) => value == null ? 'Нет данных' : formatNumber(value)

export function MoySkladHistory({ sources }: { sources?: MoySkladSources }) {
  const [kind, setKind] = useState<'stock' | 'turnover'>('stock')
  const [category, setCategory] = useState<keyof MoySkladSources>('drips')
  const [from, setFrom] = useState(() => moscowDayKey(new Date().toISOString()))
  const [to, setTo] = useState(from)
  const [result, setResult] = useState<{ kind: typeof kind; rows: HistoryRow[] }>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  async function load(event: FormEvent) {
    event.preventDefault()
    setLoading(true)
    setResult(undefined)
    setError('')
    try {
      setResult({ kind, rows: await serverCommand<HistoryRow[]>('readMoySkladHistory', [{ kind, category, from, to }]) })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось загрузить отчёт')
    } finally { setLoading(false) }
  }

  return <div className="grid gap-4">
    <form className="grid gap-3 md:grid-cols-2" onSubmit={event => void load(event)}>
      <Field label="Отчёт"><select className="field-control" value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
        <option value="stock">Остаток на дату</option><option value="turnover">Обороты за период</option>
      </select></Field>
      <Field label="Товары"><select className="field-control" value={category} onChange={event => setCategory(event.target.value as typeof category)}>
        <option value="drips">Дрипы</option><option value="sets">Готовые наборы</option>
      </select></Field>
      <Field label={kind === 'stock' ? 'Дата' : 'Начало периода'}><Input type="date" required value={from} onChange={event => setFrom(event.target.value)} /></Field>
      {kind === 'turnover' && <Field label="Конец периода"><Input type="date" min={from} required value={to} onChange={event => setTo(event.target.value)} /></Field>}
      <div><Button disabled={loading || !sources?.[category]?.storeIds.length}>{loading ? 'Загружаем…' : 'Показать'}</Button></div>
    </form>
    {!sources?.[category]?.storeIds.length && <p>Сохраните склады в настройках МоегоСклада.</p>}
    {error && <p role="alert">{error}</p>}
    {result && (result.rows.length ? <ul className="grid gap-2">{result.rows.map(row => <li key={row.id + '/' + row.storeId} className="grid gap-1 break-words rounded-md border p-3">
      <strong>{row.name}</strong><span className="text-sm text-muted">{[row.article, row.unit, 'Склад ' + row.storeId].filter(Boolean).join(' · ')}</span>
      {result.kind === 'stock' ? <span>Остаток: {amount(row.quantity)}</span> :
        <span>На начало: {amount(row.opening)} · Приход: {amount(row.income)} · Расход: {amount(row.outcome)} · На конец: {amount(row.closing)}</span>}
    </li>)}</ul> : <p>За выбранный период строк отчёта нет.</p>)}
  </div>
}
