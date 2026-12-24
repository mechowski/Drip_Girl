import { allocateStock, coffeeKey, isPrivateLabel, matchesTaskAllocation, plannedOutput, remainingCoffee, splitProductionReceipt, taskDemands } from './calculations'
import type { AppSettings, AssemblyTask, CoffeeLot, ExpectedReservation, InventoryLot, LotAllocation, ProductionDay, ProductionEntry, ProductionTask } from './types'

interface OutputData {
  lots: CoffeeLot[]
  allocations: LotAllocation[]
  productionTasks: ProductionTask[]
  productionEntries: ProductionEntry[]
  expectedReservations: ExpectedReservation[]
  productionDays: ProductionDay[]
  settings: AppSettings
  inventory: InventoryLot[]
}

function plannedProductionOutput(task: ProductionTask, settings: AppSettings, allocations: LotAllocation[], entries: ProductionEntry[]) {
  const format = settings.formats.find(({ id }) => id === task.formatId)
  if (!format) return {}
  const quantity = Math.min(task.plannedQuantity - task.producedQuantity, plannedOutput(remainingCoffee(task, format, entries), format.coefficient))
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return {}
  if (task.purpose !== undefined) return { [task.purpose]: quantity }
  const relevant = allocations.filter((row) => row.lotId === task.lotId && matchesTaskAllocation(task, row))
  return relevant.length ? splitProductionReceipt(quantity, relevant, task.coefficientSnapshot ?? entries[0]?.coefficientSnapshot ?? format.coefficient, task.producedQuantity, entries) : {}
}

export function fitsExpectedReservations(task: ProductionTask, settings: AppSettings, allocations: LotAllocation[], entries: ProductionEntry[], claims: ExpectedReservation[]) {
  const balances = plannedProductionOutput(task, settings, allocations, entries)
  for (const { purpose, quantity } of claims) {
    balances[purpose] = (balances[purpose] ?? 0) - quantity
    if (balances[purpose] < 0) return false
  }
  return true
}

const outputKey = (taskId: string, purpose: string) => JSON.stringify([taskId, purpose])

export function expectedOutput(data: OutputData, date: string): InventoryLot[] {
  if (data.productionDays.some((day) => day.date === date && day.status === 'closed')) return []
  const promised = new Map<string, number>()
  for (const row of data.expectedReservations) {
    const key = outputKey(row.productionTaskId, row.purpose)
    promised.set(key, (promised.get(key) ?? 0) + row.quantity)
  }
  const lots = new Map(data.lots.map((lot) => [lot.id, lot]))
  return data.productionTasks.flatMap((task) => {
    const lot = lots.get(task.lotId)
    if (!lot || task.plannedDate !== date || task.status !== 'open' || !task.approved || (task.scheduleDecision === 'bu' && !task.inBU)) return []
    const entries = data.productionEntries.filter((entry) => entry.taskId === task.id)
    return Object.entries(plannedProductionOutput(task, data.settings, data.allocations, entries)).flatMap(([purpose, planned]) => {
      const id = outputKey(task.id, purpose)
      const quantity = planned - (promised.get(id) ?? 0)
      if (quantity <= 0 || isPrivateLabel(purpose)) return []
      return [{
        id, sourceLotId: lot.id, moySkladProductId: lot.moySkladProductId, productionTaskId: task.id, country: lot.country, coffeeName: lot.name,
        formatId: task.formatId, purpose, quantity, reserved: 0, shared: true, inBU: task.inBU,
        createdAt: task.createdAt, manufacturedAt: date, isDemo: task.isDemo,
      }]
    })
  })
}

export function previewAssemblyReservation(tasks: AssemblyTask[], data: OutputData, date: string, today: string) {
  const planned = expectedOutput(data, date)
  const legacyProducts = new Map<string, string | null>()
  for (const lot of planned) {
    if (!lot.moySkladProductId) continue
    const key = coffeeKey(lot.country, lot.coffeeName)
    const known = legacyProducts.get(key)
    if (known === undefined) legacyProducts.set(key, lot.moySkladProductId)
    else if (known !== lot.moySkladProductId) legacyProducts.set(key, null)
  }
  // Старые задания без товара МС получают товар ожидаемой партии только
  // для расчёта и только при однозначном совпадении по названию кофе.
  const resolvedTasks = tasks.map((task) => {
    let changed = false
    const compositionSnapshot = task.compositionSnapshot.map((item) => {
      if (item.moySkladProductId) return item
      const productId = legacyProducts.get(coffeeKey(item.country, item.coffeeName))
      if (!productId) return item
      changed = true
      return { ...item, moySkladProductId: productId }
    })
    return changed ? { ...task, compositionSnapshot } : task
  })
  const physical = allocateStock(taskDemands(resolvedTasks), data.inventory)
  const shortages = physical.shortages
  if (date !== today || !shortages.length || shortages.some(({ reason }) => reason !== 'shortage' && reason !== 'unbound')) {
    return { physical, expected: [], shortages, approvalKey: undefined }
  }
  const demands = shortages.map(({ demand, quantity }) => ({ ...demand, quantity }))
  const candidate = allocateStock(demands, planned)
  if (candidate.shortages.length) return { physical, expected: [], shortages, approvalKey: undefined }
  const expected = candidate.allocations
  const approvalKey = JSON.stringify(expected.map(({ demand, lot, quantity }) => [demand.taskId, demand.item.id, lot.id, quantity]))
  return { physical, expected, shortages: [], approvalKey }
}

export function reportedExpected(reservation: ExpectedReservation) {
  return reservation.reported.reduce((sum, row) => sum + row.quantity, 0)
}
