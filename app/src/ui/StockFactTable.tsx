import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { formatNumber } from '@/domain/calculations'
import { formatDateTimeRu, isIsoDate } from '@/domain/dateFormat'
import { moySkladStockAvailability, type MoySkladStockProductAvailability } from '@/domain/moySkladStockAvailable'
import { nextStockSort, sortStockRows, type StockSortState } from '@/domain/stockSorting'
import { formatStockFactDate, normalizeStockFact, stockFactAmounts, stockFactType, type StockFactAmounts } from '@/domain/stockFacts'
import type { StockFact } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import { refreshMoySklad, updateStockFact } from '@/persistence/actions'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { moySkladSkuReport } from '@/persistence/moySkladSku'
import { serverCommand, serverMode } from '@/persistence/remote'
import { DateField } from './DateField'
import { MoySkladAvailabilityBreakdown } from './MoySkladSkuStock'
import { Button, Card, Field, Input, Modal } from './components'

type StockRow = MoySkladSkuReport['rows'][number]
type ReadyCategory = 'sets' | 'smolProducts'
const READY_CATEGORIES: readonly ReadyCategory[] = ['sets', 'smolProducts']
const READY_CATEGORY_LABELS: Record<ReadyCategory, string> = {
  sets: 'Наборы дрипов', smolProducts: 'Готовая продукция СМОЛ',
}
type FactSortKey = 'type' | 'name' | 'workshop' | 'workshopDate' | 'workshopAddress' | 'warehouse' | 'warehouseDate' | 'warehouseAddress' | 'ms' | 'total'
type FactSortColumn = { key: FactSortKey; label: string; numeric?: boolean }
const FACT_SORT_COLUMNS: readonly FactSortColumn[] = [
  { key: 'type', label: 'Тип' },
  { key: 'name', label: 'Наименование' },
  { key: 'workshop', label: 'Сток цех', numeric: true },
  { key: 'workshopDate', label: 'Дата · цех' },
  { key: 'workshopAddress', label: 'Адрес · цех' },
  { key: 'warehouse', label: 'Кол-во дальний', numeric: true },
  { key: 'warehouseDate', label: 'Дата · дальний' },
  { key: 'warehouseAddress', label: 'Адрес · дальний' },
  { key: 'ms', label: 'Кол-во по МС', numeric: true },
  { key: 'total', label: 'Итого на утро', numeric: true },
]
const FACT_SORT_KEYS = FACT_SORT_COLUMNS.map(column => column.key)

type FactRow = {
  row: StockRow
  fact: StockFact
  type: string
  availability?: MoySkladStockProductAvailability
  amounts: StockFactAmounts
}

const moment = (value: string) => { const text = formatDateTimeRu(value); return text ? `${text} МСК` : '' }
const amountLabel = (value: number | null) => value === null ? 'Нет данных' : `${formatNumber(value)} шт.`
const dateOrEmpty = (value?: string) => value && isIsoDate(value) ? value : ''
const factUnit = (row: StockRow) => row.categories.includes('sets') ? 'наб.' : row.unit || 'шт.'

function FactSortHeader({ column, sort, onSort }: {
  column: FactSortColumn; sort: StockSortState<FactSortKey> | null; onSort: (key: FactSortKey) => void
}) {
  const active = sort?.key === column.key
  const ariaSort = active && sort ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'
  return <th scope="col" aria-sort={ariaSort} className={column.numeric ? 'num' : undefined}>
    <button type="button" onClick={() => onSort(column.key)}
      className={`hidden min-h-9 w-full items-center gap-1 font-semibold min-[901px]:inline-flex ${column.numeric ? 'justify-end' : 'justify-start'}`}>
      {column.label}
      {active && sort
        ? sort.direction === 'asc'
          ? <ArrowUp size={15} aria-hidden="true" />
          : <ArrowDown size={15} aria-hidden="true" />
        : <ArrowUpDown size={15} className="text-muted" aria-hidden="true" />}
    </button>
  </th>
}

function WorkshopQuantityCell({ row, fact }: { row: StockRow; fact: StockFact }) {
  const saved = fact.workshopQuantity
  const [draft, setDraft] = useState(saved === undefined ? '' : String(saved))
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  useEffect(() => { setDraft(saved === undefined ? '' : String(saved)) }, [saved])

  async function save() {
    if (saving.current) return
    const text = draft.trim()
    let next: number | undefined
    if (text !== '') {
      const value = Number(text)
      if (!Number.isSafeInteger(value) || value < 0) {
        toast.error('Фактическое количество в цеху должно быть целым неотрицательным числом')
        setDraft(saved === undefined ? '' : String(saved))
        return
      }
      next = value
    }
    if (next === saved) {
      setDraft(next === undefined ? '' : String(next))
      return
    }
    saving.current = true
    setBusy(true)
    try {
      await updateStockFact(row.id, { ...fact, workshopQuantity: next })
      toast.success('Факт в цеху сохранён')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось сохранить факт в цеху')
      setDraft(saved === undefined ? '' : String(saved))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return <Input className="field-control compact stock-fact-input" type="number" min={0} step={1} inputMode="numeric"
    aria-label={`Факт в цеху: ${row.name}`} value={draft} disabled={busy}
    onChange={event => setDraft(event.target.value)}
    onBlur={() => void save()}
    onKeyDown={event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        event.currentTarget.blur()
      }
    }} />
}

function StockFactCard({ row, fact, amountMs, availability, onClose }: {
  row: StockRow; fact: StockFact; amountMs: number | null; availability?: MoySkladStockProductAvailability; onClose: () => void
}) {
  const [quantity, setQuantity] = useState(fact.workshopQuantity === undefined ? '' : String(fact.workshopQuantity))
  const [workshopDate, setWorkshopDate] = useState(() => dateOrEmpty(fact.workshopDate))
  const [workshopAddress, setWorkshopAddress] = useState(fact.workshopAddress ?? '')
  const [warehouseDate, setWarehouseDate] = useState(() => dateOrEmpty(fact.warehouseDate))
  const [warehouseAddress, setWarehouseAddress] = useState(fact.warehouseAddress ?? '')
  const [workshopDateValid, setWorkshopDateValid] = useState(true)
  const [warehouseDateValid, setWarehouseDateValid] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setQuantity(fact.workshopQuantity === undefined ? '' : String(fact.workshopQuantity))
  }, [fact.workshopQuantity])
  const previewQuantity = /^\d+$/.test(quantity.trim()) ? Number(quantity.trim()) : undefined
  const preview = stockFactAmounts(amountMs, previewQuantity)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (!workshopDateValid || !warehouseDateValid) return
    if ((workshopDate !== '' && !isIsoDate(workshopDate)) || (warehouseDate !== '' && !isIsoDate(warehouseDate))) return
    let workshopQuantity: number | undefined
    if (quantity.trim() !== '') {
      const value = Number(quantity.trim())
      if (!Number.isSafeInteger(value) || value < 0) {
        setError('Фактическое количество в цеху должно быть целым неотрицательным числом')
        return
      }
      workshopQuantity = value
    }
    setBusy(true)
    try {
      const next = normalizeStockFact({
        workshopQuantity, workshopDate, workshopAddress, warehouseDate, warehouseAddress,
      })
      await updateStockFact(row.id, next)
      toast.success('Карточка товара сохранена')
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сохранить карточку товара')
    } finally { setBusy(false) }
  }

  return <Modal title={row.name} onClose={() => { if (!busy) onClose() }}>
    <form className="grid gap-4" onSubmit={event => void submit(event)}>
      <div>
        <h3 className="font-semibold">Карточка товара</h3>
        <p className="text-sm text-muted">{stockFactType(row)}{row.article ? ` · ${row.article}` : ''}</p>
      </div>
      <div className="stock-fact-summary">
        <div><span>Кол-во по МС</span><strong>{amountLabel(preview.ms)}</strong></div>
        <div><span>Факт в цеху</span><strong>{amountLabel(preview.workshop)}</strong></div>
        <div><span>Дальний склад</span><strong>{amountLabel(preview.warehouse)}</strong></div>
        <div><span>Итого на утро</span><strong>{amountLabel(preview.total)}</strong></div>
      </div>
      {preview.overMs && <p className="notice">Факт в цеху больше остатка МоегоСклада. Дальний склад рассчитан как 0.</p>}
      {availability && <details className="text-sm">
        <summary className="cursor-pointer font-semibold">Как посчитан остаток МойСклад</summary>
        <div className="mt-2">
          <MoySkladAvailabilityBreakdown availability={availability} unit={factUnit(row)} />
        </div>
      </details>}
      <div className="form-grid">
        <Field label="Фактическое количество в цеху">
          <Input type="number" min={0} step={1} inputMode="numeric" value={quantity}
            onChange={event => setQuantity(event.target.value)} placeholder="Например, 15" />
        </Field>
        <DateField label="Дата · цех" value={workshopDate} onChange={setWorkshopDate} onValidityChange={setWorkshopDateValid} />
        <Field label="Адрес · цех">
          <Input type="text" value={workshopAddress} maxLength={120} placeholder="Например, A2"
            onChange={event => setWorkshopAddress(event.target.value)} />
        </Field>
        <DateField label="Дата · дальний склад" value={warehouseDate} onChange={setWarehouseDate} onValidityChange={setWarehouseDateValid} />
        <Field label="Адрес · дальний склад">
          <Input type="text" value={warehouseAddress} maxLength={120} placeholder="Например, EA4"
            onChange={event => setWarehouseAddress(event.target.value)} />
        </Field>
      </div>
      {error && <p className="text-danger" role="alert">{error}</p>}
      <div className="modal-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Отмена</Button>
        <Button disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить карточку'}</Button>
      </div>
    </form>
  </Modal>
}

export function StockFactTable({ data }: { data: AppData }) {
  const [params, setParams] = useSearchParams()
  const [category, setCategory] = useState<'all' | ReadyCategory>('all')
  const [typeFilter, setTypeFilter] = useState('')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [refreshing, setRefreshing] = useState(false)
  const report = useMemo(() => moySkladSkuReport(data), [data])
  const availability = useMemo(() => moySkladStockAvailability(data), [data])
  const facts = useMemo(() => data.settings.stockFacts ?? {}, [data.settings.stockFacts])
  const rawSort = params.get('sort')
  const sort: StockSortState<FactSortKey> | null = FACT_SORT_KEYS.includes(rawSort as FactSortKey)
    ? { key: rawSort as FactSortKey, direction: params.get('dir') === 'desc' ? 'desc' : 'asc' }
    : null
  const readyRows: FactRow[] = useMemo(() => report.rows
    .filter(row => READY_CATEGORIES.some(categoryName => row.categories.includes(categoryName)))
    .map(row => {
      const fact = facts[row.id] ?? {}
      const productAvailability = availability.products.get(row.id)
      return {
        row, fact, type: stockFactType(row), availability: productAvailability,
        amounts: stockFactAmounts(productAvailability?.total ?? null, fact.workshopQuantity),
      }
    }), [availability, facts, report])
  const types = [...new Set(readyRows.map(entry => entry.type))].sort((left, right) => left.localeCompare(right, 'ru'))
  const query = search.trim().toLocaleLowerCase('ru')
  const filteredRows = readyRows.filter(({ row, type }) =>
    (category === 'all' || row.categories.includes(category))
    && (!typeFilter || type === typeFilter)
    && (!query || [row.name, row.article].some(value => value.toLocaleLowerCase('ru').includes(query))))
  const sortValue = (entry: FactRow, key: FactSortKey): unknown => {
    if (key === 'type') return entry.type
    if (key === 'name') return entry.row.name
    if (key === 'workshop') return entry.fact.workshopQuantity ?? null
    if (key === 'workshopDate') return entry.fact.workshopDate ?? null
    if (key === 'workshopAddress') return entry.fact.workshopAddress ?? null
    if (key === 'warehouse') return entry.amounts.warehouse
    if (key === 'warehouseDate') return entry.fact.warehouseDate ?? null
    if (key === 'warehouseAddress') return entry.fact.warehouseAddress ?? null
    if (key === 'ms') return entry.amounts.ms
    return entry.amounts.total
  }
  const sortedRows = sort
    ? sortStockRows(filteredRows, entry => sortValue(entry, sort.key), sort.direction, entry => entry.row.id)
    : [...filteredRows].sort((left, right) => left.type.localeCompare(right.type, 'ru')
      || left.row.name.localeCompare(right.row.name, 'ru') || left.row.id.localeCompare(right.row.id, 'ru'))
  const selectedEntry = selectedId ? readyRows.find(entry => entry.row.id === selectedId) : undefined
  const configured = READY_CATEGORIES.some(categoryName => {
    const source = data.settings.moySkladSources?.[categoryName]
    return Boolean(source?.groups.length && source.storeIds.length)
  })
  const filtersActive = Boolean(search || typeFilter || category !== 'all')

  function changeSort(key: FactSortKey) {
    const next = nextStockSort(sort, key)
    const nextParams = new URLSearchParams(params)
    nextParams.set('sort', next.key)
    nextParams.set('dir', next.direction)
    setParams(nextParams)
  }
  function changeSortFromValue(value: string) {
    const nextParams = new URLSearchParams(params)
    if (!value) {
      nextParams.delete('sort')
      nextParams.delete('dir')
    } else {
      const [key, direction] = value.split(':')
      nextParams.set('sort', key)
      nextParams.set('dir', direction === 'desc' ? 'desc' : 'asc')
    }
    setParams(nextParams)
  }
  function resetFilters() {
    setCategory('all')
    setTypeFilter('')
    setSearch('')
  }

  async function refresh() {
    setRefreshing(true)
    try {
      if (serverMode()) {
        const result = await serverCommand<MoySkladSkuReport & { refreshError?: string }>('refreshMoySkladSkuStock', [])
        if (result?.refreshError) throw new Error(result.refreshError)
      } else {
        await refreshMoySklad(true)
      }
      toast.success('Остатки обновлены')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось обновить остатки')
    } finally { setRefreshing(false) }
  }

  return <Card className="grid gap-3 mb-5">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="font-semibold">Факт по товарам</h2>
        <p className="text-sm text-muted">Факт в цеху вводится вручную; дальний склад считается как остаток МоегоСклада и добавка Дриповщицы минус факт в цеху.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {serverMode() && <Button size="sm" variant="secondary" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? 'Обновляем…' : 'Обновить остатки по товарам'}
        </Button>}
        {report.snapshotAt && <span className="text-sm text-muted">Снимок {moment(report.snapshotAt)}{report.staleSnapshot && ' · настройки изменились'}</span>}
      </div>
    </div>
    {!configured && <p className="text-sm">Выберите группы и склады для готовых наборов и готовой продукции СМОЛ.{' '}
      <Link to="/admin?section=moysklad" className="underline">Настройки МоегоСклада</Link>
    </p>}
    {!report.snapshotAt && <p className="text-sm text-muted">Снимок остатков ещё не загружен.</p>}
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm font-medium">Категория
        <select className="field-control compact" value={category} onChange={event => setCategory(event.target.value as 'all' | ReadyCategory)}>
          <option value="all">Все готовые товары</option>
          {READY_CATEGORIES.map(value => <option key={value} value={value}>{READY_CATEGORY_LABELS[value]}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-medium">Тип
        <select className="field-control compact" value={typeFilter} onChange={event => setTypeFilter(event.target.value)}>
          <option value="">Все типы</option>
          {types.map(type => <option key={type}>{type}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 flex-1 basis-56 gap-1 text-sm font-medium">Поиск по товарам
        <Input type="search" placeholder="Название или артикул" aria-describedby="stock-search-help" value={search} onChange={event => setSearch(event.target.value)} />
        <span id="stock-search-help" className="text-sm font-normal text-muted">Название или артикул</span>
      </label>
      {filtersActive && <Button type="button" variant="secondary" onClick={resetFilters}>Сбросить фильтры</Button>}
    </div>
    <label className="grid gap-1 text-sm font-medium min-[901px]:hidden">Сортировка
      <select className="field-control compact" aria-label="Сортировка факта" value={sort ? `${sort.key}:${sort.direction}` : ''} onChange={event => changeSortFromValue(event.target.value)}>
        <option value="">По умолчанию</option>
        {FACT_SORT_COLUMNS.flatMap(column => [
          <option key={`${column.key}:asc`} value={`${column.key}:asc`}>{column.label} · по возрастанию</option>,
          <option key={`${column.key}:desc`} value={`${column.key}:desc`}>{column.label} · по убыванию</option>,
        ])}
      </select>
    </label>
    {sortedRows.length ? <div className="stock-fact-scroll">
      <table className="stock-fact-table" aria-label="Факт по товарам">
        <thead>
          <tr>
            {FACT_SORT_COLUMNS.map(column => <FactSortHeader key={column.key} column={column} sort={sort} onSort={changeSort} />)}
          </tr>
        </thead>
        <tbody>
          {sortedRows.map(({ row, fact, type, amounts }) => <tr key={row.id}>
            <td data-label="Тип" className="stock-fact-cell-type">{type}</td>
            <td data-label="Наименование" className="stock-fact-cell-name">
              <button type="button" className="stock-fact-name" aria-label={`Открыть карточку товара: ${row.name}`}
                onClick={() => setSelectedId(row.id)}>{row.name}</button>
              {row.article && <span className="stock-fact-meta">{row.article}</span>}
            </td>
            <td data-label="Сток цех"><WorkshopQuantityCell row={row} fact={fact} /></td>
            <td data-label="Дата · цех">{formatStockFactDate(fact.workshopDate)}</td>
            <td data-label="Адрес · цех">{fact.workshopAddress || '—'}</td>
            <td data-label="Кол-во дальний" className="num">
              {amountLabel(amounts.warehouse)}
              {amounts.overMs && <span className="stock-fact-warning">Цех больше МС</span>}
            </td>
            <td data-label="Дата · дальний">{formatStockFactDate(fact.warehouseDate)}</td>
            <td data-label="Адрес · дальний">{fact.warehouseAddress || '—'}</td>
            <td data-label="Кол-во по МС" className="num">{amountLabel(amounts.ms)}</td>
            <td data-label="Итого на утро" className="num"><strong>{amountLabel(amounts.total)}</strong></td>
          </tr>)}
        </tbody>
      </table>
    </div> : <p className="text-sm text-muted">{query || typeFilter || category !== 'all' ? 'По запросу ничего не найдено.' : 'В готовых товарах пока нет позиций.'}</p>}
    {selectedEntry && <StockFactCard row={selectedEntry.row} fact={selectedEntry.fact} amountMs={selectedEntry.amounts.ms}
      availability={selectedEntry.availability} onClose={() => setSelectedId(undefined)} />}
  </Card>
}
