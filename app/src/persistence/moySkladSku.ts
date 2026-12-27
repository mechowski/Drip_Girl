import { z } from 'zod'
import { hasAdminSession } from '@/domain/adminSession'
import { formatNumber, nowIso, uid } from '@/domain/calculations'
import { assemblyStock, moySkladStockScope, stockConflicts } from '@/domain/moySkladAssemblyStock'
import { moySkladAppliedQuantity, moySkladPostedQuantity } from '@/domain/moySkladPosting'
import type { AppSettings, AssemblyTask, MoySkladSkuSnapshot } from '@/domain/types'
import { db } from './db'
import { moySkladSkuSnapshotSchema } from './backupSchema'
import { readAppSnapshot } from './snapshot'

type Snapshot = Awaited<ReturnType<typeof readAppSnapshot>>
type Movement = { productId: string; factor: number }
export class MoySkladSnapshotRejected extends Error {}

function assemblyMovements(task: AssemblyTask | undefined): Movement[] {
  if (!task?.moySkladProductId || task.compositionSnapshot.some(item => !item.moySkladProductId)) return []
  return [
    { productId: task.moySkladProductId, factor: 1 },
    ...task.compositionSnapshot.map(item => ({ productId: item.moySkladProductId!, factor: -item.quantityPerSet })),
  ]
}

export async function markMoySkladAssembly(reportId: string, quantity: number, link = '') {
  if (!hasAdminSession()) throw new Error('Отметку может изменить только администратор')
  const href = link.trim()
  if (href && !z.httpUrl().safeParse(href).success) throw new Error('Укажите ссылку с http:// или https://')
  await db.transaction('rw', db.assemblyReports, db.assemblyTasks, db.auditEvents, async () => {
    const report = await db.assemblyReports.get(reportId)
    if (!report || report.isDemo || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > report.quantity) {
      throw new Error('Укажите проведённое число наборов от 0 до факта сборки')
    }
    const changed = quantity !== (report.moySkladPostedQuantity ?? 0)
    if (!changed && href === (report.moySkladLink ?? '')) return
    if (changed && !assemblyMovements(await db.assemblyTasks.get(report.taskId)).length) {
      throw new Error('В задании должны быть привязаны набор и все его дрипы')
    }
    const at = nowIso()
    await db.assemblyReports.update(reportId, {
      moySkladPostedQuantity: quantity, moySkladPostedAt: changed ? at : report.moySkladPostedAt, moySkladLink: href || undefined,
    })
    await db.auditEvents.add({ id: uid(), action: 'update', entityType: 'assembly', entityId: reportId,
      description: changed ? `Проведено в МоемСкладе: ${quantity} из ${report.quantity} наб.` : 'Обновлена ссылка на техоперацию МоегоСклада', createdAt: at })
  })
}

export { moySkladStockScope } from '@/domain/moySkladAssemblyStock'

export async function acceptMoySkladSkuSnapshot(input: MoySkladSkuSnapshot, previousSettings: AppSettings) {
  const snapshot = moySkladSkuSnapshotSchema.parse(input)
  const quantities = new Map(snapshot.rows.map(row => [row.id, row.quantity]))
  if (quantities.size !== snapshot.rows.length || snapshot.startedAt > snapshot.fetchedAt) throw new Error('Некорректный снимок остатков')
  await db.transaction('rw', db.tables, async () => {
    const data = await readAppSnapshot()
    const scope = moySkladStockScope(data.settings)
    if (moySkladStockScope(previousSettings) !== scope) throw new MoySkladSnapshotRejected('Источники или коэффициенты изменились. Обновите остатки ещё раз.')
    if (data.settings.moySkladSkuSnapshot && snapshot.startedAt <= data.settings.moySkladSkuSnapshot.startedAt) return
    const lots = new Map(data.lots.map(row => [row.id, row]))
    const tasks = new Map(data.assemblyTasks.map(row => [row.id, row]))
    const covers = (ids: string[]) => ids.every(id => quantities.get(id) != null)
    for (const entry of data.productionEntries) {
      const productId = lots.get(entry.lotId)?.moySkladProductId
      if (!productId || entry.isDemo || !entry.moySkladPostedAt || entry.moySkladPostedAt >= snapshot.startedAt) continue
      const marked = moySkladPostedQuantity(entry)
      if (marked === moySkladAppliedQuantity(entry)) continue
      if (!covers([productId])) throw new MoySkladSnapshotRejected('Снимок не покрывает отмеченный выпуск дрипов')
      const applied = { moySkladAppliedQuantity: marked, moySkladApplied: marked === entry.quantity }
      await db.productionEntries.update(entry.id, applied)
      Object.assign(entry, applied)
    }
    for (const report of data.assemblyReports) {
      if (report.isDemo || !report.moySkladPostedAt || report.moySkladPostedAt >= snapshot.startedAt) continue
      const marked = report.moySkladPostedQuantity ?? 0
      if (marked === (report.moySkladAppliedQuantity ?? 0)) continue
      const moves = assemblyMovements(tasks.get(report.taskId))
      if (!moves.length || !covers(moves.map(row => row.productId))) throw new MoySkladSnapshotRejected('Снимок не покрывает готовый набор и все его дрипы')
      await db.assemblyReports.update(report.id, { moySkladAppliedQuantity: marked })
      report.moySkladAppliedQuantity = marked
    }
    const settings = { ...data.settings, moySkladSkuSnapshot: { ...snapshot, scope }, updatedAt: nowIso() }
    const previousPools = data.inventory.filter(lot => lot.moySkladSkuPool)
    if (previousPools.length) {
      const conflicts = stockConflicts({ ...data, settings })
      const next = new Map(assemblyStock({ ...data, settings }, conflicts).filter(lot => lot.moySkladSkuPool).map(lot => [lot.id, lot]))
      const deficits = previousPools.flatMap(lot => {
        if (conflicts.has(lot.moySkladProductId ?? '')) return []
        const quantity = next.get(lot.id)?.quantity ?? 0
        return quantity < lot.reserved
          ? [`${lot.coffeeName}: остаток ${formatNumber(quantity)} шт. меньше резерва ${formatNumber(lot.reserved)} шт.`]
          : []
      })
      if (deficits.length) throw new MoySkladSnapshotRejected(`Снимок МоегоСклада не покрывает активный резерв сборки: ${deficits.join('; ')}`)
      for (const lot of previousPools) {
        if (conflicts.has(lot.moySkladProductId ?? '')) continue
        const quantity = next.get(lot.id)?.quantity ?? 0
        if (quantity !== lot.quantity) await db.inventory.update(lot.id, { quantity })
      }
    }
    await db.settings.put(settings)
  })
}

export function moySkladSkuReport(data: Snapshot, observed?: MoySkladSkuSnapshot) {
  const lots = new Map(data.lots.map(row => [row.id, row]))
  const tasks = new Map(data.assemblyTasks.map(row => [row.id, row]))
  const snapshot = data.settings.moySkladSkuSnapshot
  const scope = moySkladStockScope(data.settings)
  const physical = new Map(snapshot?.rows.map(row => [row.id, row]))
  const observedStock = new Map(observed?.rows.map(row => [row.id, row]))
  const local = new Map<string, number>()
  const localPhysical = new Map<string, number>()
  const assembled = new Map<string, number>()
  const reserved = new Map<string, number>()
  const add = (counts: Map<string, number>, id: string, value: number) => counts.set(id, (counts.get(id) ?? 0) + value)
  const releases = data.productionEntries.flatMap(entry => {
    const productId = lots.get(entry.lotId)?.moySkladProductId
    if (!productId || entry.isDemo) return []
    add(local, productId, entry.quantity - moySkladAppliedQuantity(entry))
    return [{ productId, entry }]
  })
  const assemblies = data.assemblyReports.flatMap(report => {
    const task = tasks.get(report.taskId)
    if (report.isDemo || task?.isDemo) return []
    if (task?.moySkladProductId) add(assembled, task.moySkladProductId, report.quantity)
    const movements = assemblyMovements(task)
    for (const move of movements) add(local, move.productId, move.factor * (report.quantity - (report.moySkladAppliedQuantity ?? 0)))
    return movements.length ? [{ productId: task!.moySkladProductId!, report }] : []
  })
  for (const lot of data.inventory) {
    if (lot.isDemo) continue
    const lotProductId = lots.get(lot.sourceLotId)?.moySkladProductId
    const productId = lot.moySkladProductId ?? lotProductId
    if (productId && !lot.moySkladSkuPool) add(localPhysical, productId, lot.quantity)
    if (productId) add(reserved, productId, lot.reserved)
  }
  // Manual stock movements have no technical operation to mark and stay local.
  const batches = new Map(data.inventory.map(row => [row.id, row]))
  const corrections = new Set(data.adjustments.filter(row => row.entityType === 'production').map(row => row.entityId + '/' + row.createdAt))
  for (const operation of data.inventoryTransactions) {
    if (operation.isDemo || operation.reportId || !['adjust', 'writeoff'].includes(operation.type) || operation.author === 'МойСклад') continue
    const batch = batches.get(operation.inventoryLotId)
    if (batch?.productionEntryId && corrections.has(batch.productionEntryId + '/' + operation.createdAt)) continue
    const productId = batch && lots.get(batch.sourceLotId)?.moySkladProductId
    if (productId && !batch.isDemo) add(local, productId, operation.quantity)
  }
  const rows = (data.settings.moySkladCatalog?.products ?? []).filter(row => row.active || local.has(row.id) ||
    localPhysical.has(row.id) || assembled.has(row.id)).map(product => {
    const accepted = physical.get(product.id)
    const seen = observedStock.get(product.id)
    const quantity = accepted?.quantity ?? null
    const adjustment = local.get(product.id) ?? 0
    const reserve = reserved.get(product.id) ?? 0
    return { ...product, physical: quantity, local: adjustment, reserved: reserve,
      localPhysical: localPhysical.get(product.id) ?? null, assembled: assembled.get(product.id) ?? null,
      stores: accepted?.stores, storesUnit: accepted?.unit, observedStores: seen?.stores, observedUnit: seen?.unit,
      total: quantity === null ? null : quantity + adjustment, available: quantity === null ? null : quantity + adjustment - reserve }
  })
  return {
    rows, snapshotAt: snapshot?.fetchedAt, observedAt: observed?.fetchedAt,
    staleSnapshot: Boolean(snapshot && snapshot.scope !== scope),
    staleObserved: Boolean(observed?.scope && observed.scope !== scope), releases, assemblies,
    unlinkedReleases: data.productionEntries.filter(row => !row.isDemo && !lots.get(row.lotId)?.moySkladProductId).length,
    unlinkedAssemblies: data.assemblyReports.filter(row => !row.isDemo && !tasks.get(row.taskId)?.isDemo &&
      !assemblyMovements(tasks.get(row.taskId)).length).length,
  }
}

export type MoySkladSkuReport = ReturnType<typeof moySkladSkuReport>
