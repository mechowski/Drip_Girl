import { ChevronDown } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { formatNumber } from '@/domain/calculations'
import type { CatalogCategory, MoySkladSkuStoreStock } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { readServerSetForecast, serverCommand } from '@/persistence/remote'
import { Button, Card, Input } from './components'

type StockReport = MoySkladSkuReport & { refreshError?: string }
type SetForecastRow = {
  id: string
  from: string | null
  to: string
  historyDays: number
  sold: number | null
  rate: number | null
  available: number | null
  days: number | null
  unknownDays: number
  stockoutDays: number
  lastSale: string | null
  startsAtFirstSale: boolean
  preliminary: boolean
}
type SetForecast = { asOf: string; salesThrough: string; historyWarning?: string; rows: SetForecastRow[] }
type ForecastStage = 'sales' | 'history' | 'balance'
type ForecastLoad = { stage?: ForecastStage; report?: SetForecast; error?: { stage?: ForecastStage; message: string } }

const stageLabel = { sales: 'продажи', history: 'историю наличия', balance: 'свободный остаток' }

const display = (value: number | null, unit: string) => value === null ? 'Нет данных' : `${formatNumber(value)} ${unit}`.trim()
const moment = (value: string) => new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })
const calendarDate = (value: string) => value.split('-').reverse().join('.')

function forecastLabel(row: SetForecastRow) {
  if (row.sold === null) return 'Нет данных о продажах'
  if (row.sold === 0) return 'Пока нет продаж'
  if (row.available === null) return 'Нет данных об остатке'
  if (row.days === null) return 'Недостаточно данных'
  if (row.available === 0) return 'Закончился'
  if (row.days < 1) return 'Меньше дня'
  return `≈ ${formatNumber(Math.floor(row.days))} дн.`
}

function SetForecastDetails({ row }: { row: SetForecastRow }) {
  const metrics = [
    ['Свободно с учётом резервов', display(row.available, 'наб.')],
    ['Продано за период', display(row.sold, 'наб.')],
    ['Средние продажи', display(row.rate, 'наб. в день')],
    ['Последняя продажа', row.lastSale ? calendarDate(row.lastSale) : 'Нет данных'],
  ]
  return <section className="rounded-lg border border-border p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-semibold">На сколько хватит запаса</h3>
      <strong className="text-accent-foreground">{forecastLabel(row)}</strong>
    </div>
    <dl className="mt-3 grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-4">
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
      {row.startsAtFirstSale && ' · период начат с первой продажи'}
      {row.historyDays < 7 && ' · меньше недели наблюдений'}
      {row.unknownDays > 0 && ` · дней с неизвестным наличием ${formatNumber(row.unknownDays)}`}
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
  const [sort, setSort] = useState('name')
  const request = useRef(0)
  const forecastRequest = useRef<AbortController | null>(null)
  const { moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot } = data.settings
  const settingsRevision = JSON.stringify([moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot?.startedAt])
  const source = moySkladSources?.[category]
  const configured = Boolean(source?.groups.length && source.storeIds.length)
  const forecastEnabled = category === 'sets' && configured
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
    show({ stage: 'sales' })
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
  const forecastsById = new Map(forecast?.rows.map(row => [row.id, row]))
  const storeIds = source?.storeIds ?? []
  const inCategory = (store: MoySkladSkuStoreStock) => source?.storeIds.includes(store.storeId) ?? true
  const products = result?.rows.filter(row => row.categories.includes(category)).map(row => ({
    ...row,
    stores: row.stores?.filter(inCategory),
    observedStores: row.observedStores?.filter(inCategory),
  }))
  const warehouses = new Map(products?.flatMap(row => (row.stores ?? []).map(store => [store.storeId, store.name] as const)))
  const selectedWarehouse = warehouses.has(warehouse) ? warehouse : ''
  const rows = products?.map(row => ({
    row,
    local: row.localPhysical ?? 0,
    external: selectedWarehouse ? row.stores?.find(store => store.storeId === selectedWarehouse)?.quantity ?? null : row.physical,
    forecastRow: forecastsById.get(row.id),
  })).filter(({ row, local, forecastRow }) => {
    const empty = local === 0 && row.local === 0 && !result?.staleSnapshot && storeIds.length > 0 &&
      storeIds.every(id => row.stores?.find(store => store.storeId === id)?.quantity === 0)
    const depleted = sort === 'forecast' && forecastRow?.days === 0 && forecastRow.available === 0
    return (!hideZero || !empty || depleted) &&
      (!query || [row.name, row.article].some(value => value.toLocaleLowerCase('ru').includes(query)))
  })
  rows?.sort((a, b) => {
    const byName = a.row.name.localeCompare(b.row.name, 'ru') || a.row.article.localeCompare(b.row.article, 'ru')
    if (sort === 'forecast') {
      const left = a.forecastRow?.days ?? Infinity
      const right = b.forecastRow?.days ?? Infinity
      return left === right ? byName : left - right
    }
    const left = sort.startsWith('local') ? a.local : a.external
    const right = sort.startsWith('local') ? b.local : b.external
    if (sort === 'name' || left === right) return byName
    if (left === null) return 1
    if (right === null) return -1
    return sort.endsWith('Asc') ? left - right : right - left
  })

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
        <h3 className="font-semibold">Прогноз по всем настроенным складам наборов</h3>
        <Button size="sm" variant="secondary" disabled={Boolean(forecastStatus?.stage)} onClick={() => void loadForecast(true)}>
          {forecastStatus?.error ? 'Повторить загрузку прогноза' : 'Обновить прогноз'}
        </Button>
      </div>
      <div className="grid gap-1 text-muted" role="status" aria-atomic="true">
        {forecastStatus?.stage && <p>Загружаем {stageLabel[forecastStatus.stage]}…{!forecast && ' Первый расчёт может занять несколько минут.'}</p>}
        {forecastStatus?.error && <p>
          {forecast ? 'Не удалось обновить прогноз' : 'Прогноз недоступен'}
          {forecastStatus.error.stage && ` · этап «${stageLabel[forecastStatus.error.stage]}»`}. {forecastStatus.error.message}
        </p>}
        {forecast && <p>
          {forecastStatus?.error || forecastStatus?.stage ? 'Последний успешный расчёт' : 'Рассчитано'} {moment(forecast.asOf)}
          {' · '}продажи по {calendarDate(forecast.salesThrough)} · оценка для {formatNumber(forecast.rows.filter(row => row.days !== null).length)} из {formatNumber(forecast.rows.length)} наборов
        </p>}
        {forecast?.historyWarning && <p>История наличия загружена частично. {forecast.historyWarning}</p>}
      </div>
    </section>}
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">Товар
        <Input className="field-control compact" aria-label="Поиск товара" placeholder="Название или артикул" value={search} onChange={event => setSearch(event.target.value)} />
      </label>
      {warehouses.size > 0 && <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">Склад МоегоСклада
        <select className="field-control compact" value={selectedWarehouse} onChange={event => setWarehouse(event.target.value)}>
          <option value="">Все выбранные склады</option>
          {[...warehouses].map(([id, name]) => <option key={id} value={id}>{name === id ? `Склад ${id}` : name}</option>)}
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
        </select>
      </label>
      <label className="check-filter min-h-9"><input type="checkbox" checked={hideZero} onChange={event => setHideZero(event.target.checked)} />Скрыть нулевые остатки</label>
    </div>
    {rows?.length ? <div>
      <div className="sku-stock-heading text-sm text-muted"><span>Товар</span><span>Дриповщица</span><span>МойСклад</span></div>
      <ul className="divide-y divide-border" aria-label="Остатки по товарам">{rows.map(({ row, local, external, forecastRow }) => {
        const unit = category === 'sets' ? 'наб.' : 'шт.'
        const externalUnit = selectedWarehouse ? row.storesUnit || 'ед.' : unit
        return <li key={row.id} className="min-w-0 [overflow-wrap:anywhere]">
          <details className="group">
            <summary className="sku-stock-summary rounded-lg group-open:bg-secondary/50">
              <span>
                <strong>{row.name}</strong>{row.article && <span className="ml-2 text-sm text-muted">{row.article}</span>}
                {forecastRow && <span className="mt-1 block text-sm font-medium text-accent-foreground">
                  Прогноз · {forecastLabel(forecastRow)}{forecastRow.preliminary && forecastRow.days !== null && ' · предварительно'}
                </span>}
              </span>
              <span className="sku-stock-number"><span className="sku-stock-mobile-label">Дриповщица</span>{display(local, unit)}</span>
              <span className="sku-stock-number"><span className="sku-stock-mobile-label">МойСклад</span>{display(external, externalUnit)}{' '}
                <ChevronDown size={16} className="inline-block align-middle text-muted group-open:rotate-180" aria-hidden="true" />
                {!selectedWarehouse && row.available !== null && (row.local !== 0 || row.reserved !== 0) &&
                  <span className="block text-sm font-normal text-muted">Доступно в учёте {display(row.available, unit)}</span>}
              </span>
            </summary>
            <div className="grid gap-3 px-2 pb-4 pt-3 text-sm">
              <div className="grid items-start gap-3 md:grid-cols-2">
                <div className="grid gap-3">
                  <section className="rounded-lg border border-border px-4 pb-1 pt-3">
                    <h3 className="font-semibold">МойСклад · принятые остатки</h3>
                    {row.stores?.length ? <WarehouseStock stores={row.stores} unit={row.storesUnit} />
                      : <p className="py-2.5 text-muted">{row.physical === null ? 'Нет данных по складам' : 'Без разбивки по складам'}</p>}
                  </section>
                  {row.observedStores?.length ? <section className="rounded-lg border border-border px-4 pb-1 pt-3">
                    <h3 className="font-semibold">МойСклад · ожидает принятия</h3>
                    <WarehouseStock stores={row.observedStores} unit={row.observedUnit} />
                  </section> : null}
                </div>
                <section className="rounded-lg border border-border p-3">
                  <h3 className="px-1 font-semibold">Остатки в учёте</h3>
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
              {forecastRow && <SetForecastDetails row={forecastRow} />}
              <p className="text-muted">Дриповщица ведёт остаток партий общим числом для товара.</p>
            </div>
          </details>
        </li>
      })}</ul>
    </div> : result && <p className="text-sm text-muted">Товары не найдены.</p>}
  </Card>
}
