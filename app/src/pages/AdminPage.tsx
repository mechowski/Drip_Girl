import { MoySkladHistory } from '@/ui/MoySkladHistory'
import { readServerSnapshot, serverCommand, serverMode } from '@/persistence/remote'
import { useRef, useState, type FormEvent } from 'react'
import { Download, Upload, Database, Trash2 } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { useAppData } from '@/hooks/useAppData'
import { db, exportBackup, importBackup, resetAppData, tableNames, validateBackup } from '@/persistence/db'
import { clearDemoData, seedDemoData, setMoySkladDripExcluded, updateSettings } from '@/persistence/actions'
import type { BackupData, MoySkladCatalog, MoySkladSources, Warning } from '@/domain/types'
import { formatNumber } from '@/domain/calculations'
import { useAdmin } from '@/ui/AdminContext'
import { Badge, Button, Card, Field, Input, Modal, PageHeader } from '@/ui/components'
import { QuickViewLink } from '@/ui/QuickViewLink'
import { ProductSelector } from '@/ui/ProductSelector'

const tableLabels: Record<(typeof tableNames)[number], string> = {
  lots: 'Лоты', allocations: 'Распределение лотов', productionTasks: 'Задачи производства',
  productionEntries: 'Выпуск', inventory: 'Партии на стоке', inventoryTransactions: 'Операции стока',
  reservations: 'Резервы', expectedReservations: 'Резервы под ожидаемый выпуск', aliases: 'Сопоставления лотов', sheetConnections: 'Подключения таблиц',
  importedCompositions: 'Импортированные составы', manualCompositions: 'Ручные составы',
  assemblyPlans: 'Планы сборки', assemblyTasks: 'Задания сборки', assemblyReports: 'Отчёты сборщиков',
  employees: 'Сотрудники', productionDays: 'Смены', dailyReports: 'Архив смен',
  warnings: 'Предупреждения', adjustments: 'Корректировки', auditEvents: 'Журнал', settings: 'Настройки',
}

const sections = [
  { id: 'settings', label: 'Настройки производства' },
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

type MoySkladDirectory = { id: string; name: string; path: string }

const emptyMoySkladSources: MoySkladSources = { drips: { groups: [], storeIds: [] }, sets: { groups: [], storeIds: [] } }
const moySkladSourceLabels = { drips: 'Дрипы', sets: 'Готовые наборы' } as const
const moySkladSourceKinds = ['drips', 'sets'] as const

function MoySkladPanel({ saved, catalog, units, excludedDrips }: {
  saved?: MoySkladSources; catalog?: MoySkladCatalog; units?: Record<string, number>; excludedDrips: readonly string[]
}) {
  const [draft, setDraft] = useState<MoySkladSources>()
  const sources = draft ?? saved ?? emptyMoySkladSources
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
  const [result, setResult] = useState<{ groups: MoySkladDirectory[]; stores: MoySkladDirectory[] }>()
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)

  function editSource(kind: keyof MoySkladSources, change: (source: MoySkladSources[typeof kind]) => MoySkladSources[typeof kind]) {
    setDraft(current => {
      const base = current ?? saved ?? emptyMoySkladSources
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

  return <Card className="grid gap-4">
    <h2>МойСклад</h2>
    <section className="grid gap-3" aria-labelledby="moysklad-sources-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="moysklad-sources-title" className="font-semibold">Группы и склады для остатков</h3>
        <Button size="sm" variant="secondary" disabled={checking} onClick={() => void check()}>{checking ? 'Загружаем…' : 'Загрузить группы и склады'}</Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="grid gap-2 text-sm sm:grid-cols-2" aria-label="Сохранённые склады">
        {moySkladSourceKinds.map(kind => <div key={kind} className="rounded-md border p-3">
          <strong>{moySkladSourceLabels[kind]}</strong>
          <p>Группы · {saved?.[kind].groups.length || 'не выбраны'}</p>
          <p>Склады · {saved?.[kind].storeIds.length || 'не выбраны'}</p>
        </div>)}
      </div>
      {result ? <>
        <div className="grid gap-6 md:grid-cols-2">
          {moySkladSourceKinds.map(kind => {
            const source = sources[kind]
            const title = moySkladSourceLabels[kind]
            const groups = [...result.groups, ...source.groups.filter(group => !result.groups.some(row => row.id === group.id))
              .map(group => ({ id: group.id, path: `Недоступная группа · ${group.id}` }))]
            const stores = [...result.stores, ...source.storeIds.filter(id => !result.stores.some(row => row.id === id))
              .map(id => ({ id, name: `Недоступный склад · ${id}` }))]
            return <fieldset key={kind} className="grid min-w-0 gap-4">
              <legend className="font-semibold">{title}</legend>
              <div className="grid gap-2"><h3>Склады · выбрано {source.storeIds.length}</h3>{stores.length ? stores.map(store => <label key={store.id} className="break-words">
                <input type="checkbox" checked={source.storeIds.includes(store.id)} onChange={event => {
                  const checked = event.target.checked
                  editSource(kind, current => ({ ...current, storeIds: checked
                    ? [...current.storeIds, store.id] : current.storeIds.filter(id => id !== store.id) }))
                }} /> {store.name}
              </label>) : <p>Складов нет</p>}</div>
              <div className="grid gap-2"><h3>Группы</h3>{groups.length ? groups.map(group => {
                const selected = source.groups.find(row => row.id === group.id)
                return <div key={group.id} className="grid gap-1 break-words">
                  <label><input type="checkbox" checked={Boolean(selected)} onChange={event => {
                    const checked = event.target.checked
                    editSource(kind, current => ({ ...current, groups: checked
                      ? [...current.groups, { id: group.id, includeSubgroups: false }]
                      : current.groups.filter(row => row.id !== group.id) }))
                  }} /> {group.path}</label>
                  {selected && <label className="ml-5"><input type="checkbox" checked={selected.includeSubgroups} onChange={event => {
                    const includeSubgroups = event.target.checked
                    editSource(kind, current => ({ ...current, groups: current.groups.map(row => row.id === group.id
                      ? { ...row, includeSubgroups } : row) }))
                  }} /> Включить подгруппы</label>}
                </div>
              }) : <p>Групп нет</p>}</div>
              <div><Button variant="secondary" disabled={previewing || checking || !source.groups.length || !source.storeIds.length}
                onClick={() => void previewSource(kind, title)}>{previewing ? 'Загружаем…' : `Предпросмотр: ${title.toLowerCase()}`}</Button></div>
            </fieldset>
          })}
        </div>
        <div><Button onClick={() => setConfirm(true)} disabled={checking || saving}>Сохранить выбор</Button></div>
      </> : null}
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
        {moySkladSourceKinds.map(kind => <li key={kind} className="break-words">
          <strong>{moySkladSourceLabels[kind]}</strong>{' · '}
          {sources[kind].storeIds.map(id => result?.stores.find(store => store.id === id)?.name ?? id).join(', ') || 'склады не выбраны'}
        </li>)}
      </ul>
      {!moySkladSourceKinds.some(kind => sources[kind].storeIds.length) && <p className="mt-2 text-sm text-muted">Отчёт об остатках станет доступен после сохранения склада.</p>}
      <div className="modal-actions">
        <Button variant="secondary" disabled={saving} onClick={() => setConfirm(false)}>Отмена</Button>
        <Button disabled={saving} onClick={() => {
          setSaving(true)
          void updateSettings({ moySkladSources: sources }).then(() => {
            setConfirm(false)
            setDraft(undefined)
            const storeTotal = sources.drips.storeIds.length + sources.sets.storeIds.length
            toast.success(storeTotal ? `Склады сохранены · дрипы ${sources.drips.storeIds.length}, наборы ${sources.sets.storeIds.length}`
              : 'Настройки сохранены. Склады не выбраны.')
            if (Object.values(sources).some(source => source.groups.length && source.storeIds.length)) {
              const groupsChanged = moySkladSourceKinds.some(kind =>
                JSON.stringify(saved?.[kind].groups) !== JSON.stringify(sources[kind].groups))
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

const resetConfirmations = [
  { title: 'Точно сбросить приложение?', text: 'Все внесённые записи будут удалены, а настройки вернутся к исходным.', button: 'Да, продолжить' },
  { title: 'Вы уверены?', text: 'Лоты, сток, сотрудники, отчёты и подключения Google Sheets будут удалены из приложения.', button: 'Да, я уверен' },
  { title: 'Всё удалится', text: 'Это последнее подтверждение. Восстановить данные можно будет только из резервной копии.', button: 'Удалить все данные' },
]

const newest = <T extends { createdAt: string }>(rows: T[]) =>
  [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

function warningLink(warning: Warning, data: ReturnType<typeof useAppData>) {
  if (warning.compositionId) return { to: `/compositions?composition=${encodeURIComponent(warning.compositionId)}`, label: 'Состав' }
  if (warning.type === 'import') return { to: '/compositions?tab=google', label: 'Составы' }
  const taskId = warning.taskId ?? data.assemblyReports.find((report) => report.id === warning.reportId)?.taskId
  if (taskId && data.productionTasks.some((task) => task.id === taskId)) {
    return { to: `/production?task=${encodeURIComponent(taskId)}`, label: 'Задача изготовления' }
  }
  if (taskId && data.assemblyTasks.some((task) => task.id === taskId)) {
    return { to: `/assembly#task-${encodeURIComponent(taskId)}`, label: 'Задание сборки' }
  }
  if (warning.lotId && data.lots.some((lot) => lot.id === warning.lotId)) {
    return { to: `/?lot=${encodeURIComponent(warning.lotId)}`, label: 'Лот' }
  }
  return null
}

export default function AdminPage() {
  const data = useAppData()
  const { lock, passwordRequired } = useAdmin()
  const [params, setParams] = useSearchParams()
  const section = params.get('section') ?? 'settings'
  const [formats, setFormats] = useState(() => data.settings.formats.map((format) => ({ ...format, coefficient: String(format.coefficient) })))
  const [password, setPassword] = useState(data.settings.adminPassword)
  const [purpose, setPurpose] = useState('')
  const [backupError, setBackupError] = useState('')
  const backupSelection = useRef(0)
  const [importing, setImporting] = useState(false)
  const [backup, setBackup] = useState<BackupData | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [resetStep, setResetStep] = useState<number | null>(null)
  const resetConfirmation = resetStep === null ? null : resetConfirmations[resetStep]

  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    try {
      await updateSettings({
        formats: formats.map((item) => ({ ...item, name: item.name.trim(), coefficient: Number(item.coefficient.replace(',', '.')) })),
        ...(passwordRequired && { adminPassword: password }),
      })
      toast.success('Настройки сохранены')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка сохранения') }
  }
  const addPurpose = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const label = purpose.trim()
    if (!label) return
    if (data.settings.purposes.some((item) => item.toLocaleLowerCase('ru-RU') === label.toLocaleLowerCase('ru-RU'))) {
      toast.error('Такое назначение уже есть')
      return
    }
    try {
      await updateSettings({ purposes: [...data.settings.purposes, label] })
      setPurpose('')
      toast.success('Назначение добавлено')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка сохранения') }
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
        setPassword(restored.adminPassword)
      }
      toast.success('Резервная копия восстановлена')
      setBackup(null)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка импорта') }
    finally { setImporting(false) }
  }
  const runDemoAction = async (action: 'seed' | 'clear') => {
    setBusy(true)
    try {
      if (action === 'seed') {
        await seedDemoData()
        toast.success('Демонстрационные лоты, сток и состав добавлены')
      } else {
        await clearDemoData()
        setClearOpen(false)
        toast.success('Демонстрационные данные удалены')
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ошибка операции') }
    finally { setBusy(false) }
  }
  const confirmReset = async () => {
    if (busy || resetStep === null) return
    if (resetStep < resetConfirmations.length - 1) {
      setResetStep(resetStep + 1)
      return
    }
    setBusy(true)
    try {
      if (serverMode()) await serverCommand('resetServerData', [])
      else await resetAppData()
      setResetStep(null)
      toast.success('Все данные удалены, исходные настройки восстановлены')
      lock()
    } catch {
      setResetStep(null)
      toast.error('Не удалось сбросить приложение')
    } finally {
      setBusy(false)
    }
  }
  const changeWarning = async (warning: Warning) => {
    try { if (serverMode()) await serverCommand('markWarning', [warning.id, !warning.read]); else await db.warnings.update(warning.id, { read: !warning.read }) }
    catch { toast.error('Не удалось сохранить статус предупреждения') }
  }
  return <>
    <PageHeader title="Админпанель" description="Настройки производства, резервные копии и журнал событий" />
    <div className="filter-pills mb-5" aria-label="Раздел админпанели">
      {(serverMode() ? [...sections, { id: 'moysklad', label: 'МойСклад' }] : sections).map(({ id, label }) => <Button key={id} variant="secondary" aria-pressed={section === id} onClick={() => setParams(id === 'settings' ? {} : { section: id })}>{label}</Button>)}
    </div>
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
          {passwordRequired && <Field label="Пароль локального администратора"><Input required type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></Field>}
          <div><Button>Сохранить настройки</Button></div>
        </form>
      </Card>
      <Card>
        <h2 className="card-title">Назначения</h2>
        <div className="my-3 flex flex-wrap gap-2">{data.settings.purposes.map((item) => <Badge key={item}>{item}</Badge>)}</div>
        <form className="flex gap-2" onSubmit={addPurpose}>
          <Input required aria-label="Новое назначение" value={purpose} onChange={(event) => setPurpose(event.target.value)} placeholder="Новое назначение" />
          <Button variant="secondary">Добавить</Button>
        </form>
      </Card>
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="card-title">Google Sheets</h2><p className="mt-1 text-sm text-muted">Подключение таблицы и выбор листов для импорта.</p></div>
        <Link className="button button-secondary button-md" to="/compositions?tab=google">Настроить импорт</Link>
      </Card>
      <Card>
        <h2 className="card-title">Демонстрационные данные</h2>
        <p className="my-2 text-sm text-muted">Четыре лота для ×16, два сотрудника, изготовленный сток и активный состав.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => runDemoAction('seed')}><Database size={17} />Заполнить тестовыми данными</Button>
          <Button variant="danger" disabled={busy} onClick={() => setClearOpen(true)}><Trash2 size={17} />Очистить демонстрационные данные</Button>
        </div>
      </Card>
      <Card>
        <h2 className="card-title">Сброс приложения</h2>
        <p className="my-2 text-sm text-muted">Удаляет все данные приложения в этом браузере и возвращает исходные настройки.</p>
        <Button variant="danger" disabled={busy} onClick={() => setResetStep(0)}><Trash2 size={17} />Сбросить приложение</Button>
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
      excludedDrips={data.settings.moySkladExcludedProducts ?? []} />}
    {section === 'journal' && <div className="grid gap-5">
      <Card>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="card-title">Предупреждения</h2>
          <Badge tone="warning">{data.warnings.filter((item) => !item.read).length} новых</Badge>
        </div>
        <div className="warning-list">
          {!data.warnings.length && <p className="text-muted">Предупреждений нет</p>}
          {newest(data.warnings).map((warning) => {
            const link = warningLink(warning, data)
            return <div key={warning.id} className={`warning-item ${warning.read ? 'read' : ''}`}>
              <span>
                <strong>{warning.message}</strong>
                <small><time dateTime={warning.createdAt}>{new Date(warning.createdAt).toLocaleString('ru-RU')}</time></small>
                {link && <QuickViewLink className="mt-1 inline-block text-xs underline" to={link.to}>{link.label}</QuickViewLink>}
              </span>
              <Button variant="ghost" size="sm" aria-label={warning.read ? 'Отметить как непрочитанное' : 'Отметить как прочитанное'} onClick={() => changeWarning(warning)}>
                <Badge>{warning.read ? 'Прочитано' : 'Новое'}</Badge>
              </Button>
            </div>
          })}
        </div>
      </Card>
      <Card>
        <h2 className="card-title">История действий</h2>
        <div className="warning-list mt-3 gap-3">
          {!data.auditEvents.length && <p className="text-muted">Действий пока нет</p>}
          {newest(data.auditEvents).map((event) => <div className="text-sm" key={event.id}>
            <p>{event.description}</p><time className="text-xs text-muted" dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString('ru-RU')}</time>
          </div>)}
        </div>
      </Card>
    </div>}
    {backup && <Modal title="Предварительный просмотр импорта" onClose={() => { if (!importing) setBackup(null) }} wide>
      <div className="grid gap-4">
        <div className="notice">Импорт полностью заменит текущие локальные данные. Перед заменой можно скачать текущую копию.</div>
        <p>Схема {backup.schemaVersion} · {new Date(backup.exportedAt).toLocaleString('ru-RU')}</p>
        <table className="backup-table" aria-label="Сравнение резервной копии">
          <thead><tr><th scope="col">Таблица</th><th scope="col">Сейчас</th><th scope="col">Из файла</th></tr></thead>
          <tbody>{tableNames.map((name) => <tr key={name}>
            <th scope="row">{tableLabels[name]}</th><td>{formatNumber(name === 'settings' ? 1 : data[name].length)}</td><td>{formatNumber(backup.data[name]?.length ?? 0)}</td>
          </tr>)}</tbody>
        </table>
        <div className="modal-actions">
          <Button variant="secondary" disabled={importing} onClick={download}>Скачать текущую копию</Button>
          <Button variant="ghost" disabled={importing} onClick={() => setBackup(null)}>Отмена</Button>
          <Button variant="danger" disabled={importing} onClick={restore}>Заменить данные</Button>
        </div>
      </div>
    </Modal>}
    {resetConfirmation && <Modal key={resetStep} title={resetConfirmation.title} onClose={() => { if (!busy) setResetStep(null) }}>
      <p>{resetConfirmation.text}</p>
      <div className="modal-actions">
        <Button variant="ghost" disabled={busy} onClick={() => setResetStep(null)}>Отмена</Button>
        <Button variant="danger" disabled={busy} onClick={confirmReset}>{resetConfirmation.button}</Button>
      </div>
    </Modal>}
    {clearOpen && <Modal title="Очистить демонстрационные данные?" onClose={() => { if (!busy) setClearOpen(false) }}>
      <p>Будут удалены записи, созданные демонстрационной кнопкой.</p>
      <div className="modal-actions">
        <Button variant="ghost" disabled={busy} onClick={() => setClearOpen(false)}>Отмена</Button>
        <Button variant="danger" disabled={busy} onClick={() => runDemoAction('clear')}>Очистить демо</Button>
      </div>
    </Modal>}
  </>
}
