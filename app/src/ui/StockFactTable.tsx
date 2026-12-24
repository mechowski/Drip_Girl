import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { formatNumber } from '@/domain/calculations'
import { formatDateTimeRu, isIsoDate } from '@/domain/dateFormat'
import { MOYSKLAD_SOURCE_LABELS, MOYSKLAD_SOURCE_SHORT_LABELS } from '@/domain/moySkladSources'
import { formatStockFactDate, normalizeStockFact, stockFactAmounts, stockFactType } from '@/domain/stockFacts'
import type { CatalogCategory, StockFact } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import { refreshMoySklad, updateStockFact } from '@/persistence/actions'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { moySkladSkuReport } from '@/persistence/moySkladSku'
import { serverCommand, serverMode } from '@/persistence/remote'
import { DateField } from './DateField'
import { Button, Card, Field, Input, Modal, Tabs } from './components'

type StockRow = MoySkladSkuReport['rows'][number]
const categoryLabels: Record<CatalogCategory, string> = MOYSKLAD_SOURCE_LABELS
const moment = (value: string) => { const text = formatDateTimeRu(value); return text ? `${text} МСК` : '' }
const amountLabel = (value: number | null) => value === null ? 'Нет данных' : `${formatNumber(value)} шт.`
const dateOrEmpty = (value?: string) => value && isIsoDate(value) ? value : ''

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

function StockFactCard({ row, fact, onClose }: { row: StockRow; fact: StockFact; onClose: () => void }) {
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
  const preview = stockFactAmounts(row.physical, previewQuantity)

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
        <div><span>Кол-во по МС</span><strong>{amountLabel(row.physical)}</strong></div>
        <div><span>Факт в цеху</span><strong>{amountLabel(preview.workshop)}</strong></div>
        <div><span>Дальний склад</span><strong>{amountLabel(preview.warehouse)}</strong></div>
        <div><span>Итого на утро</span><strong>{amountLabel(preview.total)}</strong></div>
      </div>
      {preview.overMs && <p className="notice">Факт в цеху больше остатка МоегоСклада. Дальний склад рассчитан как 0.</p>}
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
  const [category, setCategory] = useState<CatalogCategory>('sets')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [refreshing, setRefreshing] = useState(false)
  const report = useMemo(() => moySkladSkuReport(data), [data])
  const source = data.settings.moySkladSources?.[category]
  const configured = Boolean(source?.groups.length && source?.storeIds.length)
  const facts = data.settings.stockFacts ?? {}
  const query = search.trim().toLocaleLowerCase('ru')
  const rows = report.rows
    .filter(row => row.categories.includes(category))
    .map(row => {
      const fact = facts[row.id] ?? {}
      return { row, fact, type: stockFactType(row), amounts: stockFactAmounts(row.physical, fact.workshopQuantity) }
    })
    .filter(({ row, fact, type }) => !query || [row.name, row.article, type, fact.workshopAddress, fact.warehouseAddress]
      .some(value => value?.toLocaleLowerCase('ru').includes(query)))
    .sort((left, right) => left.type.localeCompare(right.type, 'ru') || left.row.name.localeCompare(right.row.name, 'ru'))
  const selectedRow = selectedId ? report.rows.find(row => row.id === selectedId) : undefined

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
        <p className="text-sm text-muted">Факт в цеху вводится вручную; дальний склад считается как остаток МоегоСклада минус факт в цеху.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {serverMode() && <Button size="sm" variant="secondary" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? 'Обновляем…' : 'Обновить остатки по товарам'}
        </Button>}
        {report.snapshotAt && <span className="text-sm text-muted">Обновлено {moment(report.snapshotAt)}</span>}
      </div>
    </div>
    {!configured && <p className="text-sm">Выберите группы и склады для этой категории.{' '}
      <Link to="/admin?section=moysklad" className="underline">Настройки МоегоСклада</Link>
    </p>}
    {!report.snapshotAt && <p className="text-sm text-muted">Снимок остатков ещё не загружен.</p>}
    <div className="flex flex-wrap items-end gap-3">
      <div className="grid gap-1 text-sm">
        <span className="font-medium">Категория</span>
        <Tabs label="Категория товаров">
          {(Object.keys(categoryLabels) as CatalogCategory[]).map(value =>
            <button key={value} type="button" aria-pressed={category === value} aria-label={categoryLabels[value]} title={categoryLabels[value]}
              onClick={() => { setCategory(value); setSelectedId(undefined) }}>{MOYSKLAD_SOURCE_SHORT_LABELS[value]}</button>)}
        </Tabs>
      </div>
      <label className="grid min-w-0 flex-1 basis-56 gap-1 text-sm font-medium">Поиск по товарам и адресам
        <Input type="search" placeholder="Например, Гуджи" aria-describedby="stock-search-help" value={search} onChange={event => setSearch(event.target.value)} />
        <span id="stock-search-help" aria-hidden="true" className="text-sm text-muted">Название, артикул, тип или адрес</span>
      </label>
    </div>
    {rows.length ? <div className="stock-fact-scroll">
      <table className="stock-fact-table" aria-label="Факт по товарам">
        <thead>
          <tr>
            <th scope="col">Тип</th>
            <th scope="col">Наименование</th>
            <th scope="col">Сток цех</th>
            <th scope="col">Дата · цех</th>
            <th scope="col">Адрес · цех</th>
            <th scope="col" className="num">Кол-во дальний</th>
            <th scope="col">Дата · дальний</th>
            <th scope="col">Адрес · дальний</th>
            <th scope="col" className="num">Кол-во по МС</th>
            <th scope="col" className="num">Итого на утро</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, fact, type, amounts }) => <tr key={row.id}>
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
    </div> : <p className="text-sm text-muted">{query ? 'По запросу ничего не найдено.' : 'В этой категории пока нет товаров.'}</p>}
    {selectedRow && <StockFactCard row={selectedRow} fact={facts[selectedRow.id] ?? {}} onClose={() => setSelectedId(undefined)} />}
  </Card>
}
