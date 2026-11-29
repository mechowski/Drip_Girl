import type { ProductionEntry } from './types'

export function moySkladPostedQuantity(entry: ProductionEntry) {
  return entry.moySkladPostedQuantity ?? (entry.moySkladPosted ? entry.quantity : 0)
}

export function moySkladAppliedQuantity(entry: ProductionEntry) {
  return entry.moySkladAppliedQuantity ?? (entry.moySkladApplied ? entry.quantity : 0)
}
