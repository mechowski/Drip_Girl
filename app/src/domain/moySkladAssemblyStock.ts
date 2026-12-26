import { moySkladAppliedQuantity } from './moySkladPosting'
import { EXTERNAL_STOCK_PURPOSE } from './purposes'
import { MOYSKLAD_SOURCE_KINDS } from './moySkladSources'
import type { AppSettings, AssemblyReport, AssemblyTask, CoffeeLot, InventoryLot, ProductionEntry } from './types'

interface StockData {
  settings: AppSettings
  lots: CoffeeLot[]
  inventory: InventoryLot[]
  productionEntries: ProductionEntry[]
  assemblyTasks: AssemblyTask[]
  assemblyReports: AssemblyReport[]
}

export function moySkladStockScope(settings: AppSettings) {
  const sources = MOYSKLAD_SOURCE_KINDS
    // Пока новые категории смолов пусты, область снимка совпадает с прежней:
    // обновление приложения не делает уже сохранённый снимок устаревшим.
    .filter(category => !['smols', 'smolProducts'].includes(category)
      || Boolean(settings.moySkladSources?.[category]?.groups.length || settings.moySkladSources?.[category]?.storeIds.length))
    .map(category => {
      const source = settings.moySkladSources?.[category]
      return [source?.groups.map(group => [group.id, group.includeSubgroups]).sort() ?? [], source?.storeIds.slice().sort() ?? []]
    })
  return JSON.stringify([sources, Object.entries(settings.moySkladUnitsPerItem ?? {}).sort()])
}

export function moySkladStockSnapshotState(settings: AppSettings): 'ok' | 'stale' | 'missing' {
  const snapshot = settings.moySkladSkuSnapshot
  if (!snapshot) return 'missing'
  return snapshot.scope === moySkladStockScope(settings) ? 'ok' : 'stale'
}

export function isMoySkladSnapshotOverdue(fetchedAt: string, now = Date.now()) {
  return now - Date.parse(fetchedAt) >= 2 * 60 * 60 * 1000
}

export function assemblyStock(data: StockData) {
  const batches = data.inventory.filter(lot => !lot.moySkladSkuPool)
  const { moySkladSkuSnapshot: snapshot, moySkladCatalog: catalog, moySkladSources: sources } = data.settings
  if (!snapshot || snapshot.scope !== moySkladStockScope(data.settings)) return batches
  const warehouseCategories = (['drips', 'smols'] as const).filter(category => {
    const source = sources?.[category]
    return source?.groups.length && source.storeIds.length
  })

  const byBatch = new Map(data.inventory.map(lot => [lot.id, lot]))
  const lots = new Map(data.lots.map(lot => [lot.id, lot.moySkladProductId]))
  const tasks = new Map(data.assemblyTasks.map(task => [task.id, task]))
  const quantities = new Map(snapshot.rows.map(row => [row.id, row.quantity]))
  const movements = new Map<string, number>()
  const add = (id: string, quantity: number) => movements.set(id, (movements.get(id) ?? 0) + quantity)

  // Posted releases already exist in local batches and also appear in the warehouse snapshot.
  for (const entry of data.productionEntries) {
    const id = lots.get(entry.lotId)
    if (id && !entry.isDemo) add(id, -moySkladAppliedQuantity(entry))
  }
  for (const batch of batches) {
    const id = batch.moySkladProductId ?? lots.get(batch.sourceLotId)
    if (id && batch.moySkladKey && !batch.isDemo) add(id, -batch.quantity)
  }
  for (const report of data.assemblyReports) {
    const task = tasks.get(report.taskId)
    if (report.isDemo || task?.isDemo) continue
    const deducted = new Map<string, number>()
    for (const deduction of report.deductions) {
      const batch = byBatch.get(deduction.inventoryLotId)
      const id = batch?.moySkladProductId
      if (!id) continue
      deducted.set(id, (deducted.get(id) ?? 0) + deduction.quantity)
      if (batch.moySkladSkuPool) add(id, -deduction.quantity)
    }
    const applied = report.moySkladAppliedQuantity ?? 0
    for (const item of task?.compositionSnapshot ?? []) {
      const id = item.moySkladProductId
      if (!id || !applied) continue
      // An expected release is reconciled only once its actual deduction exists.
      const balance = deducted.get(id) ?? 0
      const quantity = Math.min(balance, item.quantityPerSet * applied)
      add(id, quantity)
      deducted.set(id, balance - quantity)
    }
  }

  for (const product of catalog?.products ?? []) {
    const physical = quantities.get(product.id)
    if (physical == null || !warehouseCategories.some(category => product.categories.includes(category))) continue
    const id = `moysklad-sku:${product.id}`
    const old = byBatch.get(id)
    const quantity = Math.max(0, physical + (movements.get(product.id) ?? 0))
    if (quantity === 0 && !old) continue
    batches.push({
      id, sourceLotId: id, productionTaskId: 'moysklad',
      moySkladProductId: product.id, moySkladSkuPool: true, shared: true,
      country: 'МойСклад', coffeeName: product.name, formatId: 'drip', purpose: EXTERNAL_STOCK_PURPOSE,
      quantity, reserved: old?.reserved ?? 0, manufacturedAt: old?.manufacturedAt ?? snapshot.fetchedAt,
      createdAt: old?.createdAt ?? snapshot.fetchedAt, inBU: false,
    })
  }
  return batches
}
