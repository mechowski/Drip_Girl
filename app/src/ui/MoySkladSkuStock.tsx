import { StockFilters } from './StockFilters'
import { ChevronRight } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { formatNumber } from '@/domain/calculations'
import type { CatalogCategory, MoySkladSkuStoreStock } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { readServerSetForecast, serverCommand } from '@/persistence/remote'
import { Button, Card, Input, Modal } from './components'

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

const stageLabel = { history: 'обороты по складам', balance: 'свободный остаток' }
const stockFilters = {
  all: 'Все наборы', depleted: 'Закончились', soon: 'До 7 дней', stocked: 'Больше 7 дней', unknown: 'Без оценки',
}
type StockFilter = keyof typeof stockFilters
const setSubgroups = ['Другое', 'x16', 'x30', 'x6', 'x6 МЕГА']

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

export function MoySkladSkuStock({ data, category }: { data: AppData; category: CatalogCategory }) {
  const [result, setResult] = useState<StockReport>()
  const [forecastResult, setForecast] = useState<{ revision: string; status: ForecastLoad }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [hideZero, setHideZero] = useState(true)
  const [warehouse, setWarehouse] = useState('')
  const [sortChoice, setSort] = useState('')
  const [stockFilter, setStockFilter] = useState<StockFilter>('all')
  const [selectedProductId, setSelectedProductId] = useState<string>()
  const request = useRef(0)
  const forecastRequest = useRef<AbortController | null>(null)
  const { moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot } = data.settings
  const settingsRevision = JSON.stringify([moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot?.startedAt])
  const source = moySkladSources?.[category]
  const configured = Boolean(source?.groups.length && source.storeIds.length)
  const forecastEnabled = category === 'sets' && configured
  const sort = sortChoice || (forecastEnabled ? 'forecast' : 'name')
  const forecastRevision = JSON.stringify([source, moySkladUnitsPerItem, data.settings.moySkladCatalog?.updatedAt])
  const forecastStatus = forecastResult?.revision === forecastRevision ? forecastResult.status : undefined
  const forecast = forecastStatus?.report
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
  const storeIds = source?.storeIds ?? []
  const inCategory = (store: MoySkladSkuStoreStock) => source?.storeIds.includes(store.storeId) ?? true
  const products = result?.rows.filter(row => row.categories.includes(category)).map(row => ({
    ...row,
    stores: row.stores?.filter(inCategory),
    observedStores: row.observedStores?.filter(inCategory),
  }))
  const warehouses = new Map(products?.flatMap(row => (row.stores ?? []).map(store => [store.storeId, store.name] as const)))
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
  const forecastCount = products?.filter(row => forecastsById.get(row.id)?.some(entry => entry.days !== null)).length ?? 0
  const matchingRows = products?.map(row => {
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
    return {
      row, forecasts, nearest, highestSpend, status,
      local: row.localPhysical ?? 0,
      external: selectedWarehouse ? row.stores?.find(store => store.storeId === selectedWarehouse)?.quantity ?? null : row.physical,
    }
  }).filter(({ row, local, status }) => {
    const empty = local === 0 && row.local === 0 && !result?.staleSnapshot && storeIds.length > 0 &&
      storeIds.every(id => row.stores?.find(store => store.storeId === id)?.quantity === 0)
    return (!hideZero || !empty || status === 'depleted') &&
      (!query || [row.name, row.article].some(value => value.toLocaleLowerCase('ru').includes(query)))
  }) ?? []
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
  const selectedProduct = rows.find(({ row }) => row.id === selectedProductId)
  rows.sort((a, b) => {
    const byName = a.row.name.localeCompare(b.row.name, 'ru') || a.row.article.localeCompare(b.row.article, 'ru')
    if (sort === 'forecast') {
      const left = a.nearest?.days ?? Infinity
      const right = b.nearest?.days ?? Infinity
      return left === right ? byName : left - right
    }
    if (sort === 'weekly') {
      const left = a.highestSpend?.weeklyOutcomes?.[0]?.outcome ?? -1
      const right = b.highestSpend?.weeklyOutcomes?.[0]?.outcome ?? -1
      return right - left || byName
    }
    const left = sort.startsWith('local') ? a.local : a.external
    const right = sort.startsWith('local') ? b.local : b.external
    if (sort === 'name' || left === right) return byName
    if (left === null) return 1
    if (right === null) return -1
    return sort.endsWith('Asc') ? left - right : right - left
  })

  const columns = new Map<string, typeof rows>(setSubgroups.map(name => [name, []]))
  const otherRows: typeof rows = []
  if (category === 'sets') {
    for (const entry of rows) {
      const group = setSubgroup(entry.row.group)
      if (!group) otherRows.push(entry)
      else if (columns.has(group)) columns.get(group)?.push(entry)
      else columns.set(group, [entry])
    }
  }
  // Колонки занимают только непустые подгруппы; пустые собираем в компактную
  // строку под доской, чтобы они не сжимали карточки товаров.
  const filledColumns = [...columns].filter(([, entries]) => entries.length > 0)
  const emptyGroups = [...columns].filter(([, entries]) => entries.length === 0).map(([group]) => group)

  const renderRow = ({ row, local, external, forecasts, nearest, highestSpend, status }: (typeof rows)[number]) => {
    const unit = category === 'sets' ? 'наб.' : 'шт.'
    const externalUnit = selectedWarehouse ? row.storesUnit || 'ед.' : unit
    const estimate = nearest ?? forecasts[0]
    const activity = sort === 'weekly' ? highestSpend : estimate
    const week = activity?.weeklyOutcomes?.[0]
    return <li key={row.id} className="min-w-0 [overflow-wrap:anywhere]">
      <button type="button" className="sku-stock-summary rounded-lg" aria-haspopup="dialog"
        onClick={() => setSelectedProductId(row.id)}>
        <span>
          <strong>{row.name}</strong>{row.article && <span className="ml-2 whitespace-nowrap text-sm text-muted">{row.article}</span>}
          {forecast && <span className="mt-1 block text-sm">
            {estimate ? <span className={status === 'depleted' || status === 'soon' ? 'font-semibold text-danger' : 'font-medium text-accent-foreground'}>
              {warehouseName(estimate.storeId)} · {forecastLabel(estimate)}{estimate.preliminary && estimate.days !== null && ' · предварительно'}
            </span> : <span className="text-muted">Без оценки запаса</span>}
            {activity && week?.outcome != null && <span className="text-muted">
              {activity.storeId !== estimate?.storeId && ` · ${warehouseName(activity.storeId)}`}
              {' · '}{display(week.outcome, 'наб.')} за {week.daysWithData === 7 ? '7 дней' : `${week.daysWithData} из 7 дней`}
            </span>}
          </span>}
        </span>
        <span className="sku-stock-number"><span className="sku-stock-mobile-label">Дриповщица</span>{display(local, unit)}</span>
        <span className="sku-stock-number"><span className="sku-stock-mobile-label">МойСклад</span>{display(external, externalUnit)}{' '}
          <ChevronRight size={16} className="inline-block align-middle text-muted" aria-hidden="true" />
          {!selectedWarehouse && row.available !== null && (row.local !== 0 || row.reserved !== 0) &&
            <span className="block text-sm font-normal text-muted">Доступно в учёте {display(row.available, unit)}</span>}
        </span>
      </button>
    </li>
  }

  const renderDetails = ({ row, forecasts }: (typeof rows)[number]) => {
    const unit = category === 'sets' ? 'наб.' : 'шт.'
    const weeklyMax = Math.max(1, ...forecasts.flatMap(estimate => estimate.weeklyOutcomes?.map(week => week.outcome ?? 0) ?? []))
    return <Modal title={row.name} onClose={() => setSelectedProductId(undefined)} wide>
      <div className="grid gap-3 text-sm">
        <div className="sku-stock-detail-grid grid items-start gap-3">
          <div className="grid gap-3">
            <section className="rounded-lg border border-border px-4 pb-1 pt-3">
              <h4 className="font-semibold">МойСклад · принятые остатки</h4>
              {row.stores?.length ? <WarehouseStock stores={row.stores} unit={row.storesUnit} />
                : <p className="py-2.5 text-muted">{row.physical === null ? 'Нет данных по складам' : 'Без разбивки по складам'}</p>}
            </section>
            {row.observedStores?.length ? <section className="rounded-lg border border-border px-4 pb-1 pt-3">
              <h4 className="font-semibold">МойСклад · ожидает принятия</h4>
              <WarehouseStock stores={row.observedStores} unit={row.observedUnit} />
            </section> : null}
          </div>
          <section className="rounded-lg border border-border p-3">
            <h4 className="px-1 font-semibold">Остатки в учёте</h4>
            <dl className="mt-2 grid grid-cols-2 gap-2 tabular-nums">
              {([
                ['Доступно', row.available], ['Учётный остаток', row.total],
                ['Резерв', row.reserved], ['Движения', row.local],
              ] as const).map(([label, value]) => <div key={label} className={`rounded-md px-2.5 py-2 ${label === 'Доступно' ? 'bg-accent' : 'bg-secondary/50'}`}>
                <dt className="text-muted">{label}</dt>
                <dd className="mt-0.5 font-semibold">{display(value, unit)}</dd>
              </div>)}
            </dl>
            {row.assembled !== null && <p className="mt-3 px-1 text-muted">Собрано по отчётам · {display(row.assembled, unit)}</p>}
          </section>
        </div>
        {forecasts.length > 0 && <section className="grid gap-2">
          <h4 className="font-semibold">На сколько хватит запаса</h4>
          <div className="sku-stock-detail-grid grid gap-3">
            {forecasts.map(estimate => <SetForecastDetails key={estimate.storeId} row={estimate}
              warehouse={warehouseName(estimate.storeId)} weeklyMax={weeklyMax} />)}
          </div>
          {forecasts[0].unassignedReserve !== 0 && <p className="text-muted">
            {forecasts[0].unassignedReserve === null
              ? 'Нет данных о резерве без привязки к складу.'
              : `Резерв без привязки к складу показан отдельно · ${display(forecasts[0].unassignedReserve, 'наб.')}`}
          </p>}
        </section>}
        <p className="text-muted">Дриповщица ведёт остаток партий общим числом для товара.</p>
      </div>
    </Modal>
  }

  return <Card className="grid gap-3 mb-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Остатки по товарам</h2>
      <Button size="sm" variant="secondary" disabled={busy || !configured} onClick={() => void load(true)}>
        {busy ? 'Загружаем…' : 'Обновить остатки по товарам'}
      </Button>
    </div>
    {!configured && <p className="text-sm">Выберите группы и склады для этой категории.{' '}
      <Link to="/admin?section=moysklad" className="underline">Настройки МоегоСклада</Link>
    </p>}
    {result?.snapshotAt && <p className="text-sm text-muted">Обновлено {moment(result.snapshotAt)}{result.staleSnapshot && ' · настройки изменились'}</p>}
    {configured && !result?.snapshotAt && !busy && <p className="text-sm text-muted">Снимок остатков ещё не загружен.</p>}
    {(error || result?.refreshError) && <p role="alert">{error || result?.refreshError}</p>}
    {result?.observedAt && <p className="text-sm text-muted">Получено {moment(result.observedAt)}{result.staleObserved && ' при прежних настройках'} · ожидает принятия в учёт.</p>}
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
          {products && ` · оценка для ${formatNumber(forecastCount)} из ${formatNumber(products.length)} наборов`}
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
    {rows.length ? category === 'sets' ? <>
      {filledColumns.length > 0 && <div className="sku-stock-board" role="group" aria-label="Подгруппы наборов">
        {filledColumns.map(([group, entries]) => <section key={group} aria-label={group}
          className="sku-stock-group min-w-0 rounded-lg border border-border">
          <div className="flex items-center justify-between gap-2 rounded-t-lg bg-secondary/50 px-3 py-2">
            <h3 className="min-w-0 break-words font-semibold">{group}</h3>
            <span className="text-sm tabular-nums text-muted" aria-label={`Товаров: ${entries.length}`}>{formatNumber(entries.length)}</span>
          </div>
          <ul className="divide-y divide-border" aria-label={`Остатки по товарам · ${group}`}>
            {entries.map(renderRow)}
          </ul>
        </section>)}
      </div>}
      {emptyGroups.length > 0 && <p className="sku-stock-empty-groups">Нет позиций: {emptyGroups.join(', ')}</p>}
      {otherRows.length > 0 && <section aria-label="Вне группы «Наборы дрипов»">
        <h3 className="border-b border-border px-2 py-2 font-semibold">Вне группы «Наборы дрипов» · {formatNumber(otherRows.length)}</h3>
        <div className="sku-stock-heading text-sm text-muted"><span>Товар</span><span>Дриповщица</span><span>МойСклад</span></div>
        <ul className="divide-y divide-border" aria-label="Остатки по товарам вне группы">{otherRows.map(renderRow)}</ul>
      </section>}
    </> : <div>
      <div className="sku-stock-heading text-sm text-muted"><span>Товар</span><span>Дриповщица</span><span>МойСклад</span></div>
      <ul className="divide-y divide-border" aria-label="Остатки по товарам">{rows.map(renderRow)}</ul>
    </div> : result && <p className="text-sm text-muted">
      {activeFilter === 'all' ? 'Товары не найдены.' : 'С таким сроком запаса ничего не найдено.'}
    </p>}
    {selectedProduct && renderDetails(selectedProduct)}
  </Card>
}
