export const SCHEMA_VERSION = 12

export type FormatId = 'drip' | 'mega' | 'smol30' | 'smol60'
export type ManualCompositionKind = 'x6' | 'mega6' | 'subscription' | 'limit' | 'smol6' | 'smolAssorti6'
export type TaskStatus = 'open' | 'completed' | 'cancelled'
export type AssemblyStatus = 'draft' | 'pending' | 'confirmed' | 'partial' | 'completed' | 'transferred' | 'cancelled'

export interface FormatDefinition {
  id: FormatId
  name: string
  coefficient: number
  unit: 'шт.'
}

// Назначение хранит постоянный ключ и отдельное отображаемое название. Ключ
// никогда не меняется при исправлении опечатки: на него ссылаются лоты, задачи,
// сток, резервы и правила форматов, а название берётся из справочника.
export interface PurposeDefinition {
  key: string
  name: string
}

export interface CalendarSource {
  nonWorkingDays: string[]
  workingDays: string[]
}

export interface MoySkladSource {
  groups: Array<{ id: string; includeSubgroups: boolean }>
  storeIds: string[]
}

export type MoySkladSourceKind = 'drips' | 'sets' | 'smols' | 'smolProducts'

export type MoySkladSources = Record<MoySkladSourceKind, MoySkladSource>

export type CatalogCategory = MoySkladSourceKind

export interface MoySkladProduct {
  id: string
  name: string
  article: string
  group: string
  unit: string
  type: string
  categories: Array<keyof MoySkladSources>
  active: boolean
}

export interface MoySkladSkuStoreStock {
  storeId: string
  name: string
  quantity: number | null
}

export interface MoySkladSkuSnapshot {
  startedAt: string
  fetchedAt: string
  scope?: string
  rows: Array<{ id: string; quantity: number | null; unit?: string; stores?: MoySkladSkuStoreStock[] }>
}

export interface MoySkladCatalog {
  updatedAt: string
  products: MoySkladProduct[]
}

export interface StockFact {
  workshopQuantity?: number
  workshopDate?: string
  workshopAddress?: string
  warehouseDate?: string
  warehouseAddress?: string
}

export type StockFacts = Record<string, StockFact>

export interface AppSettings {
  id: 'settings'
  schemaVersion: number
  formats: FormatDefinition[]
  purposes: PurposeDefinition[]
  adminPassword: string
  nonWorkingDays: string[]
  workingOverrides: string[]
  calendarSource?: CalendarSource
  theme: 'light' | 'dark'
  updatedAt: string
  moySkladSyncedAt?: string
  moySkladSources?: MoySkladSources
  moySkladCatalog?: MoySkladCatalog
  moySkladUnitsPerItem?: Record<string, number>
  moySkladSkuSnapshot?: MoySkladSkuSnapshot
  moySkladSnapshotId?: string
  moySkladExcludedProducts?: string[]
  stockFacts?: StockFacts
}

export interface CoffeeLot {
  moySkladProductId?: string
  moySkladProductName?: string
  id: string
  country: string
  name: string
  roastDate: string
  weightKg: number
  degassingDays: number
  responsibleId?: string
  comment?: string
  createdAt: string
  isDemo?: boolean
}

export interface LotAllocation {
  id: string
  lotId: string
  formatId: FormatId
  purpose: string
  weightKg: number
  position?: number
  degassingDays?: number
  comment?: string
  isDemo?: boolean
}

export interface ProductionTask {
  priority?: number
  id: string
  lotId: string
  formatId: FormatId
  purpose?: string
  sourceWeightKg: number
  plannedQuantity: number
  coefficientSnapshot?: number
  producedQuantity: number
  writtenOffKg: number
  readyDate: string
  plannedDate: string
  buDate?: string
  actualDegassingDays: number
  scheduleDecision: 'none' | 'move' | 'bu'
  approved: boolean
  inBU: boolean
  status: TaskStatus
  responsibleId?: string
  comment?: string
  createdAt: string
  isDemo?: boolean
}

export interface ProductionEntry {
  id: string
  taskId: string
  lotId: string
  quantity: number
  responsibleId: string
  coefficientSnapshot: number
  purposeQuantities?: Record<string, number>
  moySkladPostedQuantity?: number
  moySkladAppliedQuantity?: number
  moySkladPosted?: boolean
  moySkladLink?: string
  moySkladPostedAt?: string
  moySkladApplied?: boolean
  /** Фактический день выполнения выпуска; для старых записей вычисляется из createdAt. */
  productionDate?: string
  createdAt: string
  comment?: string
  isDemo?: boolean
}

export interface InventoryLot {
  moySkladProductId?: string
  id: string
  sourceLotId: string
  productionTaskId: string
  productionEntryId?: string
  moySkladKey?: string
  moySkladBase?: number
  moySkladSkuPool?: boolean
  shared?: boolean
  country: string
  coffeeName: string
  formatId: FormatId
  purpose: string
  quantity: number
  reserved: number
  manufacturedAt: string
  createdAt: string
  inBU: boolean
  isDemo?: boolean
}

export type InventoryTransactionType = 'receipt' | 'reserve' | 'release' | 'consume' | 'adjust' | 'writeoff' | 'reassign'

export interface InventoryTransaction {
  id: string
  inventoryLotId: string
  type: InventoryTransactionType
  quantity: number
  previousQuantity: number
  newQuantity: number
  previousReserved?: number
  newReserved?: number
  reason?: string
  comment?: string
  assemblyTaskId?: string
  reportId?: string
  relatedInventoryLotId?: string
  fromPurpose?: string
  toPurpose?: string
  author: string
  createdAt: string
  isDemo?: boolean
}

export interface StockReservation {
  id: string
  assemblyTaskId: string
  compositionId: string
  compositionItemId?: string
  inventoryLotId: string
  quantity: number
  consumedQuantity: number
  status: 'active' | 'completed' | 'released'
  createdAt: string
  isDemo?: boolean
}

export interface ExpectedReservation {
  id: string
  assemblyTaskId: string
  compositionItemId: string
  productionTaskId: string
  purpose: string
  quantity: number
  reported: { reportId: string; quantity: number }[]
  createdAt: string
  isDemo?: boolean
}

export interface CoffeeAlias {
  id: string
  importedCountry: string
  importedName: string
  inventoryLotId: string
  createdAt: string
  isDemo?: boolean
}

export interface SheetConnection {
  id: string
  url: string
  selectedSheets: string[]
  sheetFormats?: Record<string, 'x16' | 'x30'>
  availableSheets?: Array<{ name: string; gid: string }>
  lastSuccessAt?: string
  lastAttemptAt?: string
  lastSnapshotId?: string
  lastError?: string
  isDemo?: boolean
}

export interface CompositionItem {
  sourceCoffeeKey?: string
  moySkladProductId?: string
  id: string
  country: string
  coffeeName: string
  formatId: FormatId
  quantityPerSet: number
  // @deprecated Читается только из старых снимков заданий и резервных копий.
  // Новые и сохранённые составы привязаны к товару Моего склада, не к локальному лоту.
  inventoryLotId?: string
}

export interface ImportedComposition {
  requiresMoySkladLinks?: boolean
  moySkladProductId?: string
  id: string
  sheetConnectionId: string
  sheetName: string
  sheetGid?: string
  column: number
  name: string
  sourceName?: string
  removed?: boolean
  kind: 'x16' | 'x30'
  items: CompositionItem[]
  enabled: boolean
  metadata: Record<string, string>
  importedAt: string
  isDemo?: boolean
}

export interface ManualComposition {
  moySkladProductId?: string
  id: string
  name: string
  kind: ManualCompositionKind
  items: CompositionItem[]
  enabled: boolean
  createdAt: string
  isDemo?: boolean
}

export interface AssemblyPlan {
  id: string
  date: string
  status: 'draft' | 'confirmed'
  createdAt: string
  isDemo?: boolean
}

export interface AssemblyTask {
  priority?: number
  moySkladProductId?: string
  id: string
  planId: string
  compositionId: string
  compositionKind: string
  compositionSnapshot: CompositionItem[]
  jointAssembly?: boolean
  name: string
  plannedQuantity: number
  completedQuantity: number
  status: AssemblyStatus
  comment?: string
  productionDate: string
  createdAt: string
  isDemo?: boolean
}

export interface DeductionDetail {
  inventoryLotId: string
  reservationId: string
  quantity: number
  manufacturedAt: string
}

export interface AssemblyReport {
  moySkladPostedQuantity?: number
  moySkladAppliedQuantity?: number
  moySkladPostedAt?: string
  moySkladLink?: string
  id: string
  taskId: string
  employeeId?: string
  participantIds?: string[]
  recordedBy?: 'administrator'
  originalQuantity?: number
  quantity: number
  deductions: DeductionDetail[]
  createdAt: string
  comment?: string
  correctionComment?: string
  previousQuantity?: number
  correctedAt?: string
  productionDate: string
  isDemo?: boolean
}

export interface Employee {
  id: string
  lastName: string
  firstName: string
  active: boolean
  createdAt: string
  isDemo?: boolean
}

export interface ProductionDay {
  id: string
  date: string
  status: 'open' | 'closed'
  closedAt?: string
  nextWorkingDate?: string
  isDemo?: boolean
}

export interface DailyReport {
  id: string
  date: string
  produced: ProductionEntry[]
  assembled: Array<{
    taskId: string
    name: string
    plan: number
    fact: number
    remaining: number
    employees?: string[]
    disposition?: 'transferred' | 'released'
    comments: string[]
  }>
  warnings: Warning[]
  createdAt: string
  isDemo?: boolean
}

export type WarningType = 'calendar' | 'bu' | 'unmatched' | 'import' | 'shortage' | 'reassign' | 'employee' | 'adjustment' | 'unfinished' | 'discrepancy'

export interface Warning {
  id: string
  type: WarningType
  message: string
  read: boolean
  lotId?: string
  taskId?: string
  reportId?: string
  compositionId?: string
  createdAt: string
  isDemo?: boolean
}

export interface AdminAdjustment {
  id: string
  entityType: 'inventory' | 'report' | 'production'
  entityId: string
  previousValue: number
  newValue: number
  reason: string
  author?: string
  comment?: string
  createdAt: string
  isDemo?: boolean
}

export interface AuditEvent {
  actor?: { role: 'operator' | 'admin'; sessionId?: string }
  id: string
  action: string
  entityType: string
  entityId: string
  description: string
  createdAt: string
  isDemo?: boolean
}

export interface BackupData {
  schemaVersion: number
  exportedAt: string
  data: Record<string, unknown[]>
}

export const DEFAULT_CALENDAR_SOURCE: CalendarSource = {
  nonWorkingDays: [
    '2026-01-01', '2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09',
    '2026-02-23', '2026-03-09', '2026-05-01', '2026-05-11', '2026-06-12', '2026-11-04', '2026-12-31',
  ],
  workingDays: [],
}

export const DEFAULT_PURPOSES: PurposeDefinition[] = [
  { key: 'x6', name: '×6' },
  { key: 'x16', name: '×16' },
  { key: 'x30', name: '×30' },
  { key: 'stm', name: 'СТМ' },
  { key: 'mega', name: 'Мега' },
  { key: 'subscription', name: 'Подписка' },
  { key: 'limit', name: 'Лимитка' },
  { key: 'smol30', name: '30 г' },
  { key: 'smol60', name: '60 г' },
]

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'settings',
  schemaVersion: SCHEMA_VERSION,
  formats: [
    { id: 'drip', name: 'Обычный дрип', coefficient: 0.0121, unit: 'шт.' },
    { id: 'mega', name: 'Мега', coefficient: 0.022, unit: 'шт.' },
    { id: 'smol30', name: 'СМОЛ 30 г', coefficient: 0.035, unit: 'шт.' },
    { id: 'smol60', name: 'СМОЛ 60 г', coefficient: 0.07, unit: 'шт.' },
  ],
  purposes: DEFAULT_PURPOSES,
  adminPassword: '1337',
  nonWorkingDays: [],
  workingOverrides: [],
  calendarSource: DEFAULT_CALENDAR_SOURCE,
  theme: 'light',
  updatedAt: new Date().toISOString(),
}
