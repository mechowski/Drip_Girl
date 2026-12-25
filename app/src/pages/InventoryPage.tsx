import { displayLot } from '@/ui/lotLabel'
import { StockFilters } from '@/ui/StockFilters'
import { MoySkladSkuStock, MoySkladAvailabilityBreakdown } from '@/ui/MoySkladSkuStock'
import { StockFactTable } from '@/ui/StockFactTable'
import { serverCommand, serverMode } from '@/persistence/remote'
import { MoySkladEntry } from '@/ui/MoySkladEntry'
import { productionEntryForBatch } from '@/persistence/actions'
import { refreshMoySklad } from '@/persistence/actions'
import { LotHistory } from '@/ui/LotHistory'
import { Fragment, useMemo, useState, type FormEvent } from 'react'
import { format } from 'date-fns'
import { Link, Navigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useAppData } from '@/hooks/useAppData'
import { adjustInventory, reassignInventory } from '@/persistence/actions'
import { available, compareStockFifo, formatNumber, isPrivateLabel, normalizeCoffeeName, purposesForFormat } from '@/domain/calculations'
import { expectedOutput } from '@/domain/expectedOutput'
import { QuickViewLink } from '@/ui/QuickViewLink'
import type { InventoryLot, PurposeDefinition } from '@/domain/types'
import { purposeName } from '@/domain/purposes'
import { moySkladStockAvailability, type MoySkladStockProductAvailability } from '@/domain/moySkladStockAvailable'
import { nextStockSort, sortStockRows, type StockSortState } from '@/domain/stockSorting'
import { stockFactType } from '@/domain/stockFacts'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { moySkladSkuReport, type MoySkladSkuReport } from '@/persistence/moySkladSku'
import type { AppData } from '@/hooks/useAppData'
import { useAdmin } from '@/ui/AdminContext'
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Tabs, Textarea } from '@/ui/components'

import { LotCard } from '@/ui/LotCard'

const editLabels = { adjust: 'Ручная корректировка', writeoff: 'Списание продукции', reassign: 'Переназначение продукции' }
const coffeeLabel = (lot: InventoryLot) => displayLot(lot.country, lot.coffeeName)
const stockKey = (lot: InventoryLot) => JSON.stringify([lot.sourceLotId, lot.formatId, isPrivateLabel(lot.purpose)])
const poolLabel = (lot: InventoryLot, purposes: readonly PurposeDefinition[]) => isPrivateLabel(lot.purpose) ? purposeName(purposes, lot.purpose) : 'Общая тара'
const stockTotal = (lots: InventoryLot[]) => lots.reduce((sum, lot) => sum + lot.quantity, 0)
const reservedTotal = (lots: InventoryLot[]) => lots.reduce((sum, lot) => sum + lot.reserved, 0)
const dateLabel = (value: string) => format(new Date(value), 'dd.MM.yyyy HH:mm')
const alphabetical = (a: string, b: string) => a.localeCompare(b, 'ru')

function groupLots<T>(lots: T[], groupKey: (lot: T) => string) {
  const groups = new Map<string, T[]>()
  for (const lot of lots) {
    const key = groupKey(lot)
    const existing = groups.get(key)
    if (existing) existing.push(lot)
    else groups.set(key, [lot])
  }
  return [...groups.entries()]
}

type SemifinishedSortKey = 'kind' | 'format' | 'name' | 'total' | 'ms'
const semifinishedSortKeys: readonly SemifinishedSortKey[] = ['kind', 'format', 'name', 'total', 'ms']

type SemifinishedEntry = {
  row: MoySkladSkuReport['rows'][number]
  availability?: MoySkladStockProductAvailability
  kind: string
  format: string
  total: number | null
  ms: number | null
}

function semifinishedKind(row: MoySkladSkuReport['rows'][number]) {
  const names = [
    row.categories.includes('drips') ? 'Дрипы' : '',
    row.categories.includes('smols') ? 'СМОЛ' : '',
  ].filter(Boolean)
  return names.join(' · ') || 'Прочее'
}

function semifinishedFormat(row: MoySkladSkuReport['rows'][number]) {
  const text = `${row.group} ${row.name}`.toLocaleLowerCase('ru')
  if (row.categories.includes('smols')) {
    if (/60\s*г/.test(text)) return 'СМОЛ 60 г'
    if (/30\s*г/.test(text)) return 'СМОЛ 30 г'
  }
  if (row.categories.includes('drips')) return /(?:мега|mega)/.test(text) ? 'Мега' : 'Обычный дрип'
  return stockFactType(row)
}

function StockSemifinishedTable({ data }: { data: AppData }) {
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [kindFilter, setKindFilter] = useState('')
  const [formatFilter, setFormatFilter] = useState('')
  const [expandedId, setExpandedId] = useState<string>()
  const rawSort = params.get('sort')
  const sort: StockSortState<SemifinishedSortKey> | null = semifinishedSortKeys.includes(rawSort as SemifinishedSortKey)
    ? { key: rawSort as SemifinishedSortKey, direction: params.get('dir') === 'desc' ? 'desc' : 'asc' }
    : null
  const { report, availabilityReport } = useMemo(() => {
    const report = moySkladSkuReport(data)
    return { report, availabilityReport: moySkladStockAvailability(data) }
  }, [data])
  const allRows: SemifinishedEntry[] = report.rows
    .filter(row => row.categories.includes('drips') || row.categories.includes('smols'))
    .map(row => {
      const availability = availabilityReport.products.get(row.id)
      return {
        row, availability, kind: semifinishedKind(row), format: semifinishedFormat(row),
        total: availability?.total ?? null, ms: availability?.selectedTotal ?? null,
      }
    })
  const kinds = [...new Set(allRows.map(row => row.kind))].sort((left, right) => left.localeCompare(right, 'ru'))
  const formats = [...new Set(allRows.map(row => row.format))].sort((left, right) => left.localeCompare(right, 'ru'))
  const query = search.trim().toLocaleLowerCase('ru')
  const filtered = allRows.filter(row => (!kindFilter || row.kind === kindFilter)
    && (!formatFilter || row.format === formatFilter)
    && (!query || [row.row.name, row.row.article].some(value => value.toLocaleLowerCase('ru').includes(query))))
  const sortValue = (entry: SemifinishedEntry, key: SemifinishedSortKey): unknown => {
    if (key === 'kind') return entry.kind
    if (key === 'format') return entry.format
    if (key === 'name') return entry.row.name
    if (key === 'total') return entry.total
    return entry.ms
  }
  const sorted = sort
    ? sortStockRows(filtered, entry => sortValue(entry, sort.key), sort.direction, entry => entry.row.id)
    : sortStockRows(filtered, entry => entry.row.name, 'asc', entry => entry.row.id)
  function changeSort(key: SemifinishedSortKey) {
    const next = nextStockSort(sort, key)
    const nextParams = new URLSearchParams(params)
    nextParams.set('sort', next.key)
    nextParams.set('dir', next.direction)
    setParams(nextParams)
  }
  function resetFilters() {
    setSearch('')
    setKindFilter('')
    setFormatFilter('')
    const nextParams = new URLSearchParams(params)
    nextParams.delete('sort')
    nextParams.delete('dir')
    setParams(nextParams)
  }
  const activeFilterCount = [kindFilter, formatFilter, sort].filter(Boolean).length
  const sortHeader = (key: SemifinishedSortKey, label: string, numeric = false) => {
    const active = sort?.key === key
    const ariaSort = active && sort ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'
    return <th scope="col" aria-sort={ariaSort} className="border-b border-border bg-secondary px-2 py-1 align-bottom font-semibold">
      <button type="button" onClick={() => changeSort(key)}
        className={`inline-flex min-h-9 w-full items-center gap-1 text-left font-semibold ${numeric ? 'justify-end' : ''}`}>
        {label}
        {active && sort
          ? sort.direction === 'asc'
            ? <ArrowUp size={15} aria-hidden="true" />
            : <ArrowDown size={15} aria-hidden="true" />
          : <ArrowUpDown size={15} className="text-muted" aria-hidden="true" />}
      </button>
    </th>
  }

  return <Card className="mb-5 grid gap-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="font-semibold">Полуфабрикаты по товарам</h2>
        <p className="text-sm text-muted">Дрипы россыпью и полуфабрикаты СМОЛ.</p>
      </div>
      {report.snapshotAt && <p className="text-sm text-muted">Снимок МойСклад: <time dateTime={report.snapshotAt}>{dateLabel(report.snapshotAt)}</time>{report.staleSnapshot && ' · настройки изменились'}</p>}
    </div>
    {!report.snapshotAt && <p className="text-sm text-muted">Снимок остатков ещё не загружен.</p>}
    {availabilityReport.unlinked.length > 0 && <section className="grid gap-1 rounded-lg border border-border p-3 text-sm" aria-label="Операции без привязки к товару МойСклад">
      <h3 className="font-semibold">Не привязано к товару МойСклад: {formatNumber(availabilityReport.unlinked.length)}</h3>
      <p className="text-muted">Эти операции не учтены в добавке. Товар определяется только по ID, не по названию.</p>
      <ul className="grid gap-1">
        {availabilityReport.unlinked.map(operation => <li key={`${operation.kind}-${operation.id}`}>
          <strong>{operation.kind === 'release' ? 'Выпуск' : 'Сборка'} · {operation.title} · {formatNumber(operation.quantity)}</strong>
          <span className="block text-muted">{operation.reason}</span>
        </li>)}
      </ul>
    </section>}
    <StockFilters label="Фильтры полуфабрикатов" count={activeFilterCount}
      onReset={activeFilterCount || search ? resetFilters : undefined}
      search={<label className="grid min-w-0 gap-1 text-sm">Товар
        <Input type="search" aria-label="Поиск полуфабриката" placeholder="Название или артикул" value={search} onChange={event => setSearch(event.target.value)} />
      </label>}>
      <label className="grid min-w-0 flex-1 basis-44 gap-1 text-sm">Вид
        <select className="field-control compact" value={kindFilter} onChange={event => setKindFilter(event.target.value)}>
          <option value="">Все виды</option>
          {kinds.map(kind => <option key={kind}>{kind}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 flex-1 basis-44 gap-1 text-sm">Формат
        <select className="field-control compact" value={formatFilter} onChange={event => setFormatFilter(event.target.value)}>
          <option value="">Все форматы</option>
          {formats.map(format => <option key={format}>{format}</option>)}
        </select>
      </label>
    </StockFilters>
    {sorted.length ? <div className="stock-fact-scroll">
      <table className="semi-table w-full border-collapse text-left text-sm" aria-label="Полуфабрикаты по товарам">
        <thead><tr>
          {sortHeader('kind', 'Вид')}
          {sortHeader('format', 'Формат')}
          {sortHeader('name', 'Товар и артикул')}
          {sortHeader('total', 'Дриповщица', true)}
          {sortHeader('ms', 'МойСклад', true)}
          <th scope="col" className="border-b border-border bg-secondary px-2 py-1 text-right font-semibold">Подробнее</th>
        </tr></thead>
        <tbody>
          {sorted.map(entry => {
            const { row, availability, kind, format, total, ms } = entry
            const expanded = expandedId === row.id
            const unit = row.unit || 'шт.'
            const detailsId = `semifinished-details-${row.id}`
            return <Fragment key={row.id}>
              <tr className="semi-row">
                <td data-label="Вид" className="border-b border-border px-2 py-3 align-top">{kind}</td>
                <td data-label="Формат" className="border-b border-border px-2 py-3 align-top">{format}</td>
                <td data-label="Товар" className="min-w-0 border-b border-border px-2 py-3 align-top [overflow-wrap:anywhere]">
                  <strong>{row.name}</strong>
                  {row.article && <span className="block text-sm text-muted">{row.article}</span>}
                </td>
                <td data-label="Дриповщица" className="border-b border-border px-2 py-3 text-right align-top tabular-nums">
                  <span className="font-semibold">{formatNumberOrNull(total, unit)}</span>
                  {availability?.incomplete && <span className="block text-xs text-danger">Неполные данные</span>}
                </td>
                <td data-label="МойСклад" className="border-b border-border px-2 py-3 text-right align-top tabular-nums">
                  {formatNumberOrNull(ms, unit)}
                  {total !== null && availability?.selectedTotal !== null && availability && <span className="block text-xs text-muted">
                    {formatNumber(availability.selectedTotal ?? 0)} + {formatNumber(availability.localAddition)}
                  </span>}
                </td>
                <td data-label="" className="border-b border-border px-2 py-3 text-right align-top">
                  <Button type="button" variant="secondary" size="sm" className="min-h-9"
                    aria-expanded={expanded} aria-controls={detailsId}
                    onClick={() => setExpandedId(expanded ? undefined : row.id)}>Подробнее</Button>
                </td>
              </tr>
              {expanded && <tr>
                <td colSpan={6} id={detailsId} className="border-b border-border bg-secondary/20 px-2 py-3">
                  {availability
                    ? <MoySkladAvailabilityBreakdown availability={availability} unit={unit} />
                    : <p className="text-sm text-muted">Нет данных по товару в словаре МойСклад.</p>}
                </td>
              </tr>}
            </Fragment>
          })}
        </tbody>
      </table>
    </div> : <p className="text-sm text-muted">Полуфабрикаты не найдены. Измените фильтры или загрузите словарь МойСклад.</p>}
  </Card>
}

function formatNumberOrNull(value: number | null, unit: string) {
  return value === null ? 'Нет данных' : `${formatNumber(value)} ${unit}`
}

export default function InventoryPage() {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const skuMode = serverMode() && Boolean(data.settings.moySkladCatalog || data.settings.moySkladSources)
  const [params, setParams] = useSearchParams()
  const tabParam = params.get('tab')
  const activeTab: 'sets' | 'fact' | 'semis' = tabParam === 'fact' ? 'fact'
    : tabParam === 'sets' || tabParam === 'smolProducts' ? 'sets'
      : 'semis'
  const taskId = params.get('task')
  const [query, setQuery] = useState('')
  const [country, setCountry] = useState('')
  const [formatId, setFormatId] = useState('')
  const [purpose, setPurpose] = useState('')
  const [reservedOnly, setReservedOnly] = useState(false)
  const [buOnly, setBuOnly] = useState(false)
  const [hideEmpty, setHideEmpty] = useState(false)
  const [sort, setSort] = useState('name')
  const filterCount = [country, formatId, purpose, reservedOnly, buOnly, hideEmpty, sort !== 'name'].filter(Boolean).length
  function resetFilters() {
    setCountry('')
    setFormatId('')
    setPurpose('')
    setReservedOnly(false)
    setBuOnly(false)
    setHideEmpty(false)
    setSort('name')
    setQuery('')
  }
  const [selectedId, setSelectedId] = useState<string>()
  const [operation, setOperation] = useState<keyof typeof editLabels>()
  const [baseQuantity, setBaseQuantity] = useState(0)
  const [newQuantity, setNewQuantity] = useState(0)
  const [reason, setReason] = useState('')
  const [comment, setComment] = useState('')
  const [newPurpose, setNewPurpose] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  async function refreshStock() {
    setRefreshing(true)
    setRefreshError('')
    try {
      await refreshMoySklad(true)
      toast.success('Остатки обновлены')
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : 'Не удалось обновить остатки')
    } finally { setRefreshing(false) }
  }
  const selected = data.inventory.find((lot) => lot.id === selectedId)
  const entry = selected && productionEntryForBatch(selected, data.productionEntries)
  const localInventory = useMemo(() => data.inventory.filter(lot => !lot.moySkladSkuPool), [data.inventory])
  const filtered = useMemo(() => localInventory.filter((lot) =>
    (!hideEmpty || lot.quantity !== 0) && (!taskId || lot.productionTaskId === taskId) &&
    (!query || normalizeCoffeeName(coffeeLabel(lot)).includes(normalizeCoffeeName(query))) &&
    (!country || lot.country === country) && (!formatId || lot.formatId === formatId) && (!purpose || lot.purpose === purpose) &&
    (!reservedOnly || lot.reserved > 0) && (!buOnly || lot.inBU)), [localInventory, hideEmpty, taskId, query, country, formatId, purpose, reservedOnly, buOnly])
  const groups = useMemo(() => {
    return groupLots(filtered, stockKey).map(([id, lots]) => ({ id, lots: lots.sort((a, b) =>
      (sort === 'quantity' ? b.quantity - a.quantity : 0) || alphabetical(a.formatId, b.formatId) || alphabetical(a.purpose, b.purpose) || compareStockFifo(a, b)) }))
      .sort((a, b) => (sort === 'quantity' ? stockTotal(b.lots) - stockTotal(a.lots) : 0)
        || (sort === 'country' ? alphabetical(a.lots[0].country, b.lots[0].country) : 0)
        || alphabetical(a.lots[0].coffeeName, b.lots[0].coffeeName) || alphabetical(a.lots[0].country, b.lots[0].country))
  }, [filtered, sort])
  const groupsBySource = groupLots(groups, ({ lots: [lot] }) => lot.sourceLotId)
  if (sort === 'quantity') {
    const sourceTotal = (sourceGroups: typeof groups) => sourceGroups.reduce((total, { lots }) => total + stockTotal(lots), 0)
    groupsBySource.sort(([, a], [, b]) => sourceTotal(b) - sourceTotal(a))
  }
  const countries = [...new Set(localInventory.map(({ country: value }) => value))].sort(alphabetical)
  const purposes = [...new Set([...data.settings.purposes.map((item) => item.key), ...localInventory.map((lot) => lot.purpose)])]
  const formatName = (value: string) => data.settings.formats.find(({ id }) => id === value)?.name ?? value
  const total = stockTotal(filtered)
  const totalReserved = reservedTotal(filtered)
  const today = format(new Date(), 'yyyy-MM-dd')
  const forecast = expectedOutput(data, today).filter((row) => !taskId || row.productionTaskId === taskId)
  const todayTasks = new Set(data.productionTasks.filter((task) => task.plannedDate === today && (!taskId || task.id === taskId)).map(({ id }) => id))
  const expectedReserved = data.expectedReservations.filter((row) => todayTasks.has(row.productionTaskId))
    .reduce((sum, row) => sum + row.quantity, 0)
  const reassignmentPurposes = selected && !isPrivateLabel(selected.purpose) ? purposesForFormat(selected.formatId, data.settings.purposes).filter((value) => value !== selected.purpose) : []

  function openEdit(kind: NonNullable<typeof operation>) {
    if (!selected) return
    if (!unlocked) return
    setBaseQuantity(selected.quantity)
    setNewQuantity(kind === 'adjust' ? selected.quantity : available(selected))
    setNewPurpose(reassignmentPurposes[0] ?? '')
    setReason('')
    setComment('')
    setOperation(kind)
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!selected || !unlocked || !operation || busy) return
    setBusy(true)
    try {
      if (operation === 'reassign') {
        await reassignInventory(selected.id, newPurpose, newQuantity)
        toast.success('Назначение изменено')
      } else {
        await adjustInventory(selected.id, operation === 'writeoff' ? baseQuantity - newQuantity : newQuantity, reason, comment, baseQuantity, operation)
        toast.success(operation === 'writeoff' ? 'Продукция списана' : 'Остаток скорректирован')
      }
      setOperation(undefined)
      setSelectedId(undefined)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Ошибка операции')
    } finally { setBusy(false) }
  }

  if (tabParam === 'tasks' && !data.loading) {
    const history = params.get('status') === 'history' ? '&status=history' : ''
    return <Navigate replace to={unlocked && serverMode() ? '/admin?section=posting' + history : '/inventory'} />
  }
  const heading = <>
    <PageHeader title="Сток" description="Остатки и сверка с МоимСкладом"
      action={unlocked && !skuMode && activeTab === 'semis' && <Button variant="secondary" disabled={refreshing} onClick={() => void refreshStock()}>{refreshing ? 'Обновляем…' : 'Обновить сток'}</Button>} />
    <Tabs as="nav" className="mb-4" label="Разделы стока">
      <button type="button" className={activeTab === 'sets' ? 'active' : ''} aria-pressed={activeTab === 'sets'} onClick={() => { if (activeTab !== 'sets') setParams({ tab: 'sets' }) }}>Наборы дрипов</button>
      <button type="button" className={activeTab === 'fact' ? 'active' : ''} aria-pressed={activeTab === 'fact'} onClick={() => { if (activeTab !== 'fact') setParams({ tab: 'fact' }) }}>Факт</button>
      <button type="button" className={activeTab === 'semis' ? 'active' : ''} aria-pressed={activeTab === 'semis'} onClick={() => { if (activeTab !== 'semis') setParams({ tab: 'semis' }) }}>Полуфабрикаты</button>
    </Tabs>
  </>
  if (activeTab === 'fact') return <>{heading}{unlocked && data.settings.moySkladCatalog
    ? <StockFactTable data={data} />
    : <Empty title="Факт по товарам недоступен" text={data.settings.moySkladCatalog
      ? 'Войдите как администратор, чтобы изменять факт по товарам.'
      : 'Загрузите словарь и остатки МоегоСклада в серверном режиме.'} />}</>
  if (activeTab === 'sets') return <>{heading}{unlocked && skuMode
    ? <MoySkladSkuStock data={data} categories={['sets', 'smolProducts']} />
    : <Empty title="Остатки готовых товаров недоступны" text={skuMode
      ? 'Войдите как администратор, чтобы посмотреть остатки готовых наборов и готовой продукции СМОЛ.'
      : 'Остатки готовых наборов и готовой продукции СМОЛ загружаются из МоегоСклада в серверном режиме.'} />}</>
  const skuStock = unlocked && skuMode ? <StockSemifinishedTable data={data} /> : null

  return <>
    {heading}
    {!skuMode && (unlocked || data.settings.moySkladSyncedAt) && <p className="mb-3 text-sm text-muted">
      {data.settings.moySkladSyncedAt ? `Последнее обновление МоегоСклада ${dateLabel(data.settings.moySkladSyncedAt)}` : 'Показаны местные партии. Остатки из МоегоСклада ещё не загружены.'}
    </p>}
    {skuStock}
    {refreshError && <p className="notice mb-3" role="alert">{refreshError}</p>}
    {taskId && <div className="notice release-result mb-5"><p>Партии выбранной производственной задачи</p><Link className="button button-secondary button-sm" to="/inventory">Весь сток</Link></div>}
    <div className="stats-strip inventory-summary"><div><span>Доступно</span><strong>{formatNumber(total - totalReserved)} шт.</strong></div><div><span>{skuMode ? 'Физический остаток партий' : 'Физический остаток'}</span><strong>{formatNumber(total)} шт.</strong></div><div><span>В резерве</span><strong>{formatNumber(totalReserved)} шт.</strong></div><div><span>Показано партий</span><strong>{filtered.length}</strong></div></div>
    {(forecast.length > 0 || expectedReserved > 0) && <Card className="mb-5">
      <details>
        <summary className="cursor-pointer font-semibold">Ожидаемый выпуск на сегодня</summary>
        <p className="my-2 text-sm text-muted">Свободно по плану {formatNumber(stockTotal(forecast))} шт. · Уже обещано {formatNumber(expectedReserved)} шт.</p>
        {forecast.length > 0 && <ul className="grid gap-2 text-sm">{forecast.map((row) => <li key={row.id} className="detail-line">
          <QuickViewLink className="underline" to={`/today?production=1&task=${encodeURIComponent(row.productionTaskId)}`}>
            {coffeeLabel(row)} · {purposeName(data.settings.purposes, row.purpose)}
          </QuickViewLink>
          <strong>{formatNumber(row.quantity)} шт.</strong>
        </li>)}</ul>}
      </details>
    </Card>}
    <StockFilters label="Фильтры партий" count={filterCount} onReset={filterCount || query ? resetFilters : undefined}
      search={<Field label="Поиск по стоку"><Input type="search" placeholder="Страна или кофе" value={query} onChange={(event) => setQuery(event.target.value)} /></Field>}>
      <Field label="Страна"><select className="field-control" aria-label="Страна" value={country} onChange={(event) => setCountry(event.target.value)}><option value="">Все страны</option>{countries.map((item) => <option key={item}>{item}</option>)}</select></Field>
      <Field label="Формат"><select className="field-control" aria-label="Формат" value={formatId} onChange={(event) => setFormatId(event.target.value)}><option value="">Все форматы</option>{data.settings.formats.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      <Field label="Назначение"><select className="field-control" aria-label="Назначение" value={purpose} onChange={(event) => setPurpose(event.target.value)}><option value="">Все назначения</option>{purposes.map((item) => <option key={item} value={item}>{purposeName(data.settings.purposes, item)}</option>)}</select></Field>
      <Field label="Сортировка партий"><select className="field-control" aria-label="Сортировка партий" value={sort} onChange={(event) => setSort(event.target.value)}><option value="name">По алфавиту</option><option value="quantity">По количеству</option><option value="country">По стране</option></select></Field>
      <div className="stock-filter-options">
        <label className="check-filter"><input type="checkbox" checked={reservedOnly} onChange={(event) => setReservedOnly(event.target.checked)} />С резервом</label>
        <label className="check-filter"><input type="checkbox" checked={hideEmpty} onChange={(event) => setHideEmpty(event.target.checked)} />Скрыть пустые партии</label>
        <label className="check-filter"><input type="checkbox" checked={buOnly} onChange={(event) => setBuOnly(event.target.checked)} />Б/у</label>
      </div>
    </StockFilters>
    {!filtered.length ? <Empty title={localInventory.length ? 'Партии не найдены' : 'На стоке пусто'} text={localInventory.length ? 'Измените фильтры, чтобы увидеть другие партии.' : 'Здесь появится продукция после первого выпуска.'} /> :
      <section className="lot-panel-list stock-ledger" aria-label="Партии на стоке">
        {groupsBySource.map(([sourceId, sourceGroups]) => <LotCard key={sourceId} lotId={data.lots.some((lot) => lot.id === sourceId) ? sourceId : undefined}
          title={coffeeLabel(sourceGroups[0].lots[0])}>
          {sourceGroups.map(({ id, lots }) => {
            const lot = lots[0]
            const label = poolLabel(lot, data.settings.purposes)
            const quantity = stockTotal(lots)
            const reserved = reservedTotal(lots)
            return <div className="stock-pool" key={id}>
              <div className="stock-pool-main">
                <div className="stock-pool-title">
                  <h4>{label}</h4>
                  <p>{formatName(lot.formatId)}{lots.some((item) => item.inBU) && ' · В Б/у'}</p>
                </div>
                <dl className="stock-pool-numbers">
                  <div><dt>Доступно</dt><dd>{formatNumber(quantity - reserved)} шт.</dd></div>
                  <div><dt>Физический остаток</dt><dd>{formatNumber(quantity)} шт.</dd></div>
                  <div><dt>В резерве</dt><dd>{formatNumber(reserved)} шт.</dd></div>
                </dl>
                {lots.length === 1 && <Button size="sm" variant="secondary" onClick={() => setSelectedId(lot.id)} aria-label={`История партии ${coffeeLabel(lot)}${sourceGroups.length > 1 ? ` · ${label} · ${formatName(lot.formatId)}` : ''}`}>История</Button>}
              </div>
              {lots.length > 1 && <details className="stock-pool-details">
                <summary>Партии ({lots.length})</summary>
                <ul>{lots.map((batch) => <li key={batch.id} className="detail-line">
                  <div><strong>{purposeName(data.settings.purposes, batch.purpose)}</strong> · <time dateTime={batch.manufacturedAt}>{dateLabel(batch.manufacturedAt)}</time>
                    <p>{formatNumber(available(batch))} доступно · {formatNumber(batch.reserved)} в резерве</p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => setSelectedId(batch.id)}>История</Button>
                </li>)}</ul>
              </details>}
            </div>
          })}
        </LotCard>)}
      </section>}
    {selected && !operation && <Modal title={coffeeLabel(selected)} onClose={() => setSelectedId(undefined)} wide>
      <div className="grid gap-5">
        <div className="flex flex-wrap items-center gap-2"><Badge tone="accent">{formatName(selected.formatId)}</Badge><Badge>{purposeName(data.settings.purposes, selected.purpose)}</Badge>{selected.inBU && <Badge tone="warning">Находится в Б/у</Badge>}<time className="text-sm text-muted" dateTime={selected.manufacturedAt}>{dateLabel(selected.manufacturedAt)}</time></div>
        <div className="stats-strip three"><div><span>Доступно</span><strong>{formatNumber(available(selected))}</strong></div><div><span>Физический остаток</span><strong>{formatNumber(selected.quantity)}</strong></div><div><span>В резерве</span><strong>{formatNumber(selected.reserved)}</strong></div></div>
        {unlocked && <div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => openEdit('adjust')}>Скорректировать</Button><Button variant="secondary" disabled={!available(selected)} onClick={() => openEdit('writeoff')}>Списать</Button><Button variant="secondary" disabled={Boolean(selected.moySkladKey) || !available(selected) || !reassignmentPurposes.length} onClick={() => openEdit('reassign')}>Переназначить</Button></div>}
        {entry && <MoySkladEntry key={entry.id} entry={entry}
          onRefresh={skuMode ? () => serverCommand<void>('refreshMoySkladSkuStock', []) : undefined} />}
        <LotHistory lotId={selected.sourceLotId} data={data} />
      </div>
    </Modal>}
    {selected && operation && unlocked && <Modal title={editLabels[operation]} onClose={() => { if (!busy) setOperation(undefined) }}>
      <form className="grid gap-4" onSubmit={save}>
        {operation === 'reassign' ? <>
          <p className="notice">Доступные пакеты перейдут в другое назначение. Активный резерв сохранится.</p>
          <Field label="Новое назначение"><select className="field-control" value={newPurpose} onChange={(event) => setNewPurpose(event.target.value)} required><option value="">Выберите назначение</option>{reassignmentPurposes.map((item) => <option key={item} value={item}>{purposeName(data.settings.purposes, item)}</option>)}</select></Field>
        </> : <>
          {operation === 'writeoff' && <p className="notice">Списанные пакеты вычитаются из физического остатка.</p>}
          <Field label="Причина"><Input required value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
          <Field label="Комментарий"><Textarea value={comment} onChange={(event) => setComment(event.target.value)} /></Field>
        </>}
        <Field label={operation === 'adjust' ? `Новый остаток (было ${baseQuantity})` : `Количество (доступно ${available(selected)})`}><Input type="number" min={operation === 'adjust' ? selected.reserved : 1} max={operation === 'adjust' ? undefined : available(selected)} step="1" value={newQuantity} onChange={(event) => setNewQuantity(Number(event.target.value))} required /></Field>
        <Button variant={operation === 'writeoff' ? 'danger' : 'primary'} disabled={busy}>{operation === 'reassign' ? 'Подтвердить переназначение' : operation === 'writeoff' ? 'Подтвердить списание' : 'Сохранить корректировку'}</Button>
      </form>
    </Modal>}
  </>
}
