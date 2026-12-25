import { moySkladStockSnapshotState } from './moySkladAssemblyStock'
import { moySkladPostedQuantity } from './moySkladPosting'
import { MOYSKLAD_SOURCE_LABELS } from './moySkladSources'
import type {
  AppSettings, AssemblyReport, AssemblyTask, CoffeeLot, MoySkladProduct, MoySkladSourceKind, ProductionEntry,
} from './types'

export interface MoySkladStockData {
  settings: AppSettings
  lots: readonly CoffeeLot[]
  productionEntries: readonly ProductionEntry[]
  assemblyTasks: readonly AssemblyTask[]
  assemblyReports: readonly AssemblyReport[]
}

export interface MoySkladStoreAvailability {
  storeId: string
  name: string
  quantity: number | null
}

export type MoySkladAdditionRole = 'release' | 'set' | 'part'

// Одна строка — вклад одной операции в добавку товара. Для набора это плюс,
// для его дрипов — минус: локальная сборка уже израсходовала эти дрипы.
export interface MoySkladStockAddition {
  id: string
  kind: 'release' | 'assembly'
  role: MoySkladAdditionRole
  productId: string
  quantity: number
  postedQuantity: number
  effect: number
  createdAt: string
}

export interface UnlinkedMoySkladStockOperation {
  id: string
  kind: 'release' | 'assembly'
  title: string
  quantity: number
  reason: string
}

export interface MoySkladStockProductAvailability {
  productId: string
  selectedStoreIds: string[]
  stores: MoySkladStoreAvailability[]
  knownTotal: number
  selectedTotal: number | null
  missingStoreIds: string[]
  missingStoreNames: string[]
  incomplete: boolean
  incompleteReasons: string[]
  localAddition: number
  additions: MoySkladStockAddition[]
  total: number | null
  snapshotAt: string | null
  snapshotState: 'ok' | 'stale' | 'missing'
}

export interface MoySkladStockAvailability {
  products: Map<string, MoySkladStockProductAvailability>
  unlinked: UnlinkedMoySkladStockOperation[]
  snapshotAt: string | null
  snapshotState: 'ok' | 'stale' | 'missing'
}

// Новые снимки хранят проведённое количество явно. Старые записи могли иметь
// только дату проведения; тогда проведённым считается весь факт операции.
export function moySkladAssemblyPostedQuantity(report: AssemblyReport): number {
  return report.moySkladPostedQuantity ?? (report.moySkladPostedAt ? report.quantity : 0)
}

const clampPosted = (quantity: number, posted: number) => Math.min(quantity, Math.max(0, posted))

function storeLabel(id: string, name?: string) {
  return name || `Склад ${id}`
}

function sourceStoreIds(settings: AppSettings, categories: readonly MoySkladSourceKind[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const category of categories) {
    for (const id of settings.moySkladSources?.[category]?.storeIds ?? []) {
      if (seen.has(id)) continue
      seen.add(id)
      result.push(id)
    }
  }
  return result
}

/**
 * Общий остаток товара МойСклад для «Дриповщицы»:
 * выбранные для категории товара склады одного принятого снимка плюс добавка
 * по выпускам и отчётам сборки, ещё не отмеченным как проведённые.
 *
 * Функция ничего не записывает и не обращается к серверу. Остаток не складывается
 * с общим количеством строки снимка: используются только поскладские значения
 * выбранных складов. Неполный набор данных явно помечается incomplete.
 */
export function moySkladStockAvailability(data: MoySkladStockData): MoySkladStockAvailability {
  const { settings } = data
  const snapshot = settings.moySkladSkuSnapshot
  const snapshotState = moySkladStockSnapshotState(settings)
  const catalog = new Map<string, MoySkladProduct>((settings.moySkladCatalog?.products ?? []).map(product => [product.id, product]))
  const lotsById = new Map(data.lots.map(lot => [lot.id, lot]))
  const tasksById = new Map(data.assemblyTasks.map(task => [task.id, task]))
  const additionsByProduct = new Map<string, MoySkladStockAddition[]>()
  const unlinked: UnlinkedMoySkladStockOperation[] = []
  const ids = new Set<string>(catalog.keys())
  for (const row of snapshot?.rows ?? []) ids.add(row.id)

  const addAddition = (addition: MoySkladStockAddition) => {
    const list = additionsByProduct.get(addition.productId)
    if (list) list.push(addition)
    else additionsByProduct.set(addition.productId, [addition])
  }

  // Выпуск дрипов и СМОЛ. Учитываем текущее количество после коррекций:
  // одна запись выпуска — один вклад, независимо от числа исправлений.
  for (const entry of data.productionEntries) {
    if (entry.isDemo || entry.quantity <= 0) continue
    const lot = lotsById.get(entry.lotId)
    if (!lot) {
      unlinked.push({ id: entry.id, kind: 'release', title: 'Выпуск без партии', quantity: entry.quantity,
        reason: 'Производственная партия выпуска не найдена' })
      continue
    }
    const productId = lot.moySkladProductId
    if (!productId) {
      unlinked.push({ id: entry.id, kind: 'release', title: lot.name, quantity: entry.quantity,
        reason: 'Лот выпуска не привязан к товару МойСклад' })
      continue
    }
    ids.add(productId)
    const posted = clampPosted(entry.quantity, moySkladPostedQuantity(entry))
    const effect = entry.quantity - posted
    if (!effect) continue
    addAddition({
      id: entry.id, kind: 'release', role: 'release', productId,
      quantity: entry.quantity, postedQuantity: posted, effect, createdAt: entry.createdAt,
    })
  }

  // Сборка. Товар набора и все его дрипы обязательны: без полной привязки
  // операция не раскладывается по товарам и попадает в отдельный список проблем.
  // Отменённая коррекцией операция приходит с quantity 0 и вклада не даёт.
  for (const report of data.assemblyReports) {
    if (report.isDemo) continue
    const task = tasksById.get(report.taskId)
    if (!task) {
      if (report.quantity > 0) unlinked.push({ id: report.id, kind: 'assembly', title: 'Сборка без задания', quantity: report.quantity,
        reason: 'Задание сборки для отчёта не найдено' })
      continue
    }
    if (task.isDemo || report.quantity <= 0) continue
    const missing: string[] = []
    if (!task.moySkladProductId) missing.push('не выбран товар готового набора')
    if (task.compositionSnapshot.some(item => !item.moySkladProductId)) missing.push('не все дрипы привязаны к товарам МойСклад')
    if (missing.length) {
      unlinked.push({ id: report.id, kind: 'assembly', title: task.name, quantity: report.quantity,
        reason: `Сборка не учтена: ${missing.join('; ')}` })
      continue
    }
    const posted = clampPosted(report.quantity, moySkladAssemblyPostedQuantity(report))
    const unreconciled = report.quantity - posted
    if (!unreconciled) continue

    const setProductId = task.moySkladProductId!
    const partEffects = new Map<string, number>()
    for (const item of task.compositionSnapshot) {
      const productId = item.moySkladProductId!
      partEffects.set(productId, (partEffects.get(productId) ?? 0) - item.quantityPerSet * unreconciled)
    }
    ids.add(setProductId)
    for (const productId of partEffects.keys()) ids.add(productId)
    addAddition({
      id: report.id, kind: 'assembly', role: 'set', productId: setProductId,
      quantity: report.quantity, postedQuantity: posted, effect: unreconciled, createdAt: report.createdAt,
    })
    for (const [productId, effect] of partEffects) {
      if (!effect) continue
      addAddition({
        id: report.id, kind: 'assembly', role: 'part', productId,
        quantity: report.quantity, postedQuantity: posted, effect, createdAt: report.createdAt,
      })
    }
  }

  const snapshotRows = new Map((snapshot?.rows ?? []).map(row => [row.id, row]))
  const storeNames = new Map<string, string>()
  for (const row of snapshot?.rows ?? []) {
    for (const store of row.stores ?? []) {
      if (store.name) storeNames.set(store.storeId, store.name)
    }
  }

  const products = new Map<string, MoySkladStockProductAvailability>()
  for (const productId of ids) {
    const product = catalog.get(productId)
    const categories = product?.categories ?? []
    const selectedStoreIds = sourceStoreIds(settings, categories)
    const additions = additionsByProduct.get(productId) ?? []
    const localAddition = additions.reduce((sum, addition) => sum + addition.effect, 0)
    const incompleteReasons: string[] = []

    if (snapshotState === 'missing') incompleteReasons.push('Снимок остатков МойСклад ещё не загружен.')
    if (snapshotState === 'stale') incompleteReasons.push('Снимок остатков устарел: изменились источники или коэффициенты.')
    if (!selectedStoreIds.length) {
      incompleteReasons.push(categories.length
        ? `Для категорий «${categories.map(category => MOYSKLAD_SOURCE_LABELS[category]).join(', ')}» не выбраны склады МойСклад.`
        : 'Для товара не выбраны категории и склады МойСклад.')
    }

    const stores: MoySkladStoreAvailability[] = []
    const missingStoreIds: string[] = []
    const missingStoreNames: string[] = []
    let knownTotal = 0
    const row = snapshotRows.get(productId)
    const hasSnapshotRow = Boolean(row)

    if (row && row.stores === undefined) {
      incompleteReasons.push('В снимке нет разбивки остатков по складам.')
    }
    if (!row && selectedStoreIds.length) {
      incompleteReasons.push('Нет данных снимка по товару и его выбранным складам.')
    }

    if (selectedStoreIds.length) {
      const grouped = new Map<string, { name: string; quantities: Array<number | null> }>()
      for (const store of row?.stores ?? []) {
        const existing = grouped.get(store.storeId)
        if (existing) {
          existing.quantities.push(store.quantity)
          if (!existing.name && store.name) existing.name = store.name
        } else {
          grouped.set(store.storeId, { name: store.name, quantities: [store.quantity] })
        }
      }
      for (const storeId of selectedStoreIds) {
        const group = grouped.get(storeId)
        const name = storeLabel(storeId, group?.name || storeNames.get(storeId))
        let quantity: number | null = null
        let missing = !group
        if (group) {
          const first = group.quantities[0]
          const conflict = group.quantities.some(value => value !== first)
          if (conflict) {
            incompleteReasons.push(`Склад «${name}» указан в снимке несколько раз с разными остатками.`)
            missing = true
          } else if (first === null) {
            missing = true
          } else {
            quantity = first
            knownTotal += first
          }
        }
        stores.push({ storeId, name, quantity })
        if (missing) {
          missingStoreIds.push(storeId)
          missingStoreNames.push(name)
        }
      }
    }

    const selectedTotal = snapshotState === 'ok' && selectedStoreIds.length > 0 && missingStoreIds.length === 0
      ? knownTotal : null
    if (hasSnapshotRow && selectedStoreIds.length > 0 && missingStoreIds.length > 0 && snapshotState === 'ok') {
      const names = missingStoreNames.join(', ')
      const message = `Нет данных по выбранным складам: ${names}.`
      if (!incompleteReasons.includes(message)) incompleteReasons.push(message)
    }
    if (snapshotState === 'ok' && selectedStoreIds.length > 0) {
      for (const name of missingStoreNames) {
        const part = `складу «${name}»`
        if (!incompleteReasons.some(reason => reason.includes(part))) {
          incompleteReasons.push(`Нет данных по ${part}.`)
        }
      }
    }

    products.set(productId, {
      productId, selectedStoreIds, stores, knownTotal, selectedTotal,
      missingStoreIds, missingStoreNames, incomplete: selectedTotal === null,
      incompleteReasons: [...new Set(incompleteReasons)],
      localAddition, additions, total: selectedTotal === null ? null : selectedTotal + localAddition,
      snapshotAt: snapshot?.fetchedAt ?? null, snapshotState,
    })
  }

  return { products, unlinked, snapshotAt: snapshot?.fetchedAt ?? null, snapshotState }
}
