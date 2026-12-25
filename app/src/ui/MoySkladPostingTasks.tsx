import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { assemblyParticipantIds } from '@/domain/assemblyReports'
import { formatNumber } from '@/domain/calculations'
import { moySkladAppliedQuantity, moySkladPostedQuantity } from '@/domain/moySkladPosting'
import type { AssemblyReport, ProductionEntry } from '@/domain/types'
import type { AppData } from '@/hooks/useAppData'
import type { MoySkladSkuReport } from '@/persistence/moySkladSku'
import { serverCommand } from '@/persistence/remote'
import { MoySkladEntry } from './MoySkladEntry'
import { Card, Input, Tabs } from './components'
import { PostingCheckbox, PostingEditor, PostingLink, PostingQuantityButton } from './MoySkladPostingControls'

const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow' })

function AssemblyPosting({ report, linked }: { report: AssemblyReport; linked: boolean }) {
  const marked = report.moySkladPostedQuantity ?? 0
  const [edit, setEdit] = useState<'quantity' | 'link'>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(quantity: number, link: string) {
    setBusy(true)
    setError('')
    try {
      await serverCommand('markMoySkladAssembly', [report.id, quantity, link])
      setEdit(undefined)
      if (quantity !== marked) {
        try {
          const refresh = () => serverCommand<MoySkladSkuReport & { refreshError?: string }>('refreshMoySkladSkuStock', [])
          let stock = await refresh()
          const applied = stock.assemblies.find(item => item.report.id === report.id)?.report.moySkladAppliedQuantity ?? 0
          if (!stock.refreshError && applied !== quantity) stock = await refresh()
          if (stock.refreshError) throw new Error(stock.refreshError)
        } catch (reason) {
          toast.error('Отметка сохранена. Остатки ещё не сверены.', { description: reason instanceof Error ? reason.message : undefined })
        }
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось завершить операцию') }
    finally { setBusy(false) }
  }

  const href = report.moySkladLink ?? ''
  return <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
    <PostingCheckbox disabled={busy || !linked} checked={marked === report.quantity}
      onChange={checked => void save(checked ? report.quantity : 0, href)} />
    {linked && <PostingQuantityButton onClick={() => { setEdit('quantity'); setDraft(String(marked)) }} />}
    <PostingLink href={href} onEdit={() => { setEdit('link'); setDraft(href) }} />
    {edit && <PostingEditor draft={draft} quantity={edit === 'quantity' ? { max: report.quantity, unit: 'наб.' } : undefined}
      busy={busy} fullWidth cancelDisabled={busy} onChange={setDraft} onCancel={() => setEdit(undefined)}
      onSave={() => void (edit === 'link' ? save(marked, draft) : save(Number(draft), href))} />}
    {error && <p className="basis-full text-danger" role="alert">{error}</p>}
  </div>
}

type PostingRow = {
  title: string; posted: number; applied: number; people: string; linked: boolean;
  group: 'drip' | 'smol' | 'assembly';
} & ({ kind: 'release'; record: ProductionEntry } | { kind: 'assembly'; record: AssemblyReport })

export function MoySkladPostingTasks({ data, history, onHistory }: { data: AppData; history: boolean; onHistory: (value: boolean) => void }) {
  const [search, setSearch] = useState('')
  const lots = new Map(data.lots.map(lot => [lot.id, lot]))
  const tasks = new Map(data.assemblyTasks.map(task => [task.id, task]))
  const productionTasks = new Map(data.productionTasks.map(task => [task.id, task]))
  const catalogProducts = new Map((data.settings.moySkladCatalog?.products ?? []).map(product => [product.id, product]))
  const employees = new Map(data.employees.map(employee => [employee.id, `${employee.lastName} ${employee.firstName}`]))
  const releases: PostingRow[] = data.productionEntries.flatMap(entry => {
    const lot = lots.get(entry.lotId)
    const productionTask = productionTasks.get(entry.taskId)
    const product = lot?.moySkladProductId ? catalogProducts.get(lot.moySkladProductId) : undefined
    const isSmol = productionTask?.formatId === 'smol30' || productionTask?.formatId === 'smol60'
      || Boolean(product?.categories.some(category => category === 'smols' || category === 'smolProducts'))
    return entry.isDemo || lot?.isDemo || entry.quantity <= 0 ? [] : [{
      record: entry, kind: 'release', title: lot?.name ?? 'Выпуск дрипов', people: employees.get(entry.responsibleId) ?? '',
      linked: Boolean(lot?.moySkladProductId), posted: moySkladPostedQuantity(entry), applied: moySkladAppliedQuantity(entry),
      group: isSmol ? 'smol' : 'drip',
    }]
  })
  const assemblies: PostingRow[] = data.assemblyReports.flatMap(report => {
    const task = tasks.get(report.taskId)
    return report.isDemo || task?.isDemo || report.quantity <= 0 ? [] : [{
      record: report, kind: 'assembly', title: task?.name ?? 'Сборка набора',
      people: assemblyParticipantIds(report).flatMap(id => employees.get(id) ?? []).join(', '),
      linked: Boolean(task?.moySkladProductId && task.compositionSnapshot.every(item => item.moySkladProductId)),
      posted: report.moySkladPostedQuantity ?? 0, applied: report.moySkladAppliedQuantity ?? 0,
      group: 'assembly',
    }]
  })
  const operations = [...releases, ...assemblies]
  const pending = operations.filter(row => row.posted < row.record.quantity)
  const completed = operations.filter(row => row.posted >= row.record.quantity)
  const query = search.trim().toLocaleLowerCase('ru')
  const visible = (history ? completed : pending)
    .filter(row => `${row.title} ${row.people}`.toLocaleLowerCase('ru').includes(query))
    .sort((left, right) => (history ? right.record.moySkladPostedAt ?? right.record.createdAt : right.record.createdAt)
      .localeCompare(history ? left.record.moySkladPostedAt ?? left.record.createdAt : left.record.createdAt))
  const groupSpecs = [
    { group: 'drip', label: 'Выпуск дрипов' },
    { group: 'smol', label: 'Выпуск СМОЛ' },
    { group: 'assembly', label: 'Сборка готовых наборов' },
  ] as const

  return <Card className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Tabs label="Состояние задач">
        <button type="button" className={!history ? 'active' : ''} aria-pressed={!history} onClick={() => onHistory(false)}>К проведению <span>{pending.length}</span></button>
        <button type="button" className={history ? 'active' : ''} aria-pressed={history} onClick={() => onHistory(true)}>История <span>{completed.length}</span></button>
      </Tabs>
      <div className="w-full sm:w-64"><Input className="field-control compact" aria-label="Поиск по задачам" placeholder="Товар или сотрудник" value={search} onChange={event => setSearch(event.target.value)} /></div>
    </div>
    {visible.length ? <div className="grid gap-4">
      {groupSpecs.map(spec => {
        const groupRows = visible.filter(row => row.group === spec.group)
        return <section key={spec.group} aria-label={spec.label} className="grid gap-1">
          <h3 className="font-semibold">{spec.label} · <span className="tabular-nums text-muted">{formatNumber(groupRows.length)}</span></h3>
          {groupRows.length ? <ul className="divide-y divide-border">{groupRows.map(row => {
            const { record } = row
            const unit = row.kind === 'release' ? 'шт.' : 'наб.'
            const timestamp = history ? record.moySkladPostedAt ?? record.createdAt : record.createdAt
            return <li key={row.kind + record.id} className="grid min-w-0 gap-1 py-2 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <strong>{row.title}</strong>
                <span className="text-sm tabular-nums">{formatNumber(row.posted)} из {formatNumber(record.quantity)} {unit}</span>
              </div>
              <p className="text-sm text-muted">{row.kind === 'release' ? 'Выпуск' : 'Сборка'} · <time dateTime={timestamp}>{date.format(new Date(timestamp))}</time>
                {' · '}{row.people ? `Автор: ${row.people}` : 'Автор не указан'}
                {row.posted > 0 && row.posted < record.quantity && ' · отмечено частично'}
                {row.linked && row.posted !== row.applied && ' · Ожидает обновления остатков'}</p>
              {row.kind === 'release' ? <>
                {!row.linked && <Link className="inline-flex min-h-11 items-center text-sm underline" to={`/today?production=1&lot=${encodeURIComponent(row.record.lotId)}`}>Привязать товар к лоту</Link>}
                <MoySkladEntry entry={row.record} compact />
              </> : <>
                {!row.linked && <p className="text-sm text-muted">Для проведения нужны привязки набора и его дрипов в задании.</p>}
                <AssemblyPosting report={row.record} linked={row.linked} />
              </>}
            </li>
          })}</ul> : <p className="text-sm text-muted">{history ? 'В этом разделе проведённых операций пока нет.' : 'В этом разделе все операции проведены.'}</p>}
        </section>
      })}
    </div> : <p className="py-2 text-sm text-muted">{query ? 'По запросу ничего не найдено.' : history ? 'Проведённых операций пока нет.' : 'Все операции проведены.'}</p>}
  </Card>
}
