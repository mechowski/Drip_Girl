export { isCalendarDate } from '../src/domain/calendar'
export { readAssemblyDay } from '../src/persistence/assemblyDay'
export { configureStore } from './repository-store.mjs'
export { migrateStoredData } from '../src/persistence/migrations'
export { readAppSnapshot } from '../src/persistence/snapshot'
export {
  addEmployee, createLot, updateLot, deleteLot, updateLotDegassing, setProductionPriority, approveSchedule,
  markBU, produce, writeOffProduction, adjustInventory, reassignInventory, addPurpose, renamePurpose,
  createAssemblyPlan, confirmAssemblyPlan, updateAssemblyTask, reportAssembly, cancelAssemblyTask, recordReservationWarning,
  closeProductionDay, correctAssemblyReport, setMoySkladDripExcluded, updateSettings, updateStockFact,
} from '../src/persistence/repository'
export { correctProductionEntry } from '../src/persistence/productionCorrection'
export { applyMoySkladSnapshot } from '../src/persistence/moySklad'

export {
  toggleEmployee, updateProductionCalendar, warnAdmin, clearDemoData, seedDemoData,
} from '../src/persistence/repository'
export {
  addManualComposition, deleteComposition, linkMoySkladComposition, saveImportedCompositions,
  toggleComposition, updateImportedComposition, updateManualComposition,
} from '../src/persistence/compositions'
export { saveCsvCompositions } from '../src/persistence/compositions'
export { updateMoySkladEntry } from '../src/persistence/moySklad'
export { exportServerBackup, importServerBackup, markWarning, previewBackup, resetServerData } from './backup'
export { currentSheetConnection, isSheetRefreshDue, refreshPublicSheets } from '../src/integrations/sheetSync'

import { readAppSnapshot } from '../src/persistence/snapshot'
import { employeeProductivity, type ProductivityOptions } from '../src/domain/productivity'

export async function readProductivity(options: ProductivityOptions) {
  if (!options || !['day', 'week', 'month', 'range'].includes(options.period) || typeof options.date !== 'string' ||
      (options.employeeId !== undefined && typeof options.employeeId !== 'string')) {
    throw new Error('Укажите период, дату и сотрудника')
  }
  return employeeProductivity(await readAppSnapshot(), options)
}

export { acceptMoySkladSkuSnapshot, markMoySkladAssembly, MoySkladSnapshotRejected, moySkladStockScope } from '../src/persistence/moySkladSku'
import { moySkladSkuReport } from '../src/persistence/moySkladSku'
import type { MoySkladSkuSnapshot } from '../src/domain/types'
export { moySkladSkuReport }

export async function readMoySkladSkuStock(observed?: MoySkladSkuSnapshot) {
  return moySkladSkuReport(await readAppSnapshot(), observed)
}
