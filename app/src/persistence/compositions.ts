import { coffeeKey, exactCoffeeKey, matchComposition, strictCoffeeName, uid } from '@/domain/calculations'
import { localCsvName, matchingCsvCompositions, moySkladSetName, resolveCoffeeAlias, singleLotSetName, validateImportedComposition, validateManualComposition, type CsvImportSelection } from '@/domain/compositions'
import type { CoffeeAlias, CompositionItem, ImportedComposition, InventoryLot, ManualComposition, SheetConnection } from '@/domain/types'
import { db } from './db'

const now = () => new Date().toISOString()
const missingSet = 'Выберите готовый набор в МоёмСкладе'

async function manualFields(name: string, kind: ManualComposition['kind'], items: CompositionItem[], catalogName?: string, isDemo = false) {
  const ingredients = await Promise.all(items.map(async (item) => {
    const lot = item.inventoryLotId ? await db.lots.get(item.inventoryLotId) : undefined
    if (lot) return { ...item, country: lot.country, coffeeName: lot.name, moySkladProductId: lot.moySkladProductId ?? item.moySkladProductId }
    return item
  }))
  const title = catalogName ?? (isDemo ? singleLotSetName(kind, ingredients[0]) : undefined) ?? name.trim()
  validateManualComposition(title, kind, ingredients)
  return { name: title, kind, items: ingredients }
}

// Название ручного состава не приходит из формы: оно вычисляется из выбранного
// готового набора МоегоСклада. Без товара (кроме демо-составов) сохранить нельзя.
export async function addManualComposition(kind: ManualComposition['kind'], items: CompositionItem[], productOrDemo: boolean | string = false) {
  const isDemo = productOrDemo === true
  const productId = typeof productOrDemo === 'string' ? productOrDemo : undefined
  await db.transaction('rw', db.lots, db.manualCompositions, db.settings, async () => {
    if (!isDemo && !productId) throw new Error(missingSet)
    const product = productId ? await requireMoySkladProduct(productId, 'sets') : undefined
    const fields = await manualFields('', kind, items, product?.name, isDemo)
    await db.manualCompositions.add({ ...fields, id: uid(), enabled: true, createdAt: now(), isDemo,
      ...(productId && { moySkladProductId: productId }) })
  })
}

export async function updateManualComposition(id: string, kind: ManualComposition['kind'], items: CompositionItem[]) {
  await db.transaction('rw', db.lots, db.manualCompositions, db.settings, async () => {
    const current = await db.manualCompositions.get(id)
    if (!current) throw new Error('Состав не найден')
    const settings = await db.settings.get('settings')
    const catalogName = moySkladSetName(current, settings?.moySkladCatalog)
    // Старый состав без привязки сохраняет прежнее имя как временное отображение.
    const fields = await manualFields(current.name, kind, items, catalogName, current.isDemo)
    await db.manualCompositions.update(id, fields)
  })
}

export async function updateImportedComposition(id: string, items: CompositionItem[]) {
  await db.transaction('rw', [db.importedCompositions, db.warnings, db.inventory], async () => {
    const composition = await db.importedCompositions.get(id)
    if (!composition || composition.removed) throw new Error('Состав не найден')
    const title = composition.name
    validateImportedComposition(title, composition.kind, items)
    const updated = { ...composition, sourceName: composition.sourceName ?? composition.name, name: title, items }
    await db.importedCompositions.put(updated)
    await syncMatchingWarnings([updated], await db.inventory.toArray())
  })
}

async function requireMoySkladProduct(productId: string, category: 'sets' | 'drips') {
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
    const patch: { name?: string; moySkladProductId?: string } = {}
    if (task.name !== name) patch.name = name
    // Заполняем только отсутствующую привязку: смена товара у задания требует пересчёта плана.
    if (productId !== undefined && task.moySkladProductId === undefined) patch.moySkladProductId = productId
    if (Object.keys(patch).length) await db.assemblyTasks.update(task.id, patch)
  }
}

export async function linkMoySkladComposition(id: string, productId: string, itemId?: string) {
  await db.transaction('rw', [db.importedCompositions, db.manualCompositions, db.settings, db.assemblyTasks], async () => {
    const composition = await db.importedCompositions.get(id)
    if (!composition && !itemId) {
      const manual = await db.manualCompositions.get(id)
      if (manual) {
        const product = await requireMoySkladProduct(productId, 'sets')
        await db.manualCompositions.update(id, { moySkladProductId: productId, name: product.name })
        await syncCompositionTaskName(id, product.name, productId)
        return
      }
    }
    if (!composition || composition.removed) throw new Error('Состав не найден')
    const product = await requireMoySkladProduct(productId, itemId ? 'drips' : 'sets')
    if (itemId && !composition.items.some(row => row.id === itemId)) throw new Error('Компонент состава не найден')
    await db.importedCompositions.update(id, itemId ? {
      items: composition.items.map(row => row.id === itemId ? { ...row, moySkladProductId: productId } : row),
    } : { moySkladProductId: productId })
    if (!itemId) await syncCompositionTaskName(id, product.name, productId)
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

async function syncMatchingWarnings(compositions: ImportedComposition[], inventory: InventoryLot[]) {
  const warnings = await db.warnings.where('type').equals('unmatched').toArray()
  for (const composition of compositions) {
    const messages = new Set(matchComposition(composition.items, inventory)
      .filter((match) => match.ambiguous || (!match.matched && !match.item.inventoryLotId))
      .map(({ item }) => `«${composition.name}»: сопоставьте ${item.country} / ${item.coffeeName}`))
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

function mergeImportedComposition(composition: ImportedComposition, previous: ImportedComposition | undefined, aliases: CoffeeAlias[], importedAt: string) {
  const items = composition.items.map(item => {
    const prior = previous?.items.find(entry => exactCoffeeKey(entry.country, entry.coffeeName) === exactCoffeeKey(item.country, item.coffeeName))
    return {
      ...item, id: prior?.id ?? item.id,
      moySkladProductId: prior?.moySkladProductId ?? item.moySkladProductId,
      inventoryLotId: resolveCoffeeAlias(item, aliases) ?? item.inventoryLotId,
    }
  })
  return {
    ...composition, id: previous?.id ?? composition.id, importedAt,
    moySkladProductId: previous?.moySkladProductId ?? composition.moySkladProductId, enabled: previous?.enabled ?? composition.enabled,
    ...(previous?.sourceName ? { sourceName: composition.name, name: previous.name, items: previous.items } : { items }),
  }
}

export async function saveImportedCompositions(connectionId: string, compositions: ImportedComposition[], sheetNames: string[], options: SaveOptions = {}) {
  if (!compositions.length) throw new Error('Импорт не содержит корректных составов; прежние данные сохранены')
  await db.transaction('rw', [db.sheetConnections, db.importedCompositions, db.aliases, db.inventory, db.warnings], async () => {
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
    const aliases = await db.aliases.toArray()
    const unused = new Set(old.map((composition) => composition.id))
    const importedAt = now()
    const merged = compositions.map((composition) => {
      const previous = options.replaceSource ? undefined : old.find((item) => unused.has(item.id) && sameSheet(item, composition) && strictCoffeeName(item.sourceName ?? item.name) === strictCoffeeName(composition.name))
      if (previous) unused.delete(previous.id)
      if (previous?.removed) return previous
      return mergeImportedComposition(composition, previous, aliases, importedAt)
    })
    const removed = old.filter((item) => unused.has(item.id) && (!options.retainOtherSheets || compositions.some((composition) => sameSheet(item, composition))))
    await db.importedCompositions.bulkDelete(removed.map((item) => item.id))
    await db.importedCompositions.bulkPut(merged)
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
    await syncMatchingWarnings(merged.filter((item) => !item.removed), await db.inventory.toArray())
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

  return db.transaction('rw', [db.sheetConnections, db.importedCompositions, db.aliases, db.inventory, db.warnings], async () => {
    const current = await db.sheetConnections.get(connection.id)
    if (!unchangedConnection(current, expected) || (current && current.url !== localCsvName) || (!current && await sourceAlreadyConfigured(connection))) {
      throw new Error('Составы CSV изменились. Откройте предпросмотр заново')
    }
    const previous = await db.importedCompositions.where('sheetConnectionId').equals(connection.id).toArray()
    const aliases = await db.aliases.toArray()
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
        }, target, aliases, importedAt))
      } else {
        if (candidates.length) throw new Error(`Набор «${composition.name}» уже импортирован из CSV. Обновите его или пропустите`)
        newRows.push(mergeImportedComposition({ ...composition, id: uid() }, undefined, aliases, importedAt))
      }
    }

    const applied = [...updates, ...newRows]
    await db.importedCompositions.bulkAdd(newRows)
    await db.importedCompositions.bulkPut(updates)
    await db.sheetConnections.put({
      ...connection, ...current,
      selectedSheets: [...new Set([...(current?.selectedSheets ?? []), ...applied.map(row => row.sheetName)])],
      lastSuccessAt: importedAt, lastSnapshotId: uid(), lastAttemptAt: importedAt, lastError: undefined,
    })
    await syncMatchingWarnings(applied, await db.inventory.toArray())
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

export async function saveAlias(importedCountry: string, importedName: string, sourceLotId: string) {
  if (!importedCountry.trim() || !importedName.trim()) throw new Error('Укажите страну и название импортированного лота')
  await db.transaction('rw', [db.aliases, db.lots, db.importedCompositions, db.inventory, db.warnings], async () => {
    if (!(await db.lots.get(sourceLotId))) throw new Error('Стоковый лот не найден')
    const aliases = await db.aliases.toArray()
    const exact = exactCoffeeKey(importedCountry, importedName)
    const existing = aliases.filter((alias) => exactCoffeeKey(alias.importedCountry, alias.importedName) === exact)
    const alias = { id: existing[0]?.id ?? uid(), importedCountry, importedName, inventoryLotId: sourceLotId, createdAt: existing[0]?.createdAt ?? now() }
    await db.aliases.put(alias)
    await db.aliases.bulkDelete(existing.slice(1).map((item) => item.id))
    const updatedAliases = [...aliases.filter((item) => !existing.some(({ id }) => id === item.id)), alias]
    const folded = coffeeKey(importedCountry, importedName)
    const changed = (await db.importedCompositions.toArray()).filter((composition) => !composition.removed && composition.items.some((item) => coffeeKey(item.country, item.coffeeName) === folded))
      .map((composition) => ({ ...composition, items: composition.items.map((item) => {
        if (coffeeKey(item.country, item.coffeeName) !== folded || (composition.sourceName && item.inventoryLotId)) return item
        return { ...item, inventoryLotId: resolveCoffeeAlias(item, updatedAliases) }
      }) }))
    await db.importedCompositions.bulkPut(changed)
    await syncMatchingWarnings(changed, await db.inventory.toArray())
  })
}
