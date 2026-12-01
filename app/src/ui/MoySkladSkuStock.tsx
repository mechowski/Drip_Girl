import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { formatNumber } from '@/domain/calculations'
import type { MoySkladSkuStoreStock } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { serverCommand } from '@/persistence/remote'
import { Button, Card, Input } from './components'

type StockReport = MoySkladSkuReport & { refreshError?: string }

const display = (value: number | null, unit: string) => value === null ? 'Нет данных' : `${formatNumber(value)} ${unit}`.trim()
const moment = (value: string) => new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })

function WarehouseStock({ stores, unit }: { stores: MoySkladSkuStoreStock[]; unit?: string }) {
  return <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1">
    {stores.map(store => <div key={store.storeId} className="contents">
      <dt>{store.name === store.storeId ? `Склад ${store.storeId}` : store.name}</dt>
      <dd className="text-right">{display(store.quantity, unit || 'ед. МоегоСклада')}</dd>
    </div>)}
  </dl>
}

export function MoySkladSkuStock({ data }: { data: AppData }) {
  const [result, setResult] = useState<StockReport>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const request = useRef(0)
  const { moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot } = data.settings
  const settingsRevision = JSON.stringify([moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot?.startedAt])
  const sourceNames = [['drips', 'дрипы'], ['sets', 'готовые наборы']] as const
  const configured = sourceNames.filter(([key]) => moySkladSources?.[key].groups.length && moySkladSources[key].storeIds.length)
  const missing = sourceNames.filter(([key]) => !configured.some(([configuredKey]) => key === configuredKey))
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
  const query = search.trim().toLocaleLowerCase('ru')
  const rows = result?.rows.filter(row => !query || [row.name, row.article].some(value => value.toLocaleLowerCase('ru').includes(query)))

  return <Card className="grid gap-3 mb-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Остатки дрипов и наборов</h2>
      <Button size="sm" variant="secondary" disabled={busy || !configured.length} onClick={() => void load(true)}>
        {busy ? 'Загружаем…' : 'Обновить остатки по товарам'}
      </Button>
    </div>
    {missing.length > 0 && <p className="text-sm">Выберите группы и склады · {missing.map(([, label]) => label).join(', ')}.{' '}
      <Link to="/admin?section=moysklad" className="underline">Настройки МоегоСклада</Link>
    </p>}
    {result?.snapshotAt && <p className="text-sm text-muted">Обновлено {moment(result.snapshotAt)}{result.staleSnapshot && ' · настройки изменились'}</p>}
    {configured.length > 0 && !result?.snapshotAt && !busy && <p className="text-sm text-muted">Снимок остатков ещё не загружен.</p>}
    {(error || result?.refreshError) && <p role="alert">{error || result?.refreshError}</p>}
    {result?.observedAt && <p className="text-sm text-muted">Получено {moment(result.observedAt)}{result.staleObserved && ' при прежних настройках'} · ожидает принятия в учёт.</p>}
    <div className="w-full sm:w-80"><Input className="field-control compact" aria-label="Поиск товара" placeholder="Название или артикул" value={search} onChange={event => setSearch(event.target.value)} /></div>
    {rows?.length ? <div>
      <div className="sku-stock-heading text-sm text-muted"><span>Товар</span><span>Дриповщица</span><span>МойСклад</span></div>
      <ul className="divide-y divide-border">{rows.map(row => {
        const unit = row.categories.includes('sets') ? 'наб.' : 'шт.'
        const stores = row.observedStores ?? row.stores
        const hasStoreData = stores?.some(store => store.quantity !== null)
        return <li key={row.id} className="min-w-0 [overflow-wrap:anywhere]">
          <details>
            <summary className="sku-stock-summary">
              <span><strong>{row.name}</strong>{row.article && <span className="ml-2 text-sm text-muted">{row.article}</span>}</span>
              <span><span className="sku-stock-mobile-label">Дриповщица</span>{display(row.localPhysical, unit)}</span>
              <span><span className="sku-stock-mobile-label">МойСклад</span>{hasStoreData && (row.observedStores || row.physical === null)
                ? (stores?.length === 1 ? display(stores[0].quantity, (row.observedUnit ?? row.storesUnit) || 'ед.') : `По складам (${stores?.length})`)
                : display(row.physical, unit)} <span className="text-muted" aria-hidden="true">⌄</span></span>
            </summary>
            <div className="grid gap-2 px-2 pb-3 text-sm">
              {row.stores?.length ? <div><p className="font-semibold">МойСклад · принятые остатки</p><WarehouseStock stores={row.stores} unit={row.storesUnit} /></div>
                : row.physical !== null && <p>МойСклад · без разбивки по складам</p>}
              {row.observedStores?.length ? <div><p className="font-semibold">МойСклад · получено при обновлении</p><WarehouseStock stores={row.observedStores} unit={row.observedUnit} /></div> : null}
              {row.assembled !== null && <p>Собрано по отчётам: {display(row.assembled, unit)}</p>}
              <p className="text-muted">Учётный остаток {display(row.total, unit)} · движения {display(row.local, unit)} · резерв {display(row.reserved, unit)} · доступно {display(row.available, unit)}</p>
              <p className="text-muted">Расхождение недоступно: партии Дриповщицы учитываются общим остатком.</p>
            </div>
          </details>
        </li>
      })}</ul>
    </div> : result && <p className="text-sm text-muted">Товары не найдены.</p>}
  </Card>
}
