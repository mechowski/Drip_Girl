import { MoySkladHistory } from '@/ui/MoySkladHistory'
import { readServerSnapshot, serverCommand, serverMode } from '@/persistence/remote'
import { useRef, useState, type FormEvent } from 'react'
import { Download, Upload } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useAppData } from '@/hooks/useAppData'
import { db, exportBackup, importBackup, tableNames, validateBackup } from '@/persistence/db'
import { addPurpose, renamePurpose, setMoySkladDripExcluded, updateSettings } from '@/persistence/actions'
import type { AppSettings, BackupData, MoySkladCatalog, MoySkladSources, Warning } from '@/domain/types'
import { formatNumber } from '@/domain/calculations'
import { purposeUsage, validatePurposeName } from '@/domain/purposes'
import { MOYSKLAD_SOURCE_KINDS, MOYSKLAD_SOURCE_LABELS, MOYSKLAD_SOURCE_SHORT_LABELS, completeMoySkladSources, moySkladSourceGroupConflicts, type MoySkladDirectoryEntry } from '@/domain/moySkladSources'
import { Badge, Button, Card, Field, Input, Modal, PageHeader, Tabs } from '@/ui/components'
import { QuickViewLink } from '@/ui/QuickViewLink'
import { ProductSelector } from '@/ui/ProductSelector'
import { MoySkladSourceTree } from '@/ui/MoySkladSourceTree'
import { MoySkladPostingTasks } from '@/ui/MoySkladPostingTasks'

const tableLabels: Partial<Record<(typeof tableNames)[number], string>> = {
  lots: 'Лоты', allocations: 'Распределение лотов', productionTasks: 'Задачи производства',
  productionEntries: 'Выпуск', inventory: 'Партии на стоке', inventoryTransactions: 'Операции стока',
  reservations: 'Резервы', expectedReservations: 'Резервы под ожидаемый выпуск', sheetConnections: 'Подключения таблиц',
  importedCompositions: 'Импортированные составы', manualCompositions: 'Ручные составы',
  assemblyPlans: 'Планы сборки', assemblyTasks: 'Задания сборки', assemblyReports: 'Отчёты сборщиков',
  employees: 'Сотрудники', productionDays: 'Смены', dailyReports: 'Архив смен',
  warnings: 'Предупреждения', adjustments: 'Корректировки', auditEvents: 'Журнал', settings: 'Настройки',
}

const sections = [
  { id: 'settings', label: 'Настройки производства' },
  { id: 'warnings', label: 'Предупреждения' },
  { id: 'backup', label: 'Резервные копии' },
  { id: 'journal', label: 'Журнал' },
] as const

interface MoySkladPreviewRow {
  id: string
  name: string
  article: string
  unit: string
  quantity: number | null
  complete: boolean
}

function MoySkladPanel({ saved, catalog, units, excludedDrips, snapshot }: {
  saved?: MoySkladSources; catalog?: MoySkladCatalog; units?: Record<string, number>; excludedDrips: readonly string[]; snapshot?: AppSettings['moySkladSkuSnapshot']
}) {
  const [draft, setDraft] = useState<MoySkladSources>()
  const savedSources = completeMoySkladSources(saved)
  const snapshotAt = snapshot?.fetchedAt
  const warehouseNames = new Map<string, string>()
  for (const row of snapshot?.rows ?? []) {
    for (const store of row.stores ?? []) if (store.name) warehouseNames.set(store.storeId, store.name)
  }
  const sources = draft ?? savedSources
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState<{ title: string; rows: MoySkladPreviewRow[] }>()
  const [previewing, setPreviewing] = useState(false)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [unitProduct, setUnitProduct] = useState('')
  const [unitCount, setUnitCount] = useState('')
  const [savingUnit, setSavingUnit] = useState(false)
  const [selectedDripId, setSelectedDripId] = useState<string>()
  const [savingDrip, setSavingDrip] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [result, setResult] = useState<{ groups: MoySkladDirectoryEntry[]; stores: MoySkladDirectoryEntry[] }>()
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [openStore, setOpenStore] = useState<string>()

  function editSource(kind: keyof MoySkladSources, change: (source: MoySkladSources[typeof kind]) => MoySkladSources[typeof kind]) {
    setDraft(current => {
      const base = current ?? completeMoySkladSources(saved)
      return { ...base, [kind]: change(base[kind]) }
    })
  }

  async function changeDripVisibility(productId: string, excluded: boolean) {
    setSavingDrip(true)
    setError('')
    try {
      await setMoySkladDripExcluded(productId, excluded)
      toast.success(excluded ? 'Дрип скрыт при создании лотов' : 'Дрип возвращён в поиск лотов')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сохранить видимость дрипа')
    } finally { setSavingDrip(false) }
  }

  async function check() {
    setChecking(true)
    setError('')
    try {
      setResult(await serverCommand<NonNullable<typeof result>>('checkMoySklad', []))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось проверить подключение')
    } finally {
      setChecking(false)
    }
  }

  async function previewSource(kind: keyof MoySkladSources, title: string) {
    setPreview(undefined)
    setPreviewing(true)
    setError('')
    try {
      const rows = await serverCommand<MoySkladPreviewRow[]>('previewMoySklad', [sources[kind]])
      setPreview({ title, rows })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось загрузить предпросмотр')
    } finally {
      setPreviewing(false)
    }
  }

  function openSourceConfirm() {
    const [conflict] = moySkladSourceGroupConflicts(sources)
    if (conflict) {
      const groupName = result?.groups.find(row => row.id === conflict.groupId)?.name ?? conflict.groupId
      setError(`Группа «${groupName}» выбрана в нескольких категориях: ${conflict.kinds.map(kind => MOYSKLAD_SOURCE_LABELS[kind]).join(', ')}. Оставьте её только в одной категории.`)
      return
    }
    setError('')
    setConfirm(true)
  }

  return <Card className="grid gap-4">
    <h2>МойСклад</h2>
    <section className="grid gap-3" aria-labelledby="moysklad-sources-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="moysklad-sources-title" className="font-semibold">Группы и склады для остатков</h3>
        <Button size="sm" variant="secondary" disabled={checking} onClick={() => void check()}>{checking ? 'Загружаем…' : 'Загрузить группы и склады'}</Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="grid gap-2 text-sm sm:grid-cols-2 xl:grid-cols-4" role="group" aria-label="Сохранённые склады">
        {MOYSKLAD_SOURCE_KINDS.map(kind => <div key={kind} className="moysklad-summary-card rounded-md border p-3">
          <strong>{MOYSKLAD_SOURCE_LABELS[kind]}</strong>
          <p>Группы · {savedSources[kind].groups.length || 'не выбраны'}</p>
          <p>Склады · {savedSources[kind].storeIds.length || 'не выбраны'}</p>
        </div>)}
      </div>
      <div className="grid gap-4 md:grid-cols-2" aria-label="Назначения складов Моего склада">
        {([['parts', 'Полуфабрикаты для сборки', ['drips', 'smols']], ['ready', 'Готовая продукция', ['sets', 'smolProducts']]] as const).map(([groupId, heading, kinds]) => <section key={groupId} className="grid min-w-0 content-start gap-2 rounded-md border p-3 [overflow-wrap:anywhere]" aria-labelledby={`store-group-${groupId}`}>
          <div>
            <h3 id={`store-group-${groupId}`} className="font-semibold">{heading}</h3>
          </div>
          {kinds.map(kind => <div key={kind} className="grid gap-2 min-w-0">
            <h4 className="text-sm font-semibold">{MOYSKLAD_SOURCE_LABELS[kind]} · складов: {savedSources[kind].storeIds.length}</h4>
            {!savedSources[kind].storeIds.length && <p className="text-sm text-muted">Склады для этого назначения пока не выбраны.</p>}
            <ul className="grid gap-2">
              {savedSources[kind].storeIds.map(id => {
                const name = result?.stores.find(store => store.id === id)?.name ?? warehouseNames.get(id) ?? id
                const key = `${kind}:${id}`
                const open = openStore === key
                return <li key={key} className="rounded-md border p-2 text-sm">
                  <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" aria-expanded={open}
                    onClick={() => setOpenStore(open ? undefined : key)}>
                    <strong className="break-words">{name}</strong>
                    <span className="text-muted">{open ? 'Свернуть' : 'Подробнее'}</span>
                  </button>
                  {open && <dl className="mt-2 grid gap-1 border-t border-border pt-2">
                    <div><dt className="inline text-muted">Группы товаров: </dt><dd className="inline">{savedSources[kind].groups.length ? savedSources[kind].groups.map(group => group.id).join(', ') : 'не выбраны'}</dd></div>
                    <div><dt className="inline text-muted">Обновление словаря: </dt><dd className="inline">{catalog ? new Date(catalog.updatedAt).toLocaleString('ru-RU') : 'словарь ещё не загружен'}</dd></div>
                    <div><dt className="inline text-muted">Обновление остатков: </dt><dd className="inline">{snapshotAt ? new Date(snapshotAt).toLocaleString('ru-RU') : 'снимок ещё не загружен'}</dd></div>
                  </dl>}
                </li>
              })}
            </ul>
          </div>)}
        </section>)}
      </div>
      {!result && <p className="text-sm text-muted">Нажмите «Загрузить группы и склады», чтобы выбрать склады и группы.</p>}
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        {MOYSKLAD_SOURCE_KINDS.map(kind => {
          const source = sources[kind]
          const title = MOYSKLAD_SOURCE_LABELS[kind]
          const groups = result ? [...result.groups, ...source.groups.filter(group => !result.groups.some(row => row.id === group.id))
            .map(group => ({ id: group.id, name: `Недоступная группа · ${group.id}`, path: `Недоступная группа · ${group.id}` }))] : []
          const stores = result ? [...result.stores, ...source.storeIds.filter(id => !result.stores.some(row => row.id === id))
            .map(id => ({ id, name: `Недоступный склад · ${id}`, path: `Недоступный склад · ${id}` }))] : []
          return <fieldset key={kind} className="grid min-w-0 content-start gap-3 rounded-md border p-3">
            <legend className="px-1 font-semibold" title={title}>{MOYSKLAD_SOURCE_SHORT_LABELS[kind]}</legend>
            <MoySkladSourceTree key={checking ? 'checking' : 'ready'} title={title} source={source} groups={groups} stores={stores}
              disabled={!result || checking} onChange={next => editSource(kind, () => next)} />
            <div><Button className="moysklad-preview-button" variant="secondary" title={title}
              aria-label={`Предпросмотр: ${title.toLowerCase()}`}
              disabled={!result || previewing || checking || !source.groups.length || !source.storeIds.length}
              onClick={() => void previewSource(kind, title)}>{previewing ? 'Загружаем…' : `Предпросмотр: ${MOYSKLAD_SOURCE_SHORT_LABELS[kind].toLowerCase()}`}</Button></div>
          </fieldset>
        })}
      </div>
      {result && <div><Button onClick={openSourceConfirm} disabled={checking || saving}>Сохранить выбор</Button></div>}
    </section>
    {saved && <div className="grid gap-2">
      <div><Button variant="secondary" disabled={refreshingCatalog || !Object.values(saved).some(source => source.groups.length)} onClick={() => {
        setRefreshingCatalog(true)
        setError('')
        void serverCommand<number>('refreshMoySkladCatalog', []).then(count => toast.success(`Товаров в словаре: ${count}`))
          .catch(reason => setError(reason instanceof Error ? reason.message : 'Не удалось обновить словарь'))
          .finally(() => setRefreshingCatalog(false))
      }}>{refreshingCatalog ? 'Обновляем…' : 'Обновить словарь'}</Button></div>
      {catalog && <div><Button variant="secondary" onClick={() => setHistoryOpen(true)}>Остатки на дату и обороты</Button></div>}
      {catalog && <form className="grid gap-3 md:grid-cols-2" onSubmit={event => {
        event.preventDefault()
        if (!unitProduct || savingUnit) return
        setSavingUnit(true)
        void updateSettings({ moySkladUnitsPerItem: { [unitProduct]: Number(unitCount) } })
          .then(() => toast.success('Коэффициент товара сохранён'))
          .catch(reason => setError(reason instanceof Error ? reason.message : 'Не удалось сохранить коэффициент'))
          .finally(() => setSavingUnit(false))
      }}>
        <Field label="Товар для перевода в штуки"><select className="field-control" value={unitProduct} onChange={event => {
          setUnitProduct(event.target.value)
          setUnitCount(String(units?.[event.target.value] ?? ''))
        }}><option value="">Выберите товар</option>{catalog.products.filter(row => row.active)
          .map(row => <option key={row.id} value={row.id}>{row.name}{row.article ? ` · ${row.article}` : ''}</option>)}</select></Field>
        <Field label="Штук в единице МоегоСклада"><Input type="number" required min={1} step={1} value={unitCount} onChange={event => setUnitCount(event.target.value)} /></Field>
        <div><Button variant="secondary" disabled={!unitProduct || savingUnit}>Сохранить коэффициент</Button></div>
      </form>}
      {catalog && <p className="text-sm text-muted">Последнее обновление: {new Date(catalog.updatedAt).toLocaleString('ru-RU')}</p>}
      {catalog && <section className="grid gap-3 border-t border-border pt-4" aria-labelledby="catalog-drips-title">
        <h3 id="catalog-drips-title" className="font-semibold">Дрипы в новых лотах</h3>
        <ProductSelector label="Дрип для настройки поиска" products={catalog.products} category="drips" value={selectedDripId}
          excluded={excludedDrips} allowClear disabled={savingDrip} onChange={(product) => setSelectedDripId(product?.id)} />
        {selectedDripId && !excludedDrips.includes(selectedDripId) && <div><Button variant="secondary" disabled={savingDrip}
          onClick={() => void changeDripVisibility(selectedDripId, true)}>Скрыть дрип в новых лотах</Button></div>}
        {excludedDrips.length > 0 && <ul className="grid gap-2">{excludedDrips.map(productId => {
          const product = catalog.products.find(row => row.id === productId)
          return <li key={productId} className="flex flex-wrap items-center gap-2"><span>{product?.name ?? productId}</span>
            <Button variant="secondary" size="sm" disabled={savingDrip} aria-label={`Вернуть в поиск ${product?.name ?? productId}`}
              onClick={() => void changeDripVisibility(productId, false)}>Вернуть в поиск</Button></li>
        })}</ul>}
      </section>}
    </div>}
    {historyOpen && <Modal title="Остатки на дату и обороты" wide onClose={() => setHistoryOpen(false)}>
      <MoySkladHistory sources={saved} onConfigure={() => {
        setHistoryOpen(false)
        document.getElementById('moysklad-sources-title')?.scrollIntoView({ block: 'center' })
        if (!result && !checking) void check()
      }} />
    </Modal>}
    {preview && <Modal title={`Предпросмотр · ${preview.title}`} wide onClose={() => setPreview(undefined)}>
      {preview.rows.length ? <ul className="grid gap-3">{preview.rows.map(row => <li key={row.id} className="grid gap-1 break-words rounded-md border p-3">
        <strong>{row.name}</strong>
        <span className="text-sm text-muted">{[row.article, row.unit, row.id].filter(Boolean).join(' · ')}</span>
        {row.quantity !== null && row.complete && units?.[row.id] && <span className="text-sm text-muted">В штуках: {formatNumber(row.quantity * units[row.id])}</span>}
        <span>{row.quantity === null ? 'Нет строки остатка' : row.complete ? formatNumber(row.quantity)
          : `${formatNumber(row.quantity)} · данные есть не по всем складам`}</span>
      </li>)}</ul> : <p>В выбранных группах нет активных товаров.</p>}
    </Modal>}
    {confirm && <Modal title="Сохранить источники МоегоСклада?" onClose={() => { if (!saving) setConfirm(false) }}>
      <ul className="grid gap-2">
        {MOYSKLAD_SOURCE_KINDS.map(kind => <li key={kind} className="break-words">
          <strong>{MOYSKLAD_SOURCE_LABELS[kind]}</strong>{' · '}
          {sources[kind].storeIds.map(id => result?.stores.find(store => store.id === id)?.name ?? warehouseNames.get(id) ?? id).join(', ') || 'склады не выбраны'}
        </li>)}
      </ul>
      {!MOYSKLAD_SOURCE_KINDS.some(kind => sources[kind].storeIds.length) && <p className="mt-2 text-sm text-muted">Отчёт об остатках станет доступен после сохранения склада.</p>}
      <div className="modal-actions">
        <Button variant="secondary" disabled={saving} onClick={() => setConfirm(false)}>Отмена</Button>
        <Button disabled={saving} onClick={() => {
          setSaving(true)
          void updateSettings({ moySkladSources: sources }).then(() => {
            setConfirm(false)
            setDraft(undefined)
            const storeTotal = MOYSKLAD_SOURCE_KINDS.reduce((sum, kind) => sum + sources[kind].storeIds.length, 0)
            const storeSummary = MOYSKLAD_SOURCE_KINDS.map(kind => `${MOYSKLAD_SOURCE_LABELS[kind]}: ${sources[kind].storeIds.length}`).join(' · ')
            toast.success(storeTotal ? `Склады сохранены · ${storeSummary}`
              : 'Настройки сохранены. Склады не выбраны.')
            if (Object.values(sources).some(source => source.groups.length && source.storeIds.length)) {
              const groupsChanged = MOYSKLAD_SOURCE_KINDS.some(kind =>
                JSON.stringify(saved?.[kind]?.groups ?? []) !== JSON.stringify(sources[kind].groups))
              void (async () => {
                if (!catalog || groupsChanged) await serverCommand('refreshMoySkladCatalog', [])
                const { refreshError } = await serverCommand<{ refreshError?: string }>('refreshMoySkladSkuStock', [])
                if (refreshError) setError(refreshError)
                else toast.success('Остатки МоегоСклада загружены')
              })().catch(reason => setError(reason instanceof Error ? reason.message : 'Не удалось загрузить остатки'))
            }
          }).catch(reason => toast.error(reason instanceof Error ? reason.message : 'Не удалось сохранить выбор'))
            .finally(() => setSaving(false))
        }}>Подтвердить</Button>
      </div>
    </Modal>}
  </Card>
}

const newest = <T extends { createdAt: string }>(rows: T[]) =>
  [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

function warningLink(warning: Warning, data: ReturnType<typeof useAppData>) {
  if (warning.compositionId) return { to: `/compositions?composition=${encodeURIComponent(warning.compositionId)}`, label: 'Состав' }
  if (warning.type === 'import') return { to: '/compositions?tab=google', label: 'Составы' }
  const taskId = warning.taskId ?? data.assemblyReports.find((report) => report.id === warning.reportId)?.taskId
  if (taskId && data.productionTasks.some((task) => task.id === taskId)) {
    return { to: `/today?production=1&task=${encodeURIComponent(taskId)}`, label: 'Задача изготовления' }
  }
  if (taskId && data.assemblyTasks.some((task) => task.id === taskId)) {
    return { to: `/assembly#task-${encodeURIComponent(taskId)}`, label: 'Задание сборки' }
  }
  if (warning.lotId && data.lots.some((lot) => lot.id === warning.lotId)) {
    return { to: `/today?production=1&lot=${encodeURIComponent(warning.lotId)}`, label: 'Лот' }
  }
  return null
}

export default function AdminPage() {
  const data = useAppData()
  const [params, setParams] = useSearchParams()
  const section = params.get('section') ?? 'settings'
  const [formats, setFormats] = useState(() => data.settings.formats.map((format) => ({ ...format, coefficient: String(format.coefficient) })))
  const [journalQuery, setJournalQuery] = useState('')
  const journalFilter = journalQuery.trim().toLowerCase()
  const events = data.auditEvents.filter(event => event.description.toLowerCase().includes(journalFilter))
  const warnings = data.warnings.filter(item => item.message.toLowerCase().includes(journalFilter))
  const [newPurpose, setNewPurpose] = useState('')
  const [purposeEdit, setPurposeEdit] = useState<{ key: string; name: string } | null>(null)
  const [purposeError, setPurposeError] = useState('')
  const [purposeBusy, setPurposeBusy] = useState(false)
  const [backupError, setBackupError] = useState('')
  const backupSelection = useRef(0)
  const [importing, setImporting] = useState(false)
  const [backup, setBackup] = useState<BackupData | null>(null)

  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    try {
      await updateSettings({
        formats: formats.map((item) => ({ ...item, name: item.name.trim(), coefficient: Number(item.coefficient.replace(',', '.')) })),
      })
      toast.success('Настройки сохранены')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка сохранения') }
  }
  const submitPurpose = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = newPurpose.trim()
    const error = validatePurposeName(data.settings.purposes, undefined, name)
    if (error) { toast.error(error); return }
    try {
      await addPurpose(name)
      setNewPurpose('')
      toast.success('Назначение добавлено')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка сохранения') }
  }
  const openPurpose = (key: string) => {
    const current = data.settings.purposes.find((item) => item.key === key)
    if (!current) return
    setPurposeError('')
    setPurposeEdit({ key, name: current.name })
  }
  const savePurpose = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!purposeEdit || purposeBusy) return
    const error = validatePurposeName(data.settings.purposes, purposeEdit.key, purposeEdit.name)
    if (error) { setPurposeError(error); return }
    setPurposeBusy(true)
    setPurposeError('')
    try {
      await renamePurpose(purposeEdit.key, purposeEdit.name)
      toast.success('Назначение переименовано')
      setPurposeEdit(null)
    } catch (cause) {
      setPurposeError(cause instanceof Error ? cause.message : 'Не удалось переименовать назначение')
    } finally { setPurposeBusy(false) }
  }
  const download = async () => {
    try {
      const value = await (serverMode() ? serverCommand<BackupData>('exportServerBackup', []) : exportBackup())
      const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `drip-girl-backup-${value.exportedAt.slice(0, 10)}.json`
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      toast.success('Резервная копия экспортирована')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка экспорта') }
  }
  const readBackup = async (file: File) => {
    const selection = ++backupSelection.current
    setBackup(null)
    setBackupError('')
    try {
      const parsed = validateBackup(JSON.parse(await file.text()))
      if (serverMode()) await serverCommand('previewBackup', [parsed])
      if (selection === backupSelection.current) setBackup(parsed)
    } catch (error) {
      if (selection === backupSelection.current) {
        setBackupError(error instanceof SyntaxError ? 'Некорректная копия: повреждённый JSON' : `Некорректная копия: ${error instanceof Error ? error.message : 'ошибка чтения'}`)
      }
    }
  }
  const restore = async () => {
    setImporting(true)
    try {
      if (serverMode()) await serverCommand('importServerBackup', [backup])
      else await importBackup(backup)
      const restored = serverMode() ? (await readServerSnapshot()).settings : await db.settings.get('settings')
      if (restored) {
        setFormats(restored.formats.map((format) => ({ ...format, coefficient: String(format.coefficient) })))
      }
      toast.success('Резервная копия восстановлена')
      setBackup(null)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка импорта') }
    finally { setImporting(false) }
  }
  const editedUsage = purposeEdit ? purposeUsage(data, purposeEdit.key) : undefined
  const changeWarning = async (warning: Warning) => {
    try { if (serverMode()) await serverCommand('markWarning', [warning.id, !warning.read]); else await db.warnings.update(warning.id, { read: !warning.read }) }
    catch { toast.error('Не удалось сохранить статус предупреждения') }
  }
  const warningCards = (title = 'Предупреждения') => <Card>
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="card-title">{title}</h2>
      <Badge tone="warning">{data.warnings.filter((item) => !item.read).length} новых</Badge>
    </div>
    <div className="warning-list">
      {!warnings.length && <p className="text-muted">{journalFilter ? 'Нет совпадений' : 'Предупреждений нет'}</p>}
      {newest(warnings).map((warning) => {
        const link = warningLink(warning, data)
        return <div key={warning.id} className={`warning-item ${warning.read ? 'read' : ''}`}>
          <span>
            <strong>{warning.message}</strong>
            <small><time dateTime={warning.createdAt}>{new Date(warning.createdAt).toLocaleString('ru-RU')}</time></small>
            {link && <QuickViewLink className="warning-action-link text-xs underline" to={link.to}>{link.label}</QuickViewLink>}
          </span>
          <Button variant="ghost" aria-label={warning.read ? 'Отметить как непрочитанное' : 'Отметить как прочитанное'} onClick={() => changeWarning(warning)}>
            <Badge>{warning.read ? 'Прочитано' : 'Новое'}</Badge>
          </Button>
        </div>
      })}
    </div>
  </Card>
  const visibleSections = [...sections, ...(serverMode() ? [{ id: 'posting', label: 'Отметки МС' }, { id: 'moysklad', label: 'МойСклад' }] : [])]
  return <>
    <PageHeader title="Админка" description="Настройки производства, резервные копии и журнал событий" />
    <Tabs className="admin-tabs mb-5" label="Раздел админки">
      {visibleSections.map(({ id, label }) => <button type="button" key={id} aria-pressed={section === id} onClick={() => setParams(id === 'settings' ? {} : { section: id })}>{label}</button>)}
    </Tabs>
    {section === 'warnings' && <div className="grid gap-5">{warningCards()}</div>}
    {section === 'posting' && serverMode() && <MoySkladPostingTasks data={data} history={params.get('status') === 'history'}
      onHistory={history => setParams(history ? { section: 'posting', status: 'history' } : { section: 'posting' })} />}
    {section === 'settings' && <div className="grid gap-5">
      <Card>
        <h2 className="card-title mb-4">Форматы и коэффициенты</h2>
        <form className="grid gap-4" onSubmit={saveSettings}>
          {formats.map((format) => <div className="setting-row" key={format.id}>
            <Field label="Название формата"><Input required value={format.name} onChange={(event) => {
              const name = event.target.value
              setFormats((rows) => rows.map((item) => item.id === format.id ? { ...item, name } : item))
            }} /></Field>
            <Field label="Коэффициент, кг/шт."><Input required inputMode="decimal" value={format.coefficient} onChange={(event) => {
              const coefficient = event.target.value
              setFormats((rows) => rows.map((item) => item.id === format.id ? { ...item, coefficient } : item))
            }} /></Field>
          </div>)}
          <div><Button>Сохранить настройки</Button></div>
        </form>
      </Card>
      <Card>
        <h2 className="card-title">Назначения</h2>
        <p className="mt-1 text-sm text-muted">Нажмите на назначение, чтобы исправить название. Внутренний ключ при этом не меняется, поэтому связанные лоты, задачи, сток, резервы и наборы остаются согласованными.</p>
        <div className="my-3 flex flex-wrap gap-2">{data.settings.purposes.map((item) => <button type="button" key={item.key} className="badge purpose-edit-button" aria-label={`Переименовать назначение ${item.name}`} onClick={() => openPurpose(item.key)}>{item.name}</button>)}</div>
        <form className="flex gap-2" onSubmit={submitPurpose}>
          <Input required aria-label="Новое назначение" value={newPurpose} onChange={(event) => setNewPurpose(event.target.value)} placeholder="Новое назначение" />
          <Button variant="secondary">Добавить</Button>
        </form>
      </Card>
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="card-title">Google Sheets</h2><p className="mt-1 text-sm text-muted">Подключение таблицы и выбор листов для импорта.</p></div>
        <Link className="button button-secondary button-md" to="/compositions?tab=google">Настроить импорт</Link>
      </Card>
    </div>}
    {section === 'backup' && <Card>
      <h2 className="card-title">Резервная копия</h2>
      <p className="my-2 text-sm text-muted">Формат JSON. Версия схемы {data.settings.schemaVersion}.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={download}><Download size={17} />Экспорт JSON</Button>
        <label className="button button-secondary button-md cursor-pointer focus-within:outline focus-within:outline-2">
          <Upload size={17} />Выбрать файл
          <input type="file" accept="application/json,.json" className="sr-only" onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void readBackup(file)
          }} />
        </label>
      </div>
      {backupError && <p className="mt-3 text-danger" role="alert">{backupError}</p>}
    </Card>}
    {section === 'moysklad' && serverMode() && <MoySkladPanel saved={data.settings.moySkladSources} catalog={data.settings.moySkladCatalog} units={data.settings.moySkladUnitsPerItem}
      excludedDrips={data.settings.moySkladExcludedProducts ?? []} snapshot={data.settings.moySkladSkuSnapshot} />}
    {section === 'journal' && <div className="grid gap-5">
      <Field label="Поиск по журналу"><Input id="journal-filter" type="search" value={journalQuery} onChange={event => setJournalQuery(event.target.value)} /></Field>
      {warningCards()}
      <Card>
        <h2 className="card-title">История действий</h2>
        <div className="warning-list mt-3 gap-3">
          {!events.length && <p className="text-muted">{journalFilter ? 'Нет совпадений' : 'Действий пока нет'}</p>}
          {newest(events).map((event) => <div className="text-sm" key={event.id}>
            <p>{event.description}</p><time className="text-xs text-muted" dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString('ru-RU')}</time>
          </div>)}
        </div>
      </Card>
      <Button variant="ghost" onClick={() => document.getElementById('journal-filter')?.focus()}>К поиску по журналу</Button>
    </div>}
    {backup && <Modal title="Предварительный просмотр импорта" onClose={() => { if (!importing) setBackup(null) }} wide>
      <div className="grid gap-4">
        <div className="notice">Импорт полностью заменит текущие локальные данные. Перед заменой можно скачать текущую копию.</div>
        <p>Схема {backup.schemaVersion} · {new Date(backup.exportedAt).toLocaleString('ru-RU')}</p>
        <table className="backup-table" aria-label="Сравнение резервной копии">
          <thead><tr><th scope="col">Таблица</th><th scope="col">Сейчас</th><th scope="col">Из файла</th></tr></thead>
          <tbody>{tableNames.filter((name) => name !== 'aliases').map((name) => <tr key={name}>
            <th scope="row">{tableLabels[name] ?? name}</th><td>{formatNumber(name === 'settings' ? 1 : data[name].length)}</td><td>{formatNumber(backup.data[name]?.length ?? 0)}</td>
          </tr>)}</tbody>
        </table>
        <div className="modal-actions">
          <Button variant="secondary" disabled={importing} onClick={download}>Скачать текущую копию</Button>
          <Button variant="ghost" disabled={importing} onClick={() => setBackup(null)}>Отмена</Button>
          <Button variant="danger" disabled={importing} onClick={restore}>Заменить данные</Button>
        </div>
      </div>
    </Modal>}
    {purposeEdit && editedUsage && <Modal title="Переименовать назначение" onClose={() => { if (!purposeBusy) setPurposeEdit(null) }}>
      <form className="grid gap-4" onSubmit={savePurpose}>
        <Field label="Название назначения"><Input autoFocus required maxLength={40} value={purposeEdit.name} onChange={(event) => { setPurposeEdit({ ...purposeEdit, name: event.target.value }); setPurposeError('') }} /></Field>
        <p className="text-sm text-muted">Внутренний ключ назначения не меняется. Новое название сразу появится во всех связанных лотах, задачах, стоке, резервах, наборах и фильтрах.</p>
        <div className="notice">
          <p>Будут затронуты:</p>
          <ul className="mt-1 grid gap-1 text-sm">
            <li>лотов — {formatNumber(editedUsage.lots)}</li>
            <li>задач производства — {formatNumber(editedUsage.tasks)}</li>
            <li>строк стока — {formatNumber(editedUsage.inventory)}</li>
            <li>резервов — {formatNumber(editedUsage.reservations)}; ожидаемых резервов — {formatNumber(editedUsage.expectedReservations)}</li>
            <li>выпусков — {formatNumber(editedUsage.entries)}</li>
          </ul>
        </div>
        {purposeError && <p className="text-sm text-danger" role="alert">{purposeError}</p>}
        <div className="modal-actions">
          <Button type="button" variant="ghost" disabled={purposeBusy} onClick={() => setPurposeEdit(null)}>Отмена</Button>
          <Button disabled={purposeBusy || purposeEdit.name.trim() === (data.settings.purposes.find((item) => item.key === purposeEdit.key)?.name ?? '')}>{purposeBusy ? 'Сохраняем…' : 'Сохранить название'}</Button>
        </div>
      </form>
    </Modal>}
  </>
}
