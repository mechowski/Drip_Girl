import { useEffect, useState } from 'react'
import { formatNumber } from '@/domain/calculations'
import type { AssemblyReport, ProductionEntry } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import { serverCommand } from '@/persistence/remote'
import { Button, Card, Field, Input, Modal } from './components'
import { MoySkladEntry } from './MoySkladEntry'

interface StockReport {
  rows: Array<{ id: string; name: string; article: string; physical: number | null; local: number; reserved: number; total: number | null; available: number | null }>
  snapshotAt?: string
  unlinkedReleases: number
  unlinkedAssemblies: number
  releases: Array<{ productId: string; entry: ProductionEntry }>
  assemblies: Array<{ productId: string; report: AssemblyReport }>
}

const display = (value: number | null) => value === null ? 'Нет данных' : formatNumber(value)
const moment = (value: string) => new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })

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
  const selected = result?.rows.find(row => row.id === selectedId)
  const employeeName = (id: string) => {
    const employee = data.employees.find(row => row.id === id)
    return employee ? `${employee.lastName} ${employee.firstName}` : 'Неизвестный сотрудник'
  }
  async function load(refresh = false) {
    setBusy(true)
    setError('')
    try { setResult(await serverCommand<StockReport>(refresh ? 'refreshMoySkladSkuStock' : 'readMoySkladSkuStock', [])) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось получить остатки') }
    finally { setBusy(false) }
  }
  useEffect(() => { void load() }, [])
  const query = search.trim().toLocaleLowerCase('ru')
  const rows = result?.rows.filter(row => !query || [row.name, row.article].some(value => value.toLocaleLowerCase('ru').includes(query)))

  return <Card className="grid gap-4 mb-5">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2>Остатки по товарам МоегоСклада</h2>
      <Button variant="secondary" disabled={busy} onClick={() => void load(true)}>{busy ? 'Загружаем…' : 'Обновить остатки по товарам'}</Button>
    </div>
    <p className="text-sm text-muted">{result?.snapshotAt ? 'Последний принятый снимок: ' + moment(result.snapshotAt) : 'Снимок остатков ещё не загружен.'}</p>
    {error && <p role="alert">{error}</p>}
    {result && (result.unlinkedReleases > 0 || result.unlinkedAssemblies > 0) &&
      <p className="text-sm text-muted">Без привязки к товарам: выпусков {result.unlinkedReleases}, отчётов сборки {result.unlinkedAssemblies}.</p>}
    <Field label="Поиск товара"><Input value={search} onChange={event => setSearch(event.target.value)} /></Field>
    {rows?.length ? <ul className="grid gap-2">{rows.map(row => <li key={row.id} className="grid gap-1 break-words rounded-md border p-3">
      <strong>{row.name}{row.article ? ` · ${row.article}` : ''}</strong>
      <span>МойСклад: {display(row.physical)} · локально: {formatNumber(row.local)} · итог: {display(row.total)}</span>
      <span>Резерв: {formatNumber(row.reserved)} · доступно: {display(row.available)}</span>
      <div><Button size="sm" variant="secondary" onClick={() => setSelectedId(row.id)}>Выпуски</Button></div>
    </li>)}</ul> : result && <p>Товары не найдены.</p>}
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
