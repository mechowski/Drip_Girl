import { useState, type FormEvent } from 'react'
import { formatNumber } from '@/domain/calculations'
import { isIsoDate } from '@/domain/dateFormat'
import { moscowDayKey } from '@/domain/productivity'
import { serverCommand } from '@/persistence/remote'
import { MOYSKLAD_SOURCE_KINDS, MOYSKLAD_SOURCE_LABELS } from '@/domain/moySkladSources'
import type { MoySkladSourceKind, MoySkladSources } from '@/domain/types'
import { DateField } from './DateField'
import { Button, Field } from './components'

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

export function MoySkladHistory({ sources, onConfigure }: { sources?: MoySkladSources; onConfigure: () => void }) {
  const [kind, setKind] = useState<'stock' | 'turnover'>('stock')
  const [category, setCategory] = useState<MoySkladSourceKind>(() =>
    MOYSKLAD_SOURCE_KINDS.find(kind => sources?.[kind]?.storeIds.length) ?? 'drips')
  const [from, setFrom] = useState(() => moscowDayKey(new Date().toISOString()))
  const [to, setTo] = useState(from)
  const [result, setResult] = useState<{ kind: typeof kind; rows: HistoryRow[] }>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const storeCount = sources?.[category]?.storeIds.length ?? 0
  const fromValid = isIsoDate(from)
  const toValid = isIsoDate(to)
  const rangeError = kind === 'turnover' && fromValid && toValid && to < from ? 'Конец периода не может быть раньше начала' : ''
  const datesValid = fromValid && (kind === 'stock' || (toValid && !rangeError))
  async function load(event: FormEvent) {
    event.preventDefault()
    if (!storeCount || loading || !datesValid) return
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
      <Field label="Товары"><select className="field-control" value={category} disabled={loading} onChange={event => {
        setCategory(event.target.value as MoySkladSourceKind)
        setResult(undefined)
        setError('')
      }}>
        {MOYSKLAD_SOURCE_KINDS.map(kind => <option key={kind} value={kind}>{MOYSKLAD_SOURCE_LABELS[kind]}</option>)}
      </select></Field>
      <DateField label={kind === 'stock' ? 'Дата' : 'Начало периода'} required value={from} onChange={setFrom} />
      {kind === 'turnover' && <DateField label="Конец периода" required value={to} onChange={setTo} error={rangeError || undefined} />}
      <div className="self-end"><Button disabled={loading || !storeCount}>{loading ? 'Загружаем…' : 'Показать'}</Button></div>
    </form>
    {storeCount ? <p className="text-sm text-muted">Складов в отчёте: {storeCount}</p> : <div className="grid gap-2">
      <p className="text-sm">Для категории «{MOYSKLAD_SOURCE_LABELS[category]}» ещё нет сохранённых складов.</p>
      <div><Button type="button" variant="secondary" size="sm" onClick={onConfigure}>Выбрать склады</Button></div>
    </div>}
    {error && <p role="alert">{error}</p>}
    {result && (result.rows.length ? <ul className="grid gap-2">{result.rows.map(row => <li key={row.id + '/' + row.storeId} className="grid gap-1 break-words rounded-md border p-3">
      <strong>{row.name}</strong><span className="text-sm text-muted">{[row.article, row.unit, 'Склад ' + row.storeId].filter(Boolean).join(' · ')}</span>
      {result.kind === 'stock' ? <span>Остаток: {amount(row.quantity)}</span> :
        <span>На начало: {amount(row.opening)} · Приход: {amount(row.income)} · Расход: {amount(row.outcome)} · На конец: {amount(row.closing)}</span>}
    </li>)}</ul> : <p>За выбранный период строк отчёта нет.</p>)}
  </div>
}
