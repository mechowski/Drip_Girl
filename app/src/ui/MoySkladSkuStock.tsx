import { StockFilters } from './StockFilters'
import { ChevronRight } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { formatNumber } from '@/domain/calculations'
import { moySkladStockAvailability, type MoySkladStockAddition, type MoySkladStockProductAvailability } from '@/domain/moySkladStockAvailable'
import type { CatalogCategory, MoySkladSkuStoreStock } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { readServerSetForecast, serverCommand } from '@/persistence/remote'
import { sortStockRows } from '@/domain/stockSorting'
import { Button, Card, Input } from './components'

type StockReport = MoySkladSkuReport & { refreshError?: string }
type WeeklyOutcome = { from: string; to: string; outcome: number | null; daysWithData: number }
type SetForecastRow = {
  id: string
  storeId: string
  from: string | null
  to: string
  historyDays: number
  outcome: number | null
  rate: number | null
  available: number | null
  days: number | null
  unknownDays: number
  stockoutDays: number
  lastOutcome: string | null
  startsAtFirstMovement: boolean
  unassignedReserve: number | null
  preliminary: boolean
  weeklyOutcomes?: WeeklyOutcome[]
}
type SetForecast = { asOf: string; historyThrough: string; historyWarning?: string; rows: SetForecastRow[] }
type ForecastStage = 'history' | 'balance'
type ForecastLoad = { stage?: ForecastStage; report?: SetForecast; error?: { stage?: ForecastStage; message: string } }
type StockReportRow = MoySkladSkuReport['rows'][number]
type StockListEntry = {
  row: StockReportRow
  forecasts: SetForecastRow[]
  nearest?: SetForecastRow
  highestSpend?: SetForecastRow
  status: Exclude<StockFilter, 'all'>
  availability?: MoySkladStockProductAvailability
  external: number | null
  total: number | null
}

const stageLabel = { history: 'обороты по складам', balance: 'свободный остаток' }
const stockFilters = {
  all: 'Все товары', depleted: 'Закончились', soon: 'До 7 дней', stocked: 'Больше 7 дней', unknown: 'Без оценки',
}
type StockFilter = keyof typeof stockFilters
const setSubgroups = ['Другое', 'x16', 'x30', 'x6', 'x6 МЕГА']
const stockGrid = 'md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_4.5rem]'

function setSubgroup(path: string) {
  const parts = path.split('/').map(part => part.trim())
  const root = parts.findIndex(part => part.toLocaleLowerCase('ru') === 'наборы дрипов')
  if (root < 0) return null
  const name = parts[root + 1] || 'Другое'
  const normalize = (label: string) => label.toLocaleLowerCase('ru').replace(/^(?:х|×)(?=\d)/, 'x')
  return setSubgroups.find(label => normalize(label) === normalize(name)) ?? name
}

const display = (value: number | null, unit: string) => value === null ? 'Нет данных' : `${formatNumber(value)} ${unit}`.trim()
const moment = (value: string) => new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })
const calendarDate = (value: string) => value.split('-').reverse().join('.')
const shortDate = (value: string) => calendarDate(value).slice(0, 5)
const signed = (value: number) => `${value > 0 ? '+' : ''}${formatNumber(value)}`
const unitFor = (row: StockReportRow) => row.categories.includes('sets') ? 'наб.' : row.unit || 'шт.'

function forecastLabel(row: SetForecastRow) {
  if (row.outcome === null) return 'Недостаточно данных об оборотах'
  if (row.outcome === 0) return 'За период расхода нет'
  if (row.available === null) return 'Нет данных об остатке'
  if (row.days === null) return 'Недостаточно данных'
  if (row.available === 0) return 'Закончился'
  if (row.days < 1) return 'Меньше дня'
  return `≈ ${formatNumber(Math.floor(row.days))} дн.`
}

function SetForecastDetails({ row, warehouse, weeklyMax }: { row: SetForecastRow; warehouse: string; weeklyMax: number }) {
  const metrics = [
    ['Свободно на складе', display(row.available, 'наб.')],
    ['Выбыло за период', display(row.outcome, 'наб.')],
    ['Средний расход', display(row.rate, 'наб. в день')],
    ['Последний расход', row.lastOutcome ? calendarDate(row.lastOutcome) : 'Нет данных'],
  ]
  return <section className="rounded-lg border border-border p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="font-semibold">{warehouse}</h4>
      <strong className="text-accent-foreground">{forecastLabel(row)}</strong>
    </div>
    {row.weeklyOutcomes?.length ? <div className="mt-3 rounded-md bg-secondary/50 p-2">
      <h5 className="font-semibold">Расход по неделям</h5>
      <p className="mt-0.5 text-xs text-muted">Выбытие со склада, включая перемещения</p>
      <ul className="mt-2 grid grid-cols-[auto_minmax(0,1fr)_auto] gap-2 tabular-nums" aria-label={`Расход по неделям · ${warehouse}`}>
        {row.weeklyOutcomes.map(week => <li key={week.from} className="col-span-3 grid grid-cols-subgrid items-baseline">
          <span className="whitespace-nowrap text-xs text-muted">
            <time dateTime={week.from}>{shortDate(week.from)}</time>–<time dateTime={week.to}>{shortDate(week.to)}</time>
          </span>
          <span className="h-2 self-center overflow-hidden rounded-full bg-border" aria-hidden="true">
            {week.outcome !== null && <span className="block h-full rounded-full bg-primary"
              style={{ width: `${week.outcome / weeklyMax * 100}%` }} />}
          </span>
          <span className="justify-self-end whitespace-nowrap text-xs font-semibold">{display(week.outcome, 'наб.')}</span>
          {week.outcome !== null && week.daysWithData < 7 &&
            <span className="col-start-2 col-span-2 text-right text-xs text-muted">{week.daysWithData} из 7 дней с данными</span>}
        </li>)}
      </ul>
    </div> : null}
    <dl className="mt-3 grid grid-cols-2 gap-3 tabular-nums">
      {metrics.map(([label, value]) => <div key={label}>
        <dt className="text-muted">{label}</dt><dd className="font-medium">{value}</dd>
      </div>)}
    </dl>
    {row.from && <p className="mt-3 text-muted">
      Период {calendarDate(row.from)}–{calendarDate(row.to)} · дней в расчёте {formatNumber(row.historyDays)}
      {row.stockoutDays > 0 && ` · исключено дней без наличия ${formatNumber(row.stockoutDays)}`}
    </p>}
    {row.days !== null && row.preliminary && <p className="mt-1 text-muted">
      Предварительный прогноз
      {row.startsAtFirstMovement && ' · период начат с первого расхода'}
      {row.historyDays < 7 && ' · меньше недели наблюдений'}
      {row.unknownDays > 0 && ` · пропущено дней с неполными данными ${formatNumber(row.unknownDays)}`}
      {(row.unassignedReserve === null || row.unassignedReserve > 0) && ' · часть резерва без склада'}
    </p>}
  </section>
}

function WarehouseStock({ stores, unit }: { stores: MoySkladSkuStoreStock[]; unit?: string }) {
  return <dl className="divide-y divide-border">
    {stores.map(store => <div key={store.storeId} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-2.5">
      <dt>{store.name === store.storeId ? `Склад ${store.storeId}` : store.name}</dt>
      <dd className={`text-right tabular-nums ${store.quantity === null ? 'text-muted' : 'font-semibold'}`}>
        {display(store.quantity, unit || 'ед. МоегоСклада')}
      </dd>
    </div>)}
  </dl>
}

function additionDescription(addition: MoySkladStockAddition, unit: string) {
  if (addition.kind === 'release') {
    return `Выпуск: ${formatNumber(addition.quantity)} − проведено ${formatNumber(addition.postedQuantity)} = ${signed(addition.effect)} ${unit}`
  }
  if (addition.role === 'set') {
    return `Сборка набора: ${formatNumber(addition.quantity)} − проведено ${formatNumber(addition.postedQuantity)} = ${signed(addition.effect)} ${unit}`
  }
  return `Сборка: не проведено ${formatNumber(addition.quantity - addition.postedQuantity)} наб. → расход дрипов ${signed(addition.effect)} ${unit}`
}

// Общая расшифровка для остатков наборов и полуфабрикатов. Она показывает
// именно выбранные склады, локальную добавку и время снимка, чтобы временный
// спад после отметки «Проведено в МС» был понятен до обновления снимка.
export function MoySkladAvailabilityBreakdown({ availability, unit }: {
  availability: MoySkladStockProductAvailability
  unit: string
}) {
  return <div className="grid gap-3 rounded-lg border border-border p-3 text-sm">
    <p className="flex flex-wrap gap-x-2">
      <span className="text-muted">Снимок МойСклад:</span>
      {availability.snapshotAt ? <time dateTime={availability.snapshotAt}>{moment(availability.snapshotAt)}</time> : 'Нет данных'}
      {availability.snapshotState === 'stale' && <span className="text-danger">· снимок устарел</span>}
    </p>
    {availability.incompleteReasons.length > 0 && <ul className="grid gap-1 text-danger" role="status" aria-label="Неполные данные остатка">
      {availability.incompleteReasons.map(reason => <li key={reason}>{reason}</li>)}
    </ul>}
    <section className="grid gap-1">
      <h4 className="font-semibold">Выбранные склады МойСклад</h4>
      {availability.stores.length ? <dl className="grid gap-1">
        {availability.stores.map(store => <div key={store.storeId} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
          <dt>{store.name}</dt>
          <dd className={`text-right tabular-nums ${store.quantity === null ? 'text-danger' : 'font-semibold'}`}>
            {display(store.quantity, unit)}
          </dd>
        </div>)}
      </dl> : <p className="text-muted">Для категории товара склады не выбраны.</p>}
    </section>
    <p className="tabular-nums">
      <span className="text-muted">Склады: </span>{display(availability.selectedTotal, unit)}
      {' + '}<span className="text-muted">добавка: </span>{signed(availability.localAddition)} {unit}
      {' = '}<strong>Дриповщица: {display(availability.total, unit)}</strong>
    </p>
    {availability.additions.length > 0 ? <section>
      <h4 className="font-semibold">Расшифровка добавки</h4>
      <ul className="mt-1 grid gap-1" aria-label="Расшифровка добавки">
        {availability.additions.map((addition, index) => <li key={`${addition.id}-${addition.role}-${addition.productId}-${index}`}
          className="grid gap-0.5 border-t border-border/70 pt-1 first:border-0 first:pt-0">
          <span>{additionDescription(addition, unit)}</span>
          <time className="text-xs text-muted" dateTime={addition.createdAt}>{moment(addition.createdAt)}</time>
        </li>)}
      </ul>
    </section> : <p className="text-muted">Добавки нет: все операции уже отмечены проведёнными или их нет.</p>}
  </div>
}

function StockGridHeader() {
  return <div className="hidden border-b border-border px-3 py-2 text-sm text-muted md:grid md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_4.5rem] md:gap-x-4">
    <span>Товар и артикул</span>
    <span>Прогноз</span>
    <span className="text-right">Дриповщица</span>
    <span className="text-right">МойСклад</span>
    <span className="text-right">Подробнее</span>
  </div>
}

export function MoySkladSkuStock({ data, categories }: { data: AppData; categories: readonly CatalogCategory[] }) {
  const [result, setResult] = useState<StockReport>()
  const [forecastResult, setForecast] = useState<{ revision: string; status: ForecastLoad }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [hideZero, setHideZero] = useState(true)
  const [warehouse, setWarehouse] = useState('')
  const [sortChoice, setSort] = useState('')
  const [stockFilter, setStockFilter] = useState<StockFilter>('all')
  const [expandedProductId, setExpandedProductId] = useState<string>()
  const request = useRef(0)
  const forecastRequest = useRef<AbortController | null>(null)
  const { moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot } = data.settings
  const settingsRevision = JSON.stringify([moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot?.startedAt])
  const configured = categories.some(category => {
    const source = moySkladSources?.[category]
    return Boolean(source?.groups.length && source.storeIds.length)
  })
  const forecastSource = moySkladSources?.sets
  const forecastEnabled = categories.includes('sets') && Boolean(forecastSource?.groups.length && forecastSource.storeIds.length)
  const sort = sortChoice || (forecastEnabled ? 'forecast' : 'name')
  const forecastRevision = JSON.stringify([forecastSource, moySkladUnitsPerItem, data.settings.moySkladCatalog?.updatedAt])
  const forecastStatus = forecastResult?.revision === forecastRevision ? forecastResult.status : undefined
  const forecast = forecastStatus?.report
  // Общий остаток считается из одного принятого снимка и операций локального
  // учёта; выбранные склады определяются категориями самих товаров.
  const availability = moySkladStockAvailability(data)
  const load = useCallback(async (refresh = false) => {
    const current = ++request.current
    setBusy(true)
    setError('')
    try {
      const report = await serverCommand<StockReport>(refresh ? 'refreshMoySkladSkuStock' : 'readMoySkladSkuStock', [])
      if (current === request.current) setResult(report)
    } catch (reason) {
      if (current === request.current) setError(reason instanceof Error ? reason.message : 'Не удалось получить остатки')
    } finally {
      if (current === request.current) setBusy(false)
    }
  }, [])
  useEffect(() => { void load() }, [load, settingsRevision])
  const loadForecast = useCallback(async (refresh = false) => {
    if (!forecastEnabled) return
    forecastRequest.current?.abort()
    const controller = new AbortController()
    forecastRequest.current = controller
    const { signal } = controller
    const show = (next: ForecastLoad) => {
      if (signal.aborted) return
      setForecast(previous => ({ revision: forecastRevision, status: { ...next,
        report: next.report ?? (previous?.revision === forecastRevision ? previous.status.report : undefined),
      } }))
    }
    show({ stage: 'history' })
    try {
      let next = await readServerSetForecast<ForecastLoad>(refresh, signal)
      show(next)
      while (next.stage && !signal.aborted) {
        await new Promise(resolve => window.setTimeout(resolve, 2_500))
        if (signal.aborted) return
        next = await readServerSetForecast<ForecastLoad>(false, signal)
        show(next)
      }
    } catch (reason) {
      show({ error: { message: reason instanceof Error ? reason.message : 'Не удалось загрузить прогноз' } })
    }
  }, [forecastEnabled, forecastRevision])
  useEffect(() => {
    void loadForecast()
    return () => forecastRequest.current?.abort()
  }, [loadForecast])
  const query = search.trim().toLocaleLowerCase('ru')
  const products = result?.rows.filter(row => row.categories.some(category => categories.includes(category)))
  const warehouses = new Map<string, string>()
  for (const row of products ?? []) {
    for (const store of availability.products.get(row.id)?.stores ?? []) warehouses.set(store.storeId, store.name)
  }
  const selectedWarehouse = warehouses.has(warehouse) ? warehouse : ''
  const warehouseName = (id: string) => {
    const name = warehouses.get(id)
    return name && name !== id ? name : `Склад ${id}`
  }
  const forecastScope = forecast?.rows.filter(row => !selectedWarehouse || row.storeId === selectedWarehouse) ?? []
  const forecastsById = new Map<string, SetForecastRow[]>()
  for (const row of forecastScope) {
    const forecasts = forecastsById.get(row.id)
    if (forecasts) forecasts.push(row)
    else forecastsById.set(row.id, [row])
  }
  const forecastCandidates = products?.filter(row => row.categories.includes('sets')) ?? []
  const forecastCount = forecastCandidates.filter(row => forecastsById.get(row.id)?.some(entry => entry.days !== null)).length
  const matchingRows: StockListEntry[] = (products?.map(row => {
    const forecasts = forecastsById.get(row.id) ?? []
    let nearest: SetForecastRow | undefined
    let highestSpend: SetForecastRow | undefined
    for (const estimate of forecasts) {
      if (estimate.days !== null && estimate.days < (nearest?.days ?? Infinity)) nearest = estimate
      const spend = estimate.weeklyOutcomes?.[0]?.outcome
      if (spend != null && spend > (highestSpend?.weeklyOutcomes?.[0]?.outcome ?? -1)) highestSpend = estimate
    }
    const days = nearest?.days
    const status: Exclude<StockFilter, 'all'> = days == null ? 'unknown' : days === 0 ? 'depleted' : days <= 7 ? 'soon' : 'stocked'
    const productAvailability = availability.products.get(row.id)
    const external = selectedWarehouse
      ? productAvailability?.stores.find(store => store.storeId === selectedWarehouse)?.quantity ?? null
      : productAvailability?.selectedTotal ?? null
    return { row, forecasts, nearest, highestSpend, status, availability: productAvailability, external,
      total: productAvailability?.total ?? null }
  }) ?? []).filter(({ row, availability: productAvailability, status }) => {
    const zero = productAvailability?.total === 0
    return (!hideZero || !zero || status === 'depleted') &&
      (!query || [row.name, row.article].some(value => value.toLocaleLowerCase('ru').includes(query)))
  })
  const counts = { all: matchingRows.length, depleted: 0, soon: 0, stocked: 0, unknown: 0 }
  for (const { status } of matchingRows) counts[status]++
  const activeFilter = forecast ? stockFilter : 'all'
  const filterCount = [selectedWarehouse, sort !== (forecastEnabled ? 'forecast' : 'name'), hideZero, activeFilter !== 'all'].filter(Boolean).length
  function resetProductFilters() {
    setSearch('')
    setSort('')
    setWarehouse('')
    setStockFilter('all')
    setHideZero(false)
  }
  const rows = matchingRows.filter(row => activeFilter === 'all' || row.status === activeFilter)
  const sortedRows = (() => {
    if (sort === 'name') {
      return [...rows].sort((left, right) => left.row.name.localeCompare(right.row.name, 'ru')
        || left.row.article.localeCompare(right.row.article, 'ru') || left.row.id.localeCompare(right.row.id, 'ru'))
    }
    if (sort === 'forecast') return sortStockRows(rows, entry => entry.nearest?.days ?? null, 'asc', entry => entry.row.id)
    if (sort === 'weekly') return sortStockRows(rows, entry => entry.highestSpend?.weeklyOutcomes?.[0]?.outcome ?? null, 'desc', entry => entry.row.id)
    const accessor = (entry: StockListEntry) => sort.startsWith('local') ? entry.total : entry.external
    return sortStockRows(rows, accessor, sort.endsWith('Asc') ? 'asc' : 'desc', entry => entry.row.id)
  })()

  const columns = new Map<string, StockListEntry[]>(setSubgroups.map(name => [name, []]))
  const otherRows: StockListEntry[] = []
  const smolProductRows = sortedRows.filter(entry => entry.row.categories.includes('smolProducts'))
  for (const entry of sortedRows) {
    if (!entry.row.categories.includes('sets')) continue
    const group = setSubgroup(entry.row.group)
    if (!group) otherRows.push(entry)
    else if (columns.has(group)) columns.get(group)?.push(entry)
    else columns.set(group, [entry])
  }
  // Колонки занимают только непустые подгруппы; пустые собираем в компактную
  // строку под доской, чтобы они не сжимали карточки товаров.
  const filledColumns = [...columns].filter(([, entries]) => entries.length > 0)
  const emptyGroups = [...columns].filter(([, entries]) => entries.length === 0).map(([group]) => group)

  const renderRow = (entry: StockListEntry) => {
    const { row, forecasts, nearest, highestSpend, status, availability: productAvailability, external, total } = entry
    const unit = unitFor(row)
    const externalUnit = selectedWarehouse ? row.storesUnit || 'ед.' : unit
    const estimate = nearest ?? forecasts[0]
    const activity = sort === 'weekly' ? highestSpend : estimate
    const week = activity?.weeklyOutcomes?.[0]
    const expanded = expandedProductId === row.id
    const detailsId = `sku-stock-details-${row.id}`
    const forecastText = row.categories.includes('sets') ? <>
      {estimate ? <span className={status === 'depleted' || status === 'soon' ? 'font-semibold text-danger' : 'font-medium text-accent-foreground'}>
        {warehouseName(estimate.storeId)} · {forecastLabel(estimate)}{estimate.preliminary && estimate.days !== null && ' · предварительно'}
      </span> : <span className="text-muted">Без оценки</span>}
      {activity && week?.outcome != null && <span className="text-muted">
        {activity.storeId !== estimate?.storeId && ` · ${warehouseName(activity.storeId)}`}
        {' · '}{display(week.outcome, 'наб.')} за {week.daysWithData === 7 ? '7 дней' : `${week.daysWithData} из 7 дней`}
      </span>}
    </> : <span className="text-muted">Без оценки</span>
    return <li key={row.id} className="min-w-0 [overflow-wrap:anywhere]">
      <div className={`grid grid-cols-2 items-start gap-x-4 gap-y-2 px-3 py-3 ${stockGrid} md:items-baseline`}>
        <div className="col-span-2 min-w-0 md:col-span-1">
          <strong className="block break-words">{row.name}</strong>
          {row.article && <span className="block text-sm text-muted break-words">{row.article}</span>}
        </div>
        <div className="col-span-2 min-w-0 text-sm md:col-span-1">
          <span className="mb-0.5 block text-xs text-muted md:hidden">Прогноз</span>
          {forecastText}
        </div>
        <div className="min-w-0 tabular-nums">
          <span className="block text-xs text-muted md:hidden">Дриповщица</span>
          <span className="font-bold">{display(total, unit)}</span>
          {total !== null && productAvailability && productAvailability.selectedTotal !== null && <span className="block text-xs text-muted">
            {display(productAvailability.selectedTotal, unit)} + {display(productAvailability.localAddition, unit)}
          </span>}
          {productAvailability?.incomplete && <span className="block text-xs text-danger">Неполные данные</span>}
        </div>
        <div className="min-w-0 tabular-nums">
          <span className="block text-xs text-muted md:hidden">МойСклад</span>
          <span className="font-bold">{display(external, externalUnit)}</span>
          {!selectedWarehouse && productAvailability && productAvailability.incomplete && <span className="block text-xs text-danger">Нет полного остатка складов</span>}
        </div>
        <div className="col-span-2 min-w-0 md:col-span-1 md:justify-self-end">
          <Button type="button" variant="secondary" size="sm" className="min-h-9"
            aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpandedProductId(expanded ? undefined : row.id)}>
            Подробнее <ChevronRight size={16} className={expanded ? 'rotate-90 transition-transform' : 'transition-transform'} aria-hidden="true" />
          </Button>
        </div>
      </div>
      {expanded && <div id={detailsId} className="border-t border-border bg-secondary/20 px-3 py-3">
        <div className="grid gap-3 text-sm">
          {productAvailability && <MoySkladAvailabilityBreakdown availability={productAvailability} unit={unit} />}
          {forecasts.length > 0 && <section className="grid gap-2">
            <h4 className="font-semibold">На сколько хватит запаса</h4>
            <div className="sku-stock-detail-grid grid gap-3">
              {forecasts.map(forecastRow => <SetForecastDetails key={forecastRow.storeId} row={forecastRow}
                warehouse={warehouseName(forecastRow.storeId)} weeklyMax={Math.max(1, ...forecasts.flatMap(item => item.weeklyOutcomes?.map(weekItem => weekItem.outcome ?? 0) ?? []))} />)}
            </div>
            {forecasts[0].unassignedReserve !== 0 && <p className="text-muted">
              {forecasts[0].unassignedReserve === null
                ? 'Нет данных о резерве без привязки к складу.'
                : `Резерв без привязки к складу показан отдельно · ${display(forecasts[0].unassignedReserve, 'наб.')}`}
            </p>}
          </section>}
          {row.observedStores?.length ? <section className="rounded-lg border border-border px-4 pb-1 pt-3">
            <h4 className="font-semibold">МойСклад · ожидает принятия</h4>
            <WarehouseStock stores={row.observedStores} unit={row.observedUnit} />
          </section> : null}
          <dl className="grid grid-cols-2 gap-2 tabular-nums sm:grid-cols-4">
            <div><dt className="text-muted">Резерв сборки</dt><dd className="font-semibold">{display(row.reserved, unit)}</dd></div>
            <div><dt className="text-muted">Собрано по отчётам</dt><dd className="font-semibold">{display(row.assembled, unit)}</dd></div>
            <div><dt className="text-muted">Локальные партии</dt><dd className="font-semibold">{display(row.localPhysical, unit)}</dd></div>
            <div><dt className="text-muted">Принятый снимок</dt><dd className="font-semibold">{display(row.physical, unit)}</dd></div>
          </dl>
          <p className="text-muted">Дриповщица ведёт остаток партий общим числом для товара. Наличие для сборки считается отдельно по локальным партиям и резервам.</p>
        </div>
      </div>}
    </li>
  }

  const renderGroup = (group: string, entries: StockListEntry[]) => <section key={group} aria-label={group}
    className="min-w-0 rounded-lg border border-border">
    <div className="flex items-center justify-between gap-2 rounded-t-lg bg-secondary/50 px-3 py-2">
      <h3 className="min-w-0 break-words font-semibold">{group}</h3>
      <span className="text-sm tabular-nums text-muted" aria-label={`Товаров: ${entries.length}`}>{formatNumber(entries.length)}</span>
    </div>
    <StockGridHeader />
    <ul className="divide-y divide-border" aria-label={`Остатки по товарам · ${group}`}>
      {entries.map(renderRow)}
    </ul>
  </section>

  return <Card className="grid gap-3 mb-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Остатки по товарам</h2>
      <Button size="sm" variant="secondary" disabled={busy || !configured} onClick={() => void load(true)}>
        {busy ? 'Загружаем…' : 'Обновить остатки по товарам'}
      </Button>
    </div>
    {!configured && <p className="text-sm">Выберите группы и склады для этих категорий.{' '}
      <Link to="/admin?section=moysklad" className="underline">Настройки МоегоСклада</Link>
    </p>}
    {result?.snapshotAt && <p className="text-sm text-muted">Снимок МойСклад: <time dateTime={result.snapshotAt}>{moment(result.snapshotAt)}</time>{result.staleSnapshot && ' · настройки изменились'}</p>}
    {configured && !result?.snapshotAt && !busy && <p className="text-sm text-muted">Снимок остатков ещё не загружен.</p>}
    {(error || result?.refreshError) && <p role="alert">{error || result?.refreshError}</p>}
    {result?.observedAt && <p className="text-sm text-muted">Получено {moment(result.observedAt)}{result.staleObserved && ' при прежних настройках'} · ожидает принятия в учёт.</p>}
    {result && availability.unlinked.length > 0 && <section className="grid gap-1 rounded-lg border border-border p-3 text-sm" aria-label="Операции без привязки к товару МойСклад">
      <h3 className="font-semibold">Не привязано к товару МойСклад: {formatNumber(availability.unlinked.length)}</h3>
      <p className="text-muted">Эти операции не учтены в добавке. Товар определяется только по ID, не по названию.</p>
      <ul className="grid gap-1">
        {availability.unlinked.map(operation => <li key={`${operation.kind}-${operation.id}`} className="grid gap-0.5">
          <strong>{operation.kind === 'release' ? 'Выпуск' : 'Сборка'} · {operation.title} · {formatNumber(operation.quantity)}</strong>
          <span className="text-muted">{operation.reason}</span>
        </li>)}
      </ul>
    </section>}
    {forecastEnabled && <section className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Прогноз по оборотам</h3>
        <Button size="sm" variant="secondary" disabled={Boolean(forecastStatus?.stage)} onClick={() => void loadForecast(true)}>
          {forecastStatus?.error ? 'Повторить загрузку прогноза' : 'Обновить прогноз'}
        </Button>
      </div>
      <div className="grid gap-1 text-muted" role="status" aria-atomic="true">
        <p>{selectedWarehouse ? warehouseName(selectedWarehouse) : sort === 'weekly'
          ? 'Сортировка по наибольшему расходу на одном из выбранных складов.'
          : 'При выборе всех складов срок запаса показан по складу, где набор закончится раньше всего.'}</p>
        {forecastStatus?.stage && <p>Загружаем {stageLabel[forecastStatus.stage]}…{!forecast && ' Первый расчёт может занять несколько минут.'}</p>}
        {forecastStatus?.error && <p>
          {forecast ? 'Не удалось обновить прогноз' : 'Прогноз недоступен'}
          {forecastStatus.error.stage && ` · этап «${stageLabel[forecastStatus.error.stage]}»`}. {forecastStatus.error.message}
        </p>}
        {forecast && <p>
          {forecastStatus?.error || forecastStatus?.stage ? 'Последний успешный расчёт' : 'Рассчитано'} {moment(forecast.asOf)}
          {' · '}обороты по {calendarDate(forecast.historyThrough)}
          {products && ` · оценка для ${formatNumber(forecastCount)} из ${formatNumber(forecastCandidates.length)} наборов`}
        </p>}
        {forecast?.historyWarning && <p>Обороты загружены частично. {forecast.historyWarning}</p>}
      </div>
    </section>}
    <StockFilters label="Фильтры товаров" count={filterCount} onReset={filterCount || search ? resetProductFilters : undefined}
      search={<label className="grid min-w-0 gap-1 text-sm">Товар
        <Input type="search" aria-label="Поиск товара" placeholder="Название или артикул" value={search} onChange={event => setSearch(event.target.value)} />
      </label>}>
      {warehouses.size > 0 && <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">Склад МоегоСклада
        <select className="field-control compact" value={selectedWarehouse} onChange={event => setWarehouse(event.target.value)}>
          <option value="">Все выбранные склады</option>
          {[...warehouses.keys()].map(id => <option key={id} value={id}>{warehouseName(id)}</option>)}
        </select>
      </label>}
      <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">Сортировка товаров
        <select className="field-control compact" value={sort} onChange={event => setSort(event.target.value)}>
          <option value="name">По названию</option>
          <option value="localDesc">Дриповщица · сначала больше</option>
          <option value="localAsc">Дриповщица · сначала меньше</option>
          <option value="externalDesc">МойСклад · сначала больше</option>
          <option value="externalAsc">МойСклад · сначала меньше</option>
          {forecastEnabled && <option value="forecast">По сроку запаса</option>}
          {forecastEnabled && <option value="weekly">По расходу за 7 дней</option>}
        </select>
      </label>
      <label className="check-filter min-h-9"><input type="checkbox" checked={hideZero} onChange={event => setHideZero(event.target.checked)} />Скрыть нулевые остатки</label>
    </StockFilters>
    {forecast && result && <div className="flex flex-wrap gap-2" role="group" aria-label="Фильтр по сроку запаса">
      {(Object.keys(stockFilters) as StockFilter[]).map(filter =>
        <Button key={filter} type="button" size="sm" variant={activeFilter === filter ? 'primary' : 'secondary'}
          className="min-h-9" aria-pressed={activeFilter === filter} onClick={() => setStockFilter(filter)}>
          {stockFilters[filter]} · {formatNumber(counts[filter])}
        </Button>)}
    </div>}
    {rows.length ? <>
      {filledColumns.length > 0 && <div className="grid gap-4" role="group" aria-label="Подгруппы наборов">
        {filledColumns.map(([group, entries]) => renderGroup(group, entries))}
      </div>}
      {emptyGroups.length > 0 && <p className="sku-stock-empty-groups">Нет позиций: {emptyGroups.join(', ')}</p>}
      {otherRows.length > 0 && <section aria-label="Вне группы «Наборы дрипов»" className="grid gap-2">
        <h3 className="font-semibold">Вне группы «Наборы дрипов» · {formatNumber(otherRows.length)}</h3>
        <div className="min-w-0 rounded-lg border border-border">
          <StockGridHeader />
          <ul className="divide-y divide-border" aria-label="Остатки по товарам вне группы">{otherRows.map(renderRow)}</ul>
        </div>
      </section>}
      {smolProductRows.length > 0 && <section aria-label="Готовая продукция СМОЛ" className="grid gap-2">
        <h3 className="font-semibold">Готовая продукция СМОЛ · {formatNumber(smolProductRows.length)}</h3>
        <div className="min-w-0 rounded-lg border border-border">
          <StockGridHeader />
          <ul className="divide-y divide-border" aria-label="Остатки по готовой продукции СМОЛ">{smolProductRows.map(renderRow)}</ul>
        </div>
      </section>}
    </> : result && <p className="text-sm text-muted">
      {activeFilter === 'all' ? 'Товары не найдены.' : 'С таким сроком запаса ничего не найдено.'}
    </p>}
  </Card>
}
