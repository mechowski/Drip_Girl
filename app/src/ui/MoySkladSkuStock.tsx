import { useCallback, useEffect, useRef, useState } from 'react'
import { formatNumber } from '@/domain/calculations'
import type { AssemblyReport, MoySkladSkuStoreStock } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { serverCommand } from '@/persistence/remote'
import { Button, Card, Field, Input, Modal } from './components'
import { MoySkladEntry } from './MoySkladEntry'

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

function AssemblyPosting({ report, update }: { report: AssemblyReport; update: () => Promise<void> }) {
  const marked = report.moySkladPostedQuantity ?? 0
  const [draft, setDraft] = useState<string>()
  const [link, setLink] = useState(report.moySkladLink ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(quantity: number) {
    setBusy(true)
    setError('')
    try {
      await serverCommand('markMoySkladAssembly', [report.id, quantity, link])
      await update()
      setDraft(undefined)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось сохранить отметку') }
    finally { setBusy(false) }
  }

  return <div className="grid gap-2">
    <p>Собрано: {report.quantity} · проведено: {marked} · осталось: {report.quantity - marked} наб.</p>
    {marked !== (report.moySkladAppliedQuantity ?? 0) && <p className="text-sm text-muted">Ожидает обновления стока</p>}
    <label><input type="checkbox" disabled={busy} checked={report.quantity > 0 && marked === report.quantity}
      onChange={event => void save(event.target.checked ? report.quantity : 0)} /> Проведено в МС</label>
    {report.moySkladLink && <a href={report.moySkladLink} target="_blank" rel="noreferrer">Техоперация в МоемСкладе</a>}
    {draft === undefined ? <div><Button variant="ghost" size="sm" onClick={() => setDraft(String(marked))}>Указать проведённое количество</Button></div>
      : <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void save(Number(draft)) }}>
        <Field label="Проведено, наб."><Input type="number" min={0} max={report.quantity} step={1} required value={draft}
          onChange={event => setDraft(event.target.value)} /></Field>
        <Field label="Ссылка на техоперацию"><Input type="url" value={link} onChange={event => setLink(event.target.value)} /></Field>
        <div className="flex gap-2"><Button disabled={busy}>Сохранить</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>Отмена</Button></div>
      </form>}
    {error && <p role="alert">{error}</p>}
  </div>
}

export function MoySkladSkuStock({ data }: { data: AppData }) {
  const [result, setResult] = useState<StockReport>()
  const [selectedId, setSelectedId] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const request = useRef(0)
  const { moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot } = data.settings
  const settingsRevision = JSON.stringify([moySkladSources, moySkladUnitsPerItem, moySkladSkuSnapshot?.startedAt])
  const selected = result?.rows.find(row => row.id === selectedId)
  const employeeName = (id: string) => {
    const employee = data.employees.find(row => row.id === id)
    return employee ? `${employee.lastName} ${employee.firstName}` : 'Неизвестный сотрудник'
  }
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

  return <Card className="grid gap-4 mb-5">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2>Остатки дрипов и наборов</h2>
      <Button variant="secondary" disabled={busy} onClick={() => void load(true)}>{busy ? 'Загружаем…' : 'Обновить остатки по товарам'}</Button>
    </div>
    <p className="text-sm text-muted">{result?.snapshotAt ? 'Последний принятый снимок: ' + moment(result.snapshotAt) : 'Снимок остатков ещё не загружен.'}</p>
    {result?.staleSnapshot && <p className="text-sm text-muted">Выбор складов, групп или единиц отличается от принятого снимка либо неизвестен. Обновите остатки.</p>}
    {(error || result?.refreshError) && <p role="alert">{error || result?.refreshError}</p>}
    {result?.observedAt && <p className="text-sm text-muted">Получено из МоегоСклада {moment(result.observedAt)}{result.staleObserved && ' при прежних настройках'}. Эти данные ещё не приняты в учёт.</p>}
    {result && (result.unlinkedReleases > 0 || result.unlinkedAssemblies > 0) &&
      <p className="text-sm text-muted">Без привязки к товарам: выпусков {result.unlinkedReleases}, отчётов сборки {result.unlinkedAssemblies}.</p>}
    <p className="text-sm text-muted">Учёт партий Дриповщицы ведётся общим остатком. Для расчёта разницы «Дриповщица − МойСклад» нужен сопоставимый склад.</p>
    <Field label="Поиск товара"><Input value={search} onChange={event => setSearch(event.target.value)} /></Field>
    {rows?.length ? <ul className="grid gap-3">{rows.map(row => {
      const isSet = row.categories.includes('sets')
      const unit = isSet ? 'наб.' : 'шт.'
      return <li key={row.id} className="grid min-w-0 gap-2 break-words rounded-md border p-3">
        <strong>{row.name}{row.article ? ` · ${row.article}` : ''}</strong>
        <div className="grid gap-2 md:grid-cols-2">
          <div>
            <p className="font-semibold">Дриповщица · {isSet ? 'наборы' : 'дрипы'}</p>
            <p>Физический остаток: {display(row.localPhysical, unit)}</p>
            {isSet && row.assembled !== null && <p>Собрано по отчётам: {display(row.assembled, unit)}</p>}
            <p>Расхождение: нет сопоставимого склада</p>
          </div>
          <div>
            <p className="font-semibold">МойСклад · принятые данные</p>
            {row.stores?.length ? <WarehouseStock stores={row.stores} unit={row.storesUnit} />
              : <p>{display(row.physical, unit)}{row.physical !== null && ' · без разбивки по складам'}</p>}
            {row.observedStores?.length ? <>
              <p className="mt-2 font-semibold">МойСклад · получено при обновлении</p>
              <WarehouseStock stores={row.observedStores} unit={row.observedUnit} />
            </> : undefined}
          </div>
        </div>
        <p className="text-sm text-muted">Учётный остаток: {display(row.total, unit)} · непроведённые движения: {display(row.local, unit)} · резерв: {display(row.reserved, unit)} · доступно: {display(row.available, unit)}</p>
        <div><Button size="sm" variant="secondary" onClick={() => setSelectedId(row.id)}>Выпуски</Button></div>
      </li>
    })}</ul> : result && <p>Товары не найдены.</p>}
    {selected && <Modal title={`Выпуски · ${selected.name}`} wide onClose={() => setSelectedId(undefined)}>
      <div className="grid gap-3">
        {result?.releases.filter(row => row.productId === selected.id).map(({ entry }) => <section key={entry.id} className="grid gap-2 rounded-md border p-3">
          <p>{moment(entry.createdAt)} · {employeeName(entry.responsibleId)}</p>
          <MoySkladEntry entry={entry} onSave={() => load()} onRefresh={() => load(true)} />
        </section>)}
        {result?.assemblies.filter(row => row.productId === selected.id).map(({ report }) => <section key={report.id} className="grid gap-2 rounded-md border p-3">
          <p>{moment(report.createdAt)} · {(report.participantIds ?? (report.employeeId ? [report.employeeId] : [])).map(employeeName).join(', ')}</p>
          <AssemblyPosting report={report} update={() => load()} />
        </section>)}
        {!result?.releases.some(row => row.productId === selected.id) && !result?.assemblies.some(row => row.productId === selected.id) && <p>У товара нет зарегистрированных выпусков.</p>}
      </div>
    </Modal>}
  </Card>
}
