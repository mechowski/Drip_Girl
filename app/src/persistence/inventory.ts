import { db } from './db'
import { available, isPrivateLabel, purposesForFormat, uid } from '@/domain/calculations'
import { type AppSettings, type InventoryLot } from '@/domain/types'
import { purposeLabeler } from '@/domain/purposes'
import { allTables, audit, warn, getSettings } from './repositoryShared'

export async function adjustInventory(inventoryLotId: string, newQuantity: number, reason: string, comment = '', expectedQuantity?: number, operation: 'adjust' | 'writeoff' = 'adjust') {
  if (!Number.isSafeInteger(newQuantity) || newQuantity < 0 || !reason.trim()) throw new Error('Укажите неотрицательное целое количество и причину')
  await db.transaction('rw', allTables(), async () => {
    const lot = await db.inventory.get(inventoryLotId)
    if (!lot || lot.moySkladSkuPool) throw new Error('Позиция локального стока не найдена')
    if (expectedQuantity !== undefined && lot.quantity !== expectedQuantity) throw new Error('Остаток изменился. Проверьте текущее количество перед корректировкой')
    if (newQuantity < lot.reserved) throw new Error('Количество меньше активного резерва')
    if (newQuantity === lot.quantity) throw new Error('Количество не изменилось')
    if (operation === 'writeoff' && newQuantity > lot.quantity) throw new Error('При списании количество должно уменьшаться')
    await db.inventory.update(inventoryLotId, { quantity: newQuantity })
    await db.inventoryTransactions.add({ id: uid(), inventoryLotId, type: operation, quantity: newQuantity - lot.quantity, previousQuantity: lot.quantity, newQuantity, reason, comment, author: 'Администратор', createdAt: new Date().toISOString(), isDemo: lot.isDemo })
    await db.adjustments.add({ id: uid(), entityType: 'inventory', entityId: inventoryLotId, previousValue: lot.quantity, newValue: newQuantity, reason, comment, createdAt: new Date().toISOString(), isDemo: lot.isDemo })
    await warn('adjustment', `${lot.country} / ${lot.coffeeName}: остаток изменён с ${lot.quantity} до ${newQuantity}`, { lotId: lot.sourceLotId }, lot.isDemo)
    await audit(operation, 'inventory', inventoryLotId, `Корректировка: ${lot.quantity} → ${newQuantity}`, lot.isDemo)
  })
}

export async function reassignInventory(inventoryLotId: string, purpose: string, quantity: number) {
  if (!purpose.trim() || !Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Укажите назначение и положительное количество')
  await db.transaction('rw', allTables(), async () => {
    const lot = await db.inventory.get(inventoryLotId)
    if (!lot || quantity > available(lot)) throw new Error('Недостаточно доступного остатка')
    const settings = await getSettings()
    if (!purposesForFormat(lot.formatId, settings.purposes).includes(purpose.trim())) throw new Error('Назначение недоступно для этого формата')
    if (lot.moySkladKey || lot.moySkladSkuPool) throw new Error('Назначение внешнего остатка меняется в настройках сопоставления')
    if (isPrivateLabel(lot.purpose)) throw new Error('Сток СТМ хранится отдельно и не переназначается')
    if (lot.purpose === purpose.trim()) throw new Error('Назначение не изменилось')
    await recordReassignment(lot, purpose.trim(), quantity, undefined, settings)
  })
}

export async function recordReassignment(lot: InventoryLot, purpose: string, quantity: number, taskId: string | undefined, settings: AppSettings): Promise<InventoryLot> {
  if (quantity > available(lot)) throw new Error('Недостаточно доступного остатка для переназначения')
  const entireLot = !lot.moySkladKey && quantity === lot.quantity
  const destination = entireLot ? { ...lot, purpose } : { ...lot, id: uid(), purpose, quantity, reserved: 0, moySkladKey: undefined, moySkladBase: undefined }
  const newQuantity = entireLot ? lot.quantity : lot.quantity - quantity
  const label = purposeLabeler(settings.purposes)
  const reason = `${label(lot.purpose)} → ${label(purpose)}`
  const event = {
    type: 'reassign' as const, reason, fromPurpose: lot.purpose, toPurpose: purpose, assemblyTaskId: taskId,
    author: 'Администратор', createdAt: new Date().toISOString(), isDemo: lot.isDemo,
  }
  await db.inventory.update(lot.id, entireLot ? { purpose } : { quantity: newQuantity })
  await db.inventoryTransactions.add({
    ...event, id: uid(), inventoryLotId: lot.id, quantity: entireLot ? 0 : -quantity,
    previousQuantity: lot.quantity, newQuantity, relatedInventoryLotId: entireLot ? undefined : destination.id,
  })
  if (!entireLot) {
    await db.inventory.add(destination)
    await db.inventoryTransactions.add({
      ...event, id: uid(), inventoryLotId: destination.id, quantity, previousQuantity: 0,
      newQuantity: quantity, relatedInventoryLotId: lot.id,
    })
  }
  await audit('reassign', 'inventory', lot.id, `Переназначено ${quantity} шт. (${reason})`, lot.isDemo)
  if (taskId) await warn('reassign', `${lot.country} / ${lot.coffeeName}: ${quantity} шт. переназначено (${reason})`, { lotId: lot.sourceLotId, taskId }, lot.isDemo)
  return destination
}

// Единая проверка перед планом и изменением задания: у набора и каждой
// позиции должен быть выбран товар Моего склада. Исключений для демо нет.
