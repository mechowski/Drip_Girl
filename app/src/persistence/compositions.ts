import { exactCoffeeKey, strictCoffeeName, uid } from '@/domain/calculations'
import { checkDistinctProducts, localCsvName, matchingCsvCompositions, moySkladSetName, singleLotSetName, validateImportedComposition, validateManualComposition, type CsvImportSelection } from '@/domain/compositions'
import { matchMoySkladItem, matchMoySkladSet, moySkladItemCategory } from '@/domain/moySkladMatching'
import type { CompositionItem, ImportedComposition, ManualComposition, MoySkladCatalog, MoySkladProduct, SheetConnection } from '@/domain/types'
import { db } from './db'

const now = () => new Date().toISOString()
const missingSet = 'Выберите готовый набор в МоёмСкладе'

function withoutInventoryLot(item: CompositionItem): CompositionItem {
  if (item.inventoryLotId === undefined) return item
  const clean = { ...item }
  delete clean.inventoryLotId
  return clean
}

function manualFields(name: string, kind: ManualComposition['kind'], items: CompositionItem[], catalogName?: string, isDemo = false) {
  const ingredients = items.map(withoutInventoryLot)
  const title = catalogName ?? (isDemo ? singleLotSetName(kind, ingredients[0]) : undefined) ?? name.trim()
  validateManualComposition(title, kind, ingredients)
  return { name: title, kind, items: ingredients }
}

// Название ручного состава не приходит из формы: оно вычисляется из выбранного
// готового набора МоегоСклада. Без товара (кроме демо-составов) сохранить нельзя.
export async function addManualComposition(kind: ManualComposition['kind'], items: CompositionItem[], productOrDemo: boolean | string = false) {
  const isDemo = productOrDemo === true
  const productId = typeof productOrDemo === 'string' ? productOrDemo : undefined
  await db.transaction('rw', [db.lots, db.manualCompositions, db.settings, db.warnings], async () => {
    if (!isDemo && !productId) throw new Error(missingSet)
    const product = productId ? await requireMoySkladProduct(productId, 'sets') : undefined
    const fields = manualFields('', kind, items, product?.name, isDemo)
    const composition: ManualComposition = { ...fields, id: uid(), enabled: true, createdAt: now(), isDemo,
      ...(productId && { moySkladProductId: productId }) }
    await db.manualCompositions.add(composition)
    await syncMatchingWarnings([composition])
  })
}

export async function updateManualComposition(id: string, kind: ManualComposition['kind'], items: CompositionItem[]) {
  await db.transaction('rw', [db.lots, db.manualCompositions, db.settings, db.warnings], async () => {
    const current = await db.manualCompositions.get(id)
    if (!current) throw new Error('Состав не найден')
    const settings = await db.settings.get('settings')
    const catalogName = moySkladSetName(current, settings?.moySkladCatalog)
    // Старый состав без привязки сохраняет прежнее имя как временное отображение.
    const fields = manualFields(current.name, kind, items, catalogName, current.isDemo)
    await db.manualCompositions.update(id, fields)
    const updated = await db.manualCompositions.get(id)
    if (updated) await syncMatchingWarnings([updated])
  })
}

function sourceCoffeeKey(item: CompositionItem) {
  return item.sourceCoffeeKey ?? exactCoffeeKey(item.country, item.coffeeName)
}

export async function updateImportedComposition(id: string, items: CompositionItem[]) {
  await db.transaction('rw', [db.importedCompositions, db.warnings], async () => {
    const composition = await db.importedCompositions.get(id)
    if (!composition || composition.removed) throw new Error('Состав не найден')
    const title = composition.name
    const nextItems = items.map(item => {
      const prior = composition.items.find(row => row.id === item.id)
      const clean = withoutInventoryLot(item)
      return prior ? { ...clean, sourceCoffeeKey: sourceCoffeeKey(prior) } : clean
    })
    validateImportedComposition(title, composition.kind, nextItems)
    const updated = { ...composition, sourceName: composition.sourceName ?? composition.name, name: title, items: nextItems }
    await db.importedCompositions.put(updated)
    await syncMatchingWarnings([updated])
  })
}

type MoySkladProductCategory = 'sets' | 'drips' | 'smols'

async function requireMoySkladProduct(productId: string, category: MoySkladProductCategory): Promise<MoySkladProduct> {
  const settings = await db.settings.get('settings')
  const product = settings?.moySkladCatalog?.products.find(row => row.id === productId && row.active && row.categories.includes(category))
  if (!product) throw new Error('Товар отсутствует в активном словаре МоегоСклада')
  return product
}

// Название состава следует за выбранным товаром: при привязке готового набора
// обновляем имя и привязку уже созданных заданий этого состава.
async function syncCompositionTaskName(compositionId: string, name: string, productId?: string) {
  const tasks = await db.assemblyTasks.filter((task) => task.compositionId === compositionId).toArray()
  for (const task of tasks) {
    if (task.moySkladProductId && task.moySkladProductId !== productId) continue
    const patch: { name?: string; moySkladProductId?: string } = {}
    if (task.name !== name) patch.name = name
    // Заполняем только отсутствующую привязку: смена товара у задания требует пересчёта плана.
    if (productId !== undefined && task.moySkladProductId === undefined) patch.moySkladProductId = productId
    if (Object.keys(patch).length) await db.assemblyTasks.update(task.id, patch)
  }
}

export async function linkMoySkladComposition(id: string, productId: string, itemId?: string) {
  await db.transaction('rw', [db.importedCompositions, db.manualCompositions, db.settings, db.assemblyTasks, db.warnings], async () => {
    const imported = await db.importedCompositions.get(id)
    if (imported?.removed) throw new Error('Состав не найден')
    const manual = imported ? undefined : await db.manualCompositions.get(id)
    if (!imported && !manual) throw new Error('Состав не найден')
    const composition = (imported ?? manual)!
    if (itemId) {
      const item = composition.items.find(row => row.id === itemId)
      if (!item) throw new Error('Компонент состава не найден')
      const settings = await db.settings.get('settings')
      const category: MoySkladProductCategory = moySkladItemCategory(item.formatId, settings?.moySkladCatalog?.products)
      const product = await requireMoySkladProduct(productId, category)
      const items = composition.items.map(row => row.id === itemId
        ? { ...row, ...(imported && { sourceCoffeeKey: sourceCoffeeKey(row) }),
          moySkladProductId: productId, country: 'МойСклад', coffeeName: product.name }
        : row)
      checkDistinctProducts(composition.kind, items)
      if (imported) await db.importedCompositions.update(id, { items })
      else await db.manualCompositions.update(id, { items })
    } else {
      const product = await requireMoySkladProduct(productId, 'sets')
      if (imported) {
        await db.importedCompositions.update(id, {
          moySkladProductId: productId, name: product.name,
          sourceName: imported.sourceName ?? imported.name,
        })
      } else {
        await db.manualCompositions.update(id, { moySkladProductId: productId, name: product.name })
      }
      await syncCompositionTaskName(id, product.name, productId)
    }
    const updated = await (imported ? db.importedCompositions.get(id) : db.manualCompositions.get(id))
    if (updated) await syncMatchingWarnings([updated])
  })
}

export async function deleteComposition(id: string, imported: boolean) {
  await db.transaction('rw', [db.manualCompositions, db.importedCompositions, db.warnings], async () => {
    if (imported) {
      const composition = await db.importedCompositions.get(id)
      if (!composition || composition.removed) throw new Error('Состав не найден')
      // Keep the source key so a refresh does not re-add a deleted imported composition.
      await db.importedCompositions.update(id, { removed: true, enabled: false })
    } else {
      if (!(await db.manualCompositions.get(id))) throw new Error('Состав не найден')
      await db.manualCompositions.delete(id)
    }
    await db.warnings.filter((item) => item.compositionId === id && !item.read).modify({ read: true })
  })
}

export async function toggleComposition(id: string, imported: boolean) {
  const table = imported ? db.importedCompositions : db.manualCompositions
  await db.transaction('rw', table, async () => {
    const composition = await table.get(id)
    if (!composition || ('removed' in composition && composition.removed)) throw new Error('Состав не найден')
    await table.update(id, { enabled: !composition.enabled })
  })
}

export async function syncMatchingWarnings(compositions: Array<ImportedComposition | ManualComposition>) {
  const warnings = await db.warnings.where('type').equals('unmatched').toArray()
  for (const composition of compositions) {
    const messages = new Set(composition.items
      .filter((item) => !item.moySkladProductId)
      .map((item) => `«${composition.name}»: не выбран товар Моего склада для позиции ${item.country} / ${item.coffeeName}`))
    const previous = warnings.filter((warning) => warning.compositionId === composition.id)
    for (const warning of previous) {
      if (!messages.has(warning.message) && !warning.read) await db.warnings.update(warning.id, { read: true })
    }
    for (const message of messages) {
      if (!previous.some((warning) => warning.message === message)) {
        await db.warnings.add({ id: uid(), type: 'unmatched', compositionId: composition.id, message, read: false, createdAt: now() })
      }
    }
  }
}

interface SaveOptions {
  connection?: SheetConnection
  expected?: SheetConnection | null
  replaceSource?: boolean
  retainOtherSheets?: boolean
  // Подтверждение предпросмотра: выбор админа (включая пустое поле) главнее
  // прежней сохранённой привязки. Фоновое обновление его не включает.
  authoritativeLinks?: boolean
}

function unchangedConnection(current: SheetConnection | undefined, expected: SheetConnection | null | undefined) {
  if (expected === undefined) return true
  if (!expected) return !current
  return current?.url === expected.url && current.lastSnapshotId === expected.lastSnapshotId && current.lastSuccessAt === expected.lastSuccessAt
    && current.selectedSheets.join('\n') === expected.selectedSheets.join('\n')
}

const isPublicConnection = (connection: SheetConnection) => /^https?:\/\//.test(connection.url)

async function sourceAlreadyConfigured(connection: SheetConnection): Promise<boolean> {
  return Boolean(await db.sheetConnections.filter((entry) => isPublicConnection(entry) === isPublicConnection(connection)).first())
}

function sameSheet(left: ImportedComposition, right: ImportedComposition) {
  return left.sheetGid && right.sheetGid ? left.sheetGid === right.sheetGid : left.sheetName === right.sheetName
}

// Общий помощник автопривязки: заполняет только пустые поля и только при
// единственном кандидате лучшего уровня. Уже выбранные привязки не трогает.
type AutoLinkComposition = Pick<ImportedComposition, 'name' | 'moySkladProductId' | 'items'> & Partial<Pick<ImportedComposition, 'sourceName'>>

export function autoPickCompositionLinks<T extends AutoLinkComposition>(composition: T, catalog: MoySkladCatalog | undefined, excluded: readonly string[] = []): T {
  let changed = false
  const patch: { moySkladProductId?: string } = {}
  if (!composition.moySkladProductId) {
    const match = matchMoySkladSet({ name: composition.name, ...(composition.sourceName ? { sourceName: composition.sourceName } : {}) }, catalog, excluded)
    if (match.status === 'unique') {
      patch.moySkladProductId = match.candidates[0].id
      changed = true
    }
  }
  let itemsChanged = false
  const items = composition.items.map((item) => {
    if (item.moySkladProductId) return item
    const match = matchMoySkladItem(item, catalog, excluded)
    if (match.status !== 'unique') return item
    itemsChanged = true
    return { ...item, moySkladProductId: match.candidates[0].id }
  })
  if (!changed && !itemsChanged) return composition
  return { ...composition, ...patch, ...(itemsChanged ? { items } : {}) } as T
}

function mergeImportedComposition(composition: ImportedComposition, previous: ImportedComposition | undefined, importedAt: string, authoritativeLinks = false) {
  const items = composition.items.map(item => {
    const prior = previous?.items.find(entry => sourceCoffeeKey(entry) === exactCoffeeKey(item.country, item.coffeeName))
    const clean = withoutInventoryLot(item)
    return {
      ...clean, id: prior?.id ?? item.id,
      moySkladProductId: authoritativeLinks
        ? item.moySkladProductId
        : prior?.moySkladProductId ?? item.moySkladProductId,
    }
  })
  const moySkladProductId = authoritativeLinks
    ? composition.moySkladProductId
    : previous?.moySkladProductId ?? composition.moySkladProductId
  return {
    ...composition, id: previous?.id ?? composition.id, importedAt,
    moySkladProductId, enabled: previous?.enabled ?? composition.enabled,
    ...(previous?.sourceName ? { sourceName: composition.name } : {}),
    items,
  }
}

export async function saveImportedCompositions(connectionId: string, compositions: ImportedComposition[], sheetNames: string[], options: SaveOptions = {}) {
  if (!compositions.length) throw new Error('Импорт не содержит корректных составов; прежние данные сохранены')
  await db.transaction('rw', [db.sheetConnections, db.importedCompositions, db.warnings, db.settings], async () => {
    const current = await db.sheetConnections.get(connectionId)
    if (!unchangedConnection(current, options.expected)) throw new Error('Настройки таблицы изменились во время импорта. Повторите обновление')
    const connection = options.connection ?? current
    if (!connection) throw new Error('Сначала подключите таблицу')
    if (options.expected === null && await sourceAlreadyConfigured(connection)) {
      throw new Error('Источник настроен в другой вкладке. Повторите обновление')
    }
    const old = await db.importedCompositions.where('sheetConnectionId').equals(connectionId).toArray()
    for (const composition of compositions) {
      if (!composition.requiresMoySkladLinks) continue
      const sameIdentity = (item: ImportedComposition) => sameSheet(item, composition) && strictCoffeeName(item.sourceName ?? item.name) === strictCoffeeName(composition.name)
      if (compositions.filter(sameIdentity).length > 1 || (!options.replaceSource && old.filter(sameIdentity).length > 1)) {
        throw new Error(`Неоднозначный выпуск «${composition.name}». Уточните названия в источнике.`)
      }
    }
    const unused = new Set(old.map((composition) => composition.id))
    const importedAt = now()
    const merged = compositions.map((composition) => {
      const previous = options.replaceSource ? undefined : old.find((item) => unused.has(item.id) && sameSheet(item, composition) && strictCoffeeName(item.sourceName ?? item.name) === strictCoffeeName(composition.name))
      if (previous) unused.delete(previous.id)
      if (previous?.removed) return previous
      return mergeImportedComposition(composition, previous, importedAt, options.authoritativeLinks)
    })
    const settings = await db.settings.get('settings')
    const resolved = merged.map((composition) => composition.removed
      ? composition
      : autoPickCompositionLinks(composition, settings?.moySkladCatalog, settings?.moySkladExcludedProducts))
    const removed = old.filter((item) => (options.replaceSource || !item.removed) && unused.has(item.id) &&
      (!options.retainOtherSheets || compositions.some((composition) => sameSheet(item, composition))))
    await db.importedCompositions.bulkDelete(removed.map((item) => item.id))
    await db.importedCompositions.bulkPut(resolved)
    const removedIds = new Set(removed.map((item) => item.id))
    if (removedIds.size) {
      await db.warnings.where('type').equals('unmatched')
        .filter((warning) => Boolean(warning.compositionId && removedIds.has(warning.compositionId)) && !warning.read)
        .modify({ read: true })
    }
    const sheetKey = (selection: string) => selection.match(/::(-?\d+)$/)?.[1] ?? selection
    const selectedSheets = options.retainOtherSheets
      ? [...new Map([...(current?.selectedSheets ?? []), ...sheetNames].map(selection => [sheetKey(selection), selection])).values()]
      : sheetNames
    await db.sheetConnections.put({ ...connection, selectedSheets, lastSuccessAt: importedAt, lastSnapshotId: uid(), lastAttemptAt: importedAt, lastError: undefined })
    await syncMatchingWarnings(resolved.filter((item) => !item.removed))
  })
}

export async function saveCsvCompositions(connection: SheetConnection, expected: SheetConnection | null, selections: CsvImportSelection[]) {
  if (!connection?.id || connection.url !== localCsvName || !Array.isArray(selections) || !selections.length) {
    throw new Error('Откройте предпросмотр CSV заново')
  }
  if (selections.some(selection => !selection || !['add', 'update', 'skip'].includes(selection.action))) {
    throw new Error('Выберите действие для каждого набора')
  }
  const pending = selections.filter(selection => selection.action !== 'skip')
  const result = { added: 0, updated: 0, skipped: selections.length - pending.length }
  if (!pending.length) return result

  return db.transaction('rw', [db.sheetConnections, db.importedCompositions, db.warnings, db.settings], async () => {
    const current = await db.sheetConnections.get(connection.id)
    if (!unchangedConnection(current, expected) || (current && current.url !== localCsvName) || (!current && await sourceAlreadyConfigured(connection))) {
      throw new Error('Составы CSV изменились. Откройте предпросмотр заново')
    }
    const previous = await db.importedCompositions.where('sheetConnectionId').equals(connection.id).toArray()
    const importedAt = now()
    const appliedNames = new Set<string>()
    const newRows: ImportedComposition[] = []
    const updates: ImportedComposition[] = []
    for (const selection of pending) {
      const { composition } = selection
      if (!composition || composition.sheetConnectionId !== connection.id ||
          !['x16', 'x30'].includes(composition.kind) || composition.sheetName !== (composition.kind === 'x16' ? '×16' : '×30')) {
        throw new Error('Откройте предпросмотр CSV заново')
      }
      validateImportedComposition(composition.name, composition.kind, composition.items)
      const key = `${composition.kind}:${strictCoffeeName(composition.name)}`
      if (appliedNames.has(key)) throw new Error(`В CSV несколько наборов с названием «${composition.name}»`)
      appliedNames.add(key)
      const candidates = matchingCsvCompositions(composition, previous)
      if (selection.action === 'update') {
        const target = candidates.find(row => row.id === selection.targetId)
        if (!target) throw new Error(`Выберите существующий набор для обновления «${composition.name}»`)
        updates.push(mergeImportedComposition({
          ...composition, requiresMoySkladLinks: target.requiresMoySkladLinks || composition.requiresMoySkladLinks,
        }, target, importedAt, true))
      } else {
        if (candidates.length) throw new Error(`Набор «${composition.name}» уже импортирован из CSV. Обновите его или пропустите`)
        newRows.push(mergeImportedComposition({ ...composition, id: uid() }, undefined, importedAt, true))
      }
    }

    const settings = await db.settings.get('settings')
    const resolvedUpdates = updates.map((row) => autoPickCompositionLinks(row, settings?.moySkladCatalog, settings?.moySkladExcludedProducts))
    const resolvedNewRows = newRows.map((row) => autoPickCompositionLinks(row, settings?.moySkladCatalog, settings?.moySkladExcludedProducts))
    const applied = [...resolvedUpdates, ...resolvedNewRows]
    await db.importedCompositions.bulkAdd(resolvedNewRows)
    await db.importedCompositions.bulkPut(resolvedUpdates)
    await db.sheetConnections.put({
      ...connection, ...current,
      selectedSheets: [...new Set([...(current?.selectedSheets ?? []), ...applied.map(row => row.sheetName)])],
      lastSuccessAt: importedAt, lastSnapshotId: uid(), lastAttemptAt: importedAt, lastError: undefined,
    })
    await syncMatchingWarnings(applied)
    return { ...result, added: newRows.length, updated: updates.length }
  })
}

export async function recordSheetImportFailure(connection: SheetConnection, expected: SheetConnection | null, message: string) {
  await db.transaction('rw', [db.sheetConnections, db.warnings], async () => {
    const current = await db.sheetConnections.get(connection.id)
    if (!unchangedConnection(current, expected)) return
    const createdAt = now()
    if ((!current && !(await sourceAlreadyConfigured(connection))) || current?.url === connection.url) {
      await db.sheetConnections.put({ ...(current ?? connection), lastError: message, lastAttemptAt: createdAt })
    }
    const warning = `Google Sheets: ${message}`
    const exists = await db.warnings.where('type').equals('import').filter((item) => !item.read && item.message === warning).first()
    if (!exists) await db.warnings.add({ id: uid(), type: 'import', message: warning, read: false, createdAt })
  })
}
