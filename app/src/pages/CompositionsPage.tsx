import { SheetImportPreview, type SheetImportPreviewData } from '@/ui/SheetImportPreview'
import { serverMode } from '@/persistence/remote'
import { refreshPublicSheets } from '@/persistence/actions'
import { saveCsvCompositions } from '@/persistence/actions'
import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { Link2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAppData, type AppData } from '@/hooks/useAppData'
import { addManualComposition, deleteComposition, linkMoySkladComposition, saveImportedCompositions, toggleComposition, updateImportedComposition, updateManualComposition } from '@/persistence/actions'
import { assemblyStock } from '@/domain/moySkladAssemblyStock'
import { compositionCapacity, exactCoffeeKey, strictCoffeeName, uid } from '@/domain/calculations'
import { canEditCompositionItemFormat, compositionItemFormatIds, compositionKindLabel, hasVariableCompositionItems, localCsvName, MANUAL_COMPOSITION_KINDS, matchingCsvCompositions, type CsvImportChoice } from '@/domain/compositions'
import { productOptionLabel } from '@/domain/catalog'
import { matchMoySkladItem, matchMoySkladSet, moySkladItemCategory } from '@/domain/moySkladMatching'
import { fetchSheetCsv, listPublicSheets, parseCompositionSheet, parseLocalCompositionCsv, previewCompositionSheet, spreadsheetId, type PublicSheet } from '@/integrations/googleSheets'
import { currentSheetConnection, selectedPublicSheets, sheetSelection } from '@/integrations/sheetSync'
import type { CompositionItem, FormatId, ImportedComposition, ManualComposition, MoySkladProduct, SheetConnection } from '@/domain/types'
import { useAdmin } from '@/ui/AdminContext'
import { ProductSelector } from '@/ui/ProductSelector'
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Tabs, Textarea } from '@/ui/components'

type Composition = ManualComposition | ImportedComposition
const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback

function newItems(kind: ManualComposition['kind']): CompositionItem[] {
  const length = kind === 'subscription' ? 6 : kind === 'smolAssorti6' ? 2 : 1
  const quantity = kind === 'subscription' ? 5 : kind === 'smolAssorti6' ? 3 : kind === 'limit' ? 1 : 6
  const formatId = compositionItemFormatIds(kind)[0] ?? 'drip'
  return Array.from({ length }, () => ({
    id: uid(), country: '', coffeeName: '', formatId, quantityPerSet: quantity,
  }))
}

function extraItem(kind: ManualComposition['kind'], previous?: CompositionItem): CompositionItem {
  return {
    id: uid(), country: '', coffeeName: '',
    formatId: kind === 'smolAssorti6' ? previous?.formatId ?? 'smol30' : 'drip',
    quantityPerSet: 1,
  }
}

const manualHelp: Record<ManualComposition['kind'], string> = {
  x6: 'Шесть обычных дрипов одного лота.',
  mega6: 'Шесть пакетов Мега одного лота.',
  subscription: 'Шесть разных лотов по пять обычных дрипов.',
  limit: 'Выберите позиции и количество.',
  smol6: 'Шесть пакетов СМОЛ одного лота по 30 или 60 г.',
  smolAssorti6: 'Выберите несколько позиций СМОЛ на шесть пакетов в сумме.',
}

function CompositionForm({ composition, data, onClose }: { composition?: Composition; data: AppData; onClose: (saved?: boolean) => void }) {
  const { unlocked } = useAdmin()
  const catalog = data.settings.moySkladCatalog
  const [productId, setProductId] = useState<string>()
  const imported = composition && 'sheetConnectionId' in composition ? composition : undefined
  const [kind, setKind] = useState<ManualComposition['kind']>(composition && !('sheetConnectionId' in composition) ? composition.kind : 'x6')
  const [items, setItems] = useState(() => composition?.items ?? newItems('x6'))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const variableItems = !imported && hasVariableCompositionItems(kind)
  const formatEditable = !imported && canEditCompositionItemFormat(kind)
  const allowedFormatIds: readonly FormatId[] = imported ? ['drip', 'mega'] : compositionItemFormatIds(kind)
  const totalQuantity = items.reduce((sum, item) => sum + (Number.isInteger(item.quantityPerSet) && item.quantityPerSet > 0 ? item.quantityPerSet : 0), 0)
  const totalMatchesKind = imported || kind !== 'smolAssorti6' || (items.length > 0 && totalQuantity === 6)

  const products = catalog?.products ?? []
  const requiresProducts = !composition
  const productMatchesFormat = (productId: string | undefined, formatId: FormatId) => Boolean(productId
    && products.some((product) => product.id === productId && product.categories.includes(moySkladItemCategory(formatId, products))))
  // Новый ручной состав сохраняется только с товаром МС у каждой позиции.
  // Импортированный или ранее сохранённый неполный состав сохранить можно.
  const itemsValid = items.length > 0 && items.every((item) => allowedFormatIds.includes(item.formatId)
    && Number.isSafeInteger(item.quantityPerSet) && item.quantityPerSet > 0
    && (!requiresProducts || Boolean(item.moySkladProductId)))
  const canSaveItems = totalMatchesKind && itemsValid

  function updateItem(id: string, patch: Partial<CompositionItem>) {
    setItems((entries) => entries.map((item) => item.id === id ? { ...item, ...patch } : item))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!unlocked || saving || !canSaveItems) return
    if (!imported && !composition && !productId) return
    setSaving(true)
    setError('')
    try {
      if (imported) await updateImportedComposition(imported.id, items)
      else if (composition) await updateManualComposition(composition.id, kind, items)
      else await addManualComposition(kind, items, productId!)
      toast.success('Состав сохранён')
      onClose(true)
    } catch (cause) {
      setError(errorMessage(cause, 'Не удалось сохранить состав'))
    } finally {
      setSaving(false)
    }
  }

  return <Modal title={composition ? 'Редактирование состава' : 'Новый ручной состав'} onClose={() => { if (!saving) onClose() }} wide>
    <form onSubmit={submit} className="grid gap-4">
      <div className="form-grid">
        {imported ? <Field label="Тип"><Input readOnly value={compositionKindLabel(imported.kind, data.settings)} /></Field> : <Field label="Тип"><select className="field-control" value={kind} onChange={(event) => {
          const next = event.target.value as ManualComposition['kind']
          setKind(next)
          setItems(newItems(next))
        }}>{MANUAL_COMPOSITION_KINDS.map((value) => <option key={value} value={value}>{compositionKindLabel(value, data.settings)}</option>)}</select></Field>}
      </div>
      {!imported && <p className="text-sm text-muted">{manualHelp[kind]}</p>}
      {!composition && catalog && <ProductSelector label="Готовый набор в МоёмСкладе" products={catalog.products}
        category="sets" value={productId} onChange={(product) => setProductId(product?.id)} allowClear disabled={saving} />}
      {!composition && !catalog &&
        <p className="text-sm text-muted">Словарь наборов не загружен. Обновите его в админпанели МоегоСклада.</p>}
      {imported && <p className="text-sm text-muted">Изменения сохранятся в Дриповщице при обновлении таблицы.</p>}
      <div className="grid gap-3">{items.map((item, index) => {
        const formatCategory = moySkladItemCategory(item.formatId, products)
        return <div key={item.id}>
          <div className="manual-item">
            <div className="manual-item-stock grid min-w-0 gap-2">
              <ProductSelector label={`Товар Моего склада для позиции ${index + 1}`} category={formatCategory} products={products}
                value={item.moySkladProductId} disabled={saving || !catalog}
                onChange={(product) => {
                  if (!product) return
                  updateItem(item.id, { moySkladProductId: product.id, country: 'МойСклад', coffeeName: product.name })
                }} />
            </div>
            <select aria-label={`Формат состава ${index + 1}`} className="field-control" disabled={!formatEditable} value={item.formatId} onChange={(event) => {
              const formatId = event.target.value as FormatId
              updateItem(item.id, productMatchesFormat(item.moySkladProductId, formatId)
                ? { formatId }
                : { formatId, moySkladProductId: undefined, country: '', coffeeName: '' })
            }}>
              {data.settings.formats.filter((entry) => allowedFormatIds.includes(entry.id) || entry.id === item.formatId).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
            <Input aria-label={`Пакетов в наборе ${index + 1}`} type="number" min="1" step="1" required disabled={!variableItems} value={item.quantityPerSet || ''} onChange={(event) => updateItem(item.id, { quantityPerSet: Number(event.target.value) })} />
            {variableItems && <button type="button" className="icon-button" aria-label={`Удалить позицию ${index + 1}`} onClick={() => setItems(items.filter((entry) => entry.id !== item.id))}><Trash2 size={17} /></button>}
          </div>
        </div>
      })}</div>
      {variableItems && <Button type="button" variant="ghost" onClick={() => setItems([...items, extraItem(kind, items.at(-1))])}><Plus size={16} />Добавить позицию</Button>}
      {!imported && kind === 'smolAssorti6' && <p className={`text-sm ${totalMatchesKind ? 'text-muted' : 'text-danger'}`} role="status" aria-live="polite">В наборе {totalQuantity} из 6 пакетов{totalMatchesKind ? '' : ' — измените количество в позициях, чтобы получилось 6'}</p>}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      <Button disabled={saving || !canSaveItems || (!imported && !composition && !productId)}>{saving ? 'Сохранение…' : 'Сохранить состав'}</Button>
    </form>
  </Modal>
}

type SheetPreview = { sheet: PublicSheet; data: SheetImportPreviewData; connection: SheetConnection; expected: SheetConnection | null }
type ImportPreview = SheetPreview & (
  { source: 'sheets'; csv: string; format: 'x16' | 'x30'; replaceSource: boolean } |
  { source: 'csv'; compositions: ImportedComposition[]; candidates: Record<number, ImportedComposition[]>; choices: Record<number, CsvImportChoice> }
)

function SheetImporter({ connection, csvConnection }: { connection?: SheetConnection; csvConnection?: SheetConnection }) {
  const { unlocked } = useAdmin()
  const explicit = serverMode()
  const { importedCompositions, settings } = useAppData()
  const products = settings.moySkladCatalog?.products ?? []
  const catalog = settings.moySkladCatalog
  const excludedProducts = settings.moySkladExcludedProducts ?? []
  const [formats, setFormats] = useState<Record<string, 'x16' | 'x30'>>(connection?.sheetFormats ?? {})
  const [preview, setPreview] = useState<ImportPreview>()
  const [draftUrl, setDraftUrl] = useState<string>()
  const [discovered, setDiscovered] = useState<{ url: string; sheets: PublicSheet[] }>()
  const [draftSelection, setDraftSelection] = useState<string[]>()
  const [loading, setLoading] = useState<'discover' | 'refresh' | 'csv' | 'file'>()
  const [csv, setCsv] = useState('')
  const [csvName, setCsvName] = useState('×16')
  const [error, setError] = useState('')
  const [csvError, setCsvError] = useState('')
  const url = draftUrl ?? connection?.url ?? ''
  const savedSheets = connection ? selectedPublicSheets(connection) : []
  const sheets = discovered?.url === url ? discovered.sheets : url === connection?.url ? connection.availableSheets ?? savedSheets : []
  const selectedSheets = draftSelection ?? connection?.selectedSheets ?? []

  type PreviousLinks = Pick<ImportedComposition, 'items'> & Partial<Pick<ImportedComposition, 'moySkladProductId' | 'sourceName'>>

  // Предпросмотр показывает явно выбранную/сохранённую привязку и подставляет
  // единственного автоподобранного кандидата. Неоднозначный выбор остаётся админу.
  function buildPreviewRelease(
    release: { column: number; name: string; barcode?: string; items: CompositionItem[] },
    previous?: PreviousLinks,
  ) {
    const setMatch = matchMoySkladSet({
      name: release.name,
      ...(previous?.sourceName ? { sourceName: previous.sourceName } : {}),
    }, catalog, excludedProducts)
    const setProductId = previous?.moySkladProductId || (setMatch.status === 'unique' ? setMatch.candidates[0].id : undefined)
    const itemCandidates: Record<string, MoySkladProduct[]> = {}
    const items = release.items.map((item) => {
      const prior = previous?.items.find((entry) => exactCoffeeKey(entry.country, entry.coffeeName) === exactCoffeeKey(item.country, item.coffeeName))
      const match = matchMoySkladItem(item, catalog, excludedProducts)
      itemCandidates[item.id] = match.candidates
      const productId = prior?.moySkladProductId || (match.status === 'unique' ? match.candidates[0].id : undefined)
      const clean: CompositionItem = { ...item }
      delete clean.moySkladProductId
      return productId ? { ...clean, moySkladProductId: productId } : clean
    })
    return {
      ...release, items,
      ...(setProductId ? { moySkladProductId: setProductId } : {}),
      setCandidates: setMatch.candidates, itemCandidates,
    }
  }

  async function connect() {
    if (!unlocked) return
    setLoading('discover')
    setError('')
    try {
      const list = await listPublicSheets(url)
      setDiscovered({ url, sheets: list })
      const same = connection ? spreadsheetId(url) === spreadsheetId(connection.url) : false
      const saved = new Set(savedSheets.map((sheet) => sheet.gid))
      const selection = list.filter(sheet => same ? saved.has(sheet.gid) : !explicit && /(?:^|\D)(?:16|30)(?:\D|$)/.test(sheet.name))
      if (!same) setFormats({})
      setDraftSelection(selection.map(sheetSelection))
      toast.success(`Найдено листов: ${list.length}`)
    } catch (cause) {
      setError(cause instanceof TypeError ? 'Не удалось прочитать таблицу. Проверьте сеть и доступ по ссылке' : errorMessage(cause, 'Ошибка подключения'))
    } finally {
      setLoading(undefined)
    }
  }

  async function refresh() {
    if (!unlocked) return
    setLoading('refresh')
    setError('')
    try {
      const count = await refreshPublicSheets({ id: connection?.id ?? uid(), url: url.trim(), selectedSheets, availableSheets: sheets }, connection ?? null)
      toast.success(`Обновлено составов: ${count}`)
    } catch (cause) {
      setError(`${errorMessage(cause, 'Ошибка импорта')}. Последние сохранённые составы доступны.`)
    } finally {
      setLoading(undefined)
    }
  }

  function openPreview(text: string, sheet: PublicSheet, format: 'x16' | 'x30', target: SheetConnection,
    expected: SheetConnection | null, replaceSource: boolean) {
    const parsed = previewCompositionSheet(text, sheet.name, format)
    const previousFor = (release: { name: string }) => importedCompositions.find((item) => !item.removed
      && item.sheetConnectionId === target.id
      && (item.sheetGid && sheet.gid ? item.sheetGid === sheet.gid : item.sheetName === sheet.name)
      && strictCoffeeName(item.sourceName ?? item.name) === strictCoffeeName(release.name))
    setPreview({ source: 'sheets', csv: text, sheet, format, connection: target, expected, replaceSource, data: {
      ...parsed,
      releases: parsed.releases.map(release => buildPreviewRelease(release, previousFor(release))),
    } })
  }

  async function previewPublicSheet(sheet: PublicSheet) {
    const format = formats[sheet.gid]
    if (!format) return
    setLoading('refresh')
    setError('')
    try {
      const text = await fetchSheetCsv(url, sheet.gid)
      const same = Boolean(connection && spreadsheetId(url) === spreadsheetId(connection.url))
      openPreview(text, sheet, format, {
        ...connection, id: connection?.id ?? uid(), url: url.trim(), availableSheets: sheets,
        selectedSheets: same ? connection?.selectedSheets ?? [] : [],
        sheetFormats: { ...(same ? connection?.sheetFormats : {}), [sheet.gid]: format },
      }, connection ?? null, Boolean(connection && !same))
    } catch (cause) {
      setError(`${errorMessage(cause, 'Ошибка загрузки')}. Последние сохранённые составы доступны.`)
    } finally { setLoading(undefined) }
  }

  async function confirmPreview() {
    if (!preview || loading || preview.data.issues.length) return
    setLoading('csv')
    try {
      if (preview.source === 'csv') {
        const result = await saveCsvCompositions(preview.connection, preview.expected, preview.compositions.map((row, index) => ({
          ...preview.choices[row.column],
          composition: { ...row, requiresMoySkladLinks: explicit || undefined,
            moySkladProductId: preview.data.releases[index]?.moySkladProductId,
            items: preview.data.releases[index]?.items ?? row.items },
        })))
        toast.success(`Добавлено: ${result.added} · Обновлено: ${result.updated} · Пропущено: ${result.skipped}`)
        setPreview(undefined)
        return
      }
      const parsed = parseCompositionSheet(preview.csv, preview.sheet.name, preview.connection.id,
        preview.sheet.gid, { format: preview.format })
      if (parsed.length !== preview.data.releases.length) throw new Error('Составы изменились. Откройте предпросмотр заново.')
      const compositions = parsed.map((row, index) => {
        const release = preview.data.releases[index]
        if (!release) throw new Error('Составы изменились. Откройте предпросмотр заново.')
        return {
          ...row, requiresMoySkladLinks: true,
          moySkladProductId: release.moySkladProductId,
          items: row.items.map((item, position) => ({ ...item, moySkladProductId: release.items[position]?.moySkladProductId })),
        }
      })
      const selection = sheetSelection(preview.sheet)
      await saveImportedCompositions(preview.connection.id, compositions, [selection], {
        connection: preview.connection, expected: preview.expected, replaceSource: preview.replaceSource,
        retainOtherSheets: !preview.replaceSource,
        authoritativeLinks: true,
      })
      toast.success(`Импортировано: ${compositions.length}`)
      setPreview(undefined)
    } catch (cause) { toast.error(errorMessage(cause, 'Ошибка импорта')) }
    finally { setLoading(undefined) }
  }

  async function readCsvFile(file: File) {
    setLoading('file')
    setCsv('')
    setCsvError('')
    try { setCsv(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())) }
    catch { setCsvError('Не удалось прочитать файл CSV. Сохраните его в кодировке UTF-8') }
    finally { setLoading(undefined) }
  }

  function importCsv() {
    if (!unlocked || loading) return
    setCsvError('')
    try {
      const local = csvConnection ?? { id: uid(), url: localCsvName, selectedSheets: [] }
      const format = csvName === '×16' ? 'x16' : 'x30'
      const { compositions, duplicateBarcodes } = parseLocalCompositionCsv(csv, format, local.id)
      const candidates: Record<number, ImportedComposition[]> = {}
      const choices: Record<number, CsvImportChoice> = {}
      const releases = compositions.map(composition => {
        const { column, name, items } = composition
        const matches = matchingCsvCompositions(composition, importedCompositions)
        candidates[column] = matches
        choices[column] = matches.length ? { action: 'update', targetId: matches.length === 1 ? matches[0].id : '' } : { action: 'add' }
        return buildPreviewRelease({ column, name, items }, matches.length === 1 ? matches[0] : undefined)
      })
      setPreview({ source: 'csv', compositions, candidates, choices, connection: local, expected: csvConnection ?? null,
        sheet: { name: csvName, gid: format === 'x16' ? '16' : '30' }, data: { releases, issues: [], duplicateBarcodes } })
    } catch (cause) { setCsvError(errorMessage(cause, 'Ошибка CSV')) }
  }

  function changeCsvChoice(column: number, choice: CsvImportChoice) {
    setPreview((current) => {
      if (!current || current.source !== 'csv') return current
      const index = current.compositions.findIndex((row) => row.column === column)
      if (index < 0) return current
      const composition = current.compositions[index]
      const previous = choice.action === 'update'
        ? current.candidates[column]?.find((row) => row.id === choice.targetId)
        : undefined
      const release = buildPreviewRelease({ column: composition.column, name: composition.name, items: composition.items }, previous)
      return {
        ...current,
        choices: { ...current.choices, [column]: choice },
        data: { ...current.data, releases: current.data.releases.map((entry, position) => position === index ? release : entry) },
      }
    })
  }

  return <div className="grid gap-5">
    <Card>
      <h2 className="card-title">Публичная Google Sheets</h2>
      <p className="mb-4 mt-1 text-sm text-muted">Разрешите чтение по ссылке или опубликуйте таблицу. Состав ×16 содержит четыре лота, состав ×30 три.</p>
      <Field label="Ссылка на таблицу"><Input type="url" value={url} disabled={Boolean(loading)} onChange={(event) => {
        setDraftUrl(event.target.value)
        setDraftSelection(undefined)
        setDiscovered(undefined)
        setError('')
      }} placeholder="https://docs.google.com/spreadsheets/d/…" /></Field>
      <Button className="mt-4" variant="secondary" disabled={Boolean(loading) || !url.trim()} onClick={connect}><Link2 size={17} />{loading === 'discover' ? 'Загрузка…' : 'Получить листы'}</Button>
      {explicit && sheets.length > 0 && <div className="mt-5 grid gap-3">
        {sheets.map(sheet => <div key={sheet.gid} className="grid gap-2 rounded-md border p-3">
          <Field label={sheet.name}><select className="field-control" value={formats[sheet.gid] ?? ''}
            onChange={event => setFormats(current => ({ ...current, [sheet.gid]: event.target.value as 'x16' | 'x30' }))}>
            <option value="" disabled>Выберите формат</option><option value="x16">×16</option><option value="x30">×30</option>
          </select></Field>
          <div><Button variant="secondary" disabled={Boolean(loading) || !formats[sheet.gid]} onClick={() => void previewPublicSheet(sheet)}>Предпросмотр листа</Button></div>
        </div>)}
      </div>}
      {!explicit && sheets.length > 0 && <fieldset className="mt-5 grid gap-2">
        <legend className="mb-2 font-semibold">Листы для импорта</legend>
        {sheets.map((sheet) => {
          const key = sheetSelection(sheet)
          return <label className="check-filter" key={sheet.gid}><input type="checkbox" disabled={Boolean(loading)} checked={selectedSheets.includes(key)} onChange={(event) => {
            setDraftSelection(event.target.checked ? [...selectedSheets, key] : selectedSheets.filter((value) => value !== key))
          }} />{sheet.name}</label>
        })}
        <Button disabled={Boolean(loading) || !selectedSheets.length} onClick={refresh}><RefreshCw size={17} />{loading === 'refresh' ? 'Обновление…' : 'Обновить составы'}</Button>
      </fieldset>}
      {error && <p className="mt-3 text-sm text-danger" role="alert">{error}</p>}
      {connection && <div className="mt-4 border-t border-border pt-3 text-sm">
        <p>Последнее успешное обновление: {connection.lastSuccessAt ? new Date(connection.lastSuccessAt).toLocaleString('ru-RU') : 'ещё не было'}</p>
        {connection.lastError && connection.lastError !== error && !error && <p className="text-danger" role="status">Ошибка обновления: {connection.lastError}</p>}
      </div>}
    </Card>
    <Card>
      <h2 className="card-title">Импорт CSV</h2>
      <p className="mb-4 mt-1 text-sm text-muted">Выберите файл с составами или вставьте его содержимое. Каждая колонка после заголовков соответствует одному набору.</p>
      <div className="grid gap-3">
        <Field label="Формат составов CSV"><select className="field-control" value={csvName} disabled={Boolean(loading)} onChange={(event) => { setCsvName(event.target.value); setCsvError('') }}><option>×16</option><option>×30</option></select></Field>
        <Field label="Файл CSV"><Input type="file" accept=".csv,text/csv" disabled={Boolean(loading)} onChange={event => {
          const file = event.currentTarget.files?.[0]
          if (file) void readCsvFile(file)
          event.currentTarget.value = ''
        }} /></Field>
        <Field label="CSV-данные"><Textarea className="min-h-36 font-mono text-xs" value={csv} disabled={Boolean(loading)} onChange={(event) => { setCsv(event.target.value); setCsvError('') }} placeholder={'Набор,Восточная коллекция\nСтрана 1 / локация 1,Эфиопия / Гуджи\nСтрана 2 / локация 2,Колумбия / Уила\nСтрана 3 / локация 3,Бразилия / Серрадо\nСтрана 4 / локация 4,Кения / Ньери'} /></Field>
        {csvError && <p className="text-sm text-danger" role="alert">{csvError}</p>}
      </div>
      <Button className="mt-4" variant="secondary" disabled={!csv.trim() || Boolean(loading)} onClick={importCsv}>{loading === 'file' ? 'Читаем файл…' : 'Предпросмотр CSV'}</Button>
    </Card>
    {preview && <SheetImportPreview title={`Импорт · ${preview.sheet.name}`} preview={preview.data} products={products}
      saving={loading === 'csv'} onClose={() => { if (!loading) setPreview(undefined) }} onConfirm={() => void confirmPreview()}
      csv={preview.source === 'csv' ? { candidates: preview.candidates, choices: preview.choices,
        onChange: changeCsvChoice } : undefined}
      onSelectSet={(column, productId) => setPreview(current => current && ({
        ...current, data: { ...current.data, releases: current.data.releases.map(release => release.column !== column ? release : {
          ...release, moySkladProductId: productId || undefined,
        }) },
      }))}
      onSelect={(column, position, productId) => setPreview(current => current && ({
        ...current, data: { ...current.data, releases: current.data.releases.map(release => release.column !== column ? release : {
          ...release, items: release.items.map((item, index) => index === position ? { ...item, moySkladProductId: productId || undefined } : item),
        }) },
      }))} />}
  </div>
}

export default function CompositionsPage() {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const [params, setParams] = useSearchParams()
  const tab = unlocked ? params.get('tab') ?? 'all' : 'all'
  const setTab = (value: string) => setParams(value === 'all' ? {} : { tab: value }, { replace: true })
  const [compositionEdit, setCompositionEdit] = useState<Composition | 'new'>()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [linkingProduct, setLinkingProduct] = useState(false)
  const selectedId = params.get('composition')
  const setSelectedId = (id?: string) => setParams(id ? { composition: id } : {}, { replace: true })
  const compositions = [...data.importedCompositions, ...data.manualCompositions].sort((left, right) => left.name.localeCompare(right.name, 'ru'))
  const selected = compositions.find((item) => item.id === selectedId)
  const capacity = selected && compositionCapacity(selected.items, assemblyStock(data), [], selected.kind)
  const connection = currentSheetConnection(data.sheetConnections)
  const csvConnection = data.sheetConnections.find((entry) => entry.url === localCsvName)
  const createManual = () => setCompositionEdit('new')
  const remove = async () => {
    if (!unlocked || !selected || deleting) return
    setDeleting(true)
    try {
      await deleteComposition(selected.id, 'sheetConnectionId' in selected)
      setDeleteOpen(false)
      setSelectedId()
      toast.success('Состав удалён')
    } catch (cause) {
      toast.error(errorMessage(cause, 'Не удалось удалить состав'))
    } finally {
      setDeleting(false)
    }
  }
  const catalog = data.settings.moySkladCatalog
  const excludedProducts = data.settings.moySkladExcludedProducts ?? []
  const linkCompositionProduct = (productId: string, itemId?: string) => {
    if (!selected || linkingProduct) return
    setLinkingProduct(true)
    void linkMoySkladComposition(selected.id, productId, itemId)
      .then(() => toast.success('Товар Моего склада привязан'))
      .catch((cause) => toast.error(errorMessage(cause, 'Не удалось привязать товар')))
      .finally(() => setLinkingProduct(false))
  }
  const productPicker = (category: 'drips' | 'sets' | 'smols', label: string, current?: string, itemId?: string) => {
    if (!catalog || !selected || !unlocked) return null
    return <ProductSelector label={label} category={category} products={catalog.products} value={current}
      disabled={linkingProduct} onChange={(product) => {
      if (!product || product.id === current || linkingProduct) return
      linkCompositionProduct(product.id, itemId)
    }} />
  }
  const candidateButtons = (label: string, candidates: MoySkladProduct[], onChoose: (product: MoySkladProduct) => void) =>
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {candidates.map((candidate) => <Button key={candidate.id} type="button" size="sm" variant="secondary"
        aria-pressed={false} disabled={linkingProduct} onClick={() => onChoose(candidate)}>{productOptionLabel(candidate)}</Button>)}
    </div>
  const selectedSetMatch = selected && !selected.moySkladProductId && catalog
    ? matchMoySkladSet({
      name: selected.name,
      ...('sourceName' in selected && selected.sourceName ? { sourceName: selected.sourceName } : {}),
    }, catalog, excludedProducts)
    : undefined
  const source = (composition: (typeof compositions)[number]) => {
    if (!('sheetConnectionId' in composition)) return 'Ручной'
    if (composition.isDemo) return 'Демо'
    return csvConnection?.id === composition.sheetConnectionId ? 'CSV' : 'Google Sheets'
  }

  return <>
    <PageHeader title="Составы наборов" description="Google Sheets, ручные наборы и сопоставление со стоком" action={unlocked && <Button onClick={createManual}><Plus size={18} />Ручной состав</Button>} />
    <Tabs className="mb-5" label="Разделы составов">
      <button type="button" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>Все составы <span>{compositions.length}</span></button>
      {unlocked && <>
        <button type="button" aria-pressed={tab === 'manual'} onClick={() => setTab('manual')}>Редактор</button>
        <button type="button" aria-pressed={tab === 'google'} onClick={() => setTab('google')}>Google Sheets</button>
      </>}
    </Tabs>
    {tab === 'all' && (!compositions.length ? <Empty title="Нет составов" text={unlocked ? "Подключите Google Sheets или создайте ручной набор." : "Добавленные составы появятся здесь."} action={unlocked && <Button onClick={() => setTab('google')}>Подключить таблицу</Button>} /> :
      <Card className="stock-journal"><table className="stock-table compositions-table" aria-label="Составы наборов">
        <thead><tr><th scope="col">Набор</th><th scope="col">Формат</th><th scope="col">Источник</th><th scope="col">Состояние</th><th scope="col"><span className="sr-only">Действие</span></th></tr></thead>
        <tbody>{compositions.map((item) => <tr className="inventory-row" key={item.id}>
          <th scope="row">{item.name}</th><td className="stock-date"><span className="lot-cell-label">Формат</span>{compositionKindLabel(item.kind, data.settings)}</td><td className="stock-destinations"><span className="lot-cell-label">Источник</span>{source(item)}</td>
          <td className="stock-status"><span className="lot-cell-label">Состояние</span><Badge tone={item.enabled ? 'success' : 'neutral'}>{item.enabled ? 'Активен' : 'Отключён'}</Badge></td>
          <td className="stock-action"><Button size="sm" variant="secondary" onClick={() => setSelectedId(item.id)} aria-label={`Открыть состав ${item.name}`}>Открыть</Button></td>
        </tr>)}</tbody>
      </table></Card>)}
    {selected && capacity && !compositionEdit && !deleteOpen && <Modal title={selected.name} onClose={() => setSelectedId(undefined)} wide>
      <div className="grid gap-4">
        <div><p className="text-sm text-muted">{compositionKindLabel(selected.kind, data.settings)} / {source(selected)}</p><p>Можно собрать <strong>{selected.enabled ? capacity.maximum : '—'} наб.</strong></p></div>
        {selected.moySkladProductId
          ? productPicker('sets', 'Готовый набор в МоёмСкладе', selected.moySkladProductId)
          : <div className="grid gap-2">
              <p className="text-sm text-danger">Товар Моего склада не выбран</p>
              {unlocked && catalog && selectedSetMatch && <>
                {selectedSetMatch.status === 'ambiguous' && <p className="text-sm">Найдено несколько товаров в МоёмСкладе — выберите один</p>}
                {selectedSetMatch.status === 'unique' && <p className="text-sm">Найден один товар в МоёмСкладе — подтвердите выбор</p>}
                {selectedSetMatch.status === 'none' && <p className="text-sm">В МоёмСкладе не найдено</p>}
                {selectedSetMatch.candidates.length > 0 && candidateButtons(`Кандидаты готового набора для «${selected.name}»`,
                  selectedSetMatch.candidates, (product) => linkCompositionProduct(product.id))}
                <ProductSelector label="Искать среди всех товаров" category="sets" products={catalog.products} value={undefined}
                  disabled={linkingProduct} onChange={(product) => { if (product) linkCompositionProduct(product.id) }} />
              </>}
            </div>}
        <section><h3 className="mb-3 font-semibold">Ингредиенты и сток</h3>
          <ul className="composition-ingredients" role="list" aria-label="Позиции набора">{capacity.matches.map((match) => {
            const item = match.item
            const itemMatch = !item.moySkladProductId && catalog ? matchMoySkladItem(item, catalog, excludedProducts) : undefined
            return <li className="composition-ingredient" key={item.id}>
              <div>
                <h4>{item.country}</h4>
                <p className="composition-ingredient-name">{item.coffeeName}</p>
                <div className="mt-2 text-sm text-muted">
                  <p>{item.quantityPerSet} пак. на набор · {match.available} доступно</p>
                  {item.moySkladProductId && match.available <= 0 && <p className="text-danger">Нет остатка по товару</p>}
                </div>
              </div>
              {item.moySkladProductId
                ? productPicker(moySkladItemCategory(item.formatId, catalog?.products), `Товар Моего склада: ${item.coffeeName}`, item.moySkladProductId, item.id)
                : <div className="grid gap-2 self-end">
                    <p className="text-sm text-danger">Товар Моего склада не выбран</p>
                    {unlocked && catalog && itemMatch && <>
                      {itemMatch.status === 'ambiguous' && <p className="text-sm">Найдено несколько товаров в МоёмСкладе — выберите один</p>}
                      {itemMatch.status === 'unique' && <p className="text-sm">Найден один товар в МоёмСкладе — подтвердите выбор</p>}
                      {itemMatch.status === 'none' && <p className="text-sm">В МоёмСкладе не найдено</p>}
                      {itemMatch.candidates.length > 0 && candidateButtons(`Кандидаты товара для «${item.coffeeName}»`, itemMatch.candidates,
                        (product) => linkCompositionProduct(product.id, item.id))}
                      <ProductSelector label={`Искать среди всех товаров: ${item.coffeeName}`} category={moySkladItemCategory(item.formatId, catalog?.products)}
                        products={catalog.products} value={undefined} disabled={linkingProduct}
                        onChange={(product) => { if (product) linkCompositionProduct(product.id, item.id) }} />
                    </>}
                  </div>}
            </li>
          })}</ul>
        </section>
        {unlocked && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setCompositionEdit(selected)}>Редактировать состав</Button>
          <Button variant="danger" onClick={() => setDeleteOpen(true)}>Удалить состав</Button>
          <Button variant="secondary" onClick={() => void toggleComposition(selected.id, 'sheetConnectionId' in selected).catch((cause) => toast.error(errorMessage(cause, 'Не удалось изменить состояние')))}>{selected.enabled ? 'Отключить' : 'Включить'}</Button>
        </div>}
      </div>
    </Modal>}
    {tab === 'manual' && <Card><h2 className="card-title">Ручные форматы</h2>
      <p className="my-2 text-muted">Выберите «Ручной состав», затем укажите тип и лоты.</p>
      <details><summary className="flex min-h-11 cursor-pointer items-center underline">Справочник форматов</summary>
        {MANUAL_COMPOSITION_KINDS.map(kind => <p key={kind} className="my-2"><strong>{compositionKindLabel(kind, data.settings)}</strong> · {manualHelp[kind]}</p>)}
      </details></Card>}
    {tab === 'google' && <SheetImporter connection={connection} csvConnection={csvConnection} />}
    {unlocked && compositionEdit && <CompositionForm composition={compositionEdit === 'new' ? undefined : compositionEdit} data={data} onClose={(saved) => {
      setCompositionEdit(undefined)
      if (saved && compositionEdit === 'new') setTab('all')
    }} />}
    {unlocked && selected && deleteOpen && <Modal title="Удалить состав?" onClose={() => { if (!deleting) setDeleteOpen(false) }}>
      <p>Состав «{selected.name}» будет удалён из списка. Подтверждённые задания и история сборки сохранятся.</p>
      <div className="modal-actions mt-4">
        <Button variant="ghost" disabled={deleting} onClick={() => setDeleteOpen(false)}>Отмена</Button>
        <Button variant="danger" disabled={deleting} onClick={remove}>Удалить состав</Button>
      </div>
    </Modal>}
  </>
}
