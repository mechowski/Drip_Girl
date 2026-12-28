import { z } from 'zod'

const id = z.string().trim().min(1)
const text = z.string()
const label = z.string().trim().min(1)
const purposeDefinition = z.strictObject({ key: label, name: label })
const date = z.iso.date()
const timestamp = z.iso.datetime({ offset: true })
const count = z.number().int().nonnegative()
const positiveCount = count.positive()
const weight = z.number().nonnegative()
const coefficient = z.number().positive()
const days = z.number().int().min(1).max(5)
const formatId = z.enum(['drip', 'mega', 'smol30', 'smol60'])
const base = { id, isDemo: z.boolean().optional() }
const created = { ...base, createdAt: timestamp }
const moySkladId = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
const compositionItem = z.looseObject({ id, country: label, coffeeName: label, formatId, quantityPerSet: positiveCount, moySkladProductId: moySkladId.optional(), inventoryLotId: id.optional() })
const moySkladSource = z.strictObject({
  groups: z.array(z.strictObject({ id: moySkladId, includeSubgroups: z.boolean() })),
  storeIds: z.array(moySkladId),
}).refine(source => new Set(source.groups.map(group => group.id)).size === source.groups.length &&
  new Set(source.storeIds).size === source.storeIds.length, 'Группы и склады не должны повторяться')
export const moySkladSourcesSchema = z.strictObject({ drips: moySkladSource, sets: moySkladSource, smols: moySkladSource, smolProducts: moySkladSource })

export const moySkladCatalogSchema = z.strictObject({
  updatedAt: timestamp,
  products: z.array(z.strictObject({
    id: moySkladId, name: label, article: text, group: text, unit: text, type: text,
    categories: z.array(z.enum(['drips', 'sets', 'smols', 'smolProducts'])).min(1), active: z.boolean(),
  })),
})

export const moySkladUnitsSchema = z.record(moySkladId, positiveCount)

export const moySkladExcludedSchema = z.array(moySkladId)
  .refine((ids) => new Set(ids).size === ids.length, 'Исключённые товары не должны повторяться')

export const stockFactSchema = z.strictObject({
  workshopQuantity: count.optional(),
  workshopDate: date.optional(),
  workshopAddress: label.optional(),
  warehouseDate: date.optional(),
  warehouseAddress: label.optional(),
})

export const stockFactsSchema = z.record(id, stockFactSchema)

const moySkladStoreStock = z.strictObject({
  storeId: moySkladId,
  name: text,
  quantity: z.number().finite().nullable(),
})

export const moySkladSkuSnapshotSchema = z.strictObject({
  startedAt: timestamp, fetchedAt: timestamp, scope: text.optional(),
  rows: z.array(z.strictObject({
    id: moySkladId, quantity: z.number().finite().int().nullable(),
    unit: text.optional(),
    stores: z.array(moySkladStoreStock).optional(),
  })),
})

const productionEntry = z.looseObject({ ...created, taskId: id, lotId: id, quantity: count, responsibleId: id, coefficientSnapshot: coefficient, comment: text.optional(), purposeQuantities: z.record(label, count).optional(), moySkladPostedQuantity: count.optional(), moySkladAppliedQuantity: count.optional(), moySkladPosted: z.boolean().optional(), moySkladLink: z.httpUrl().optional(), moySkladPostedAt: timestamp.optional(), moySkladApplied: z.boolean().optional() })
const warning = z.looseObject({
  ...created,
  type: z.enum(['calendar', 'bu', 'unmatched', 'import', 'shortage', 'reassign', 'employee', 'adjustment', 'unfinished', 'discrepancy']),
  message: label, read: z.boolean(), lotId: id.optional(), taskId: id.optional(), reportId: id.optional(), compositionId: id.optional(),
})

export const rowSchemas = {
  lots: z.looseObject({ ...created, country: label, name: label, roastDate: date, weightKg: weight.positive(), degassingDays: days, responsibleId: id.optional(), comment: text.optional() }),
  allocations: z.looseObject({ ...base, lotId: id, formatId, purpose: label, weightKg: weight.positive(), degassingDays: days.optional(), comment: text.optional(), position: count.optional() }),
  productionTasks: z.looseObject({
    priority: z.number().int().min(1).max(10).optional(),
    ...created, lotId: id, formatId, purpose: label.optional(), sourceWeightKg: weight.positive(), plannedQuantity: count, producedQuantity: count, writtenOffKg: weight,
    readyDate: date, plannedDate: date, buDate: date.optional(), actualDegassingDays: z.number().int(),
    scheduleDecision: z.enum(['none', 'move', 'bu']), approved: z.boolean(), inBU: z.boolean(),
    status: z.enum(['open', 'completed', 'cancelled']), responsibleId: id.optional(), comment: text.optional(), coefficientSnapshot: coefficient.optional(),
  }),
  productionEntries: productionEntry,
  inventory: z.looseObject({
    ...created, moySkladProductId: moySkladId.optional(), sourceLotId: id, productionTaskId: id.optional(), productionEntryId: id.optional(), moySkladKey: text.optional(), moySkladBase: z.number().int().optional(), moySkladSkuPool: z.boolean().optional(), shared: z.boolean().optional(), country: label, coffeeName: label, formatId, purpose: label,
    quantity: count, reserved: count, manufacturedAt: timestamp, inBU: z.boolean(),
  }).refine((row) => row.reserved <= row.quantity, { path: ['reserved'], message: 'Резерв превышает физический остаток' }),
  inventoryTransactions: z.looseObject({
    ...created, inventoryLotId: id, type: z.enum(['receipt', 'reserve', 'release', 'consume', 'adjust', 'writeoff', 'reassign']),
    quantity: z.number().int(), previousQuantity: count, newQuantity: count, previousReserved: count.optional(), newReserved: count.optional(),
    reason: text.optional(), comment: text.optional(), assemblyTaskId: id.optional(), reportId: id.optional(), author: label,
    fromPurpose: label.optional(), toPurpose: label.optional(), relatedInventoryLotId: id.optional(),
  }),
  reservations: z.looseObject({
    ...created, assemblyTaskId: id, compositionId: id, compositionItemId: id.optional(), inventoryLotId: id,
    quantity: count, consumedQuantity: count, status: z.enum(['active', 'completed', 'released']),
  }).refine((row) => row.consumedQuantity <= row.quantity, { path: ['consumedQuantity'], message: 'Списание превышает резерв' }),
  expectedReservations: z.looseObject({
    ...created, assemblyTaskId: id, compositionItemId: id, productionTaskId: id, purpose: label,
    quantity: positiveCount, reported: z.array(z.object({ reportId: id, quantity: positiveCount })),
  }).refine(({ reported, quantity }) => reported.reduce((sum, row) => sum + row.quantity, 0) <= quantity,
    { path: ['reported'], message: 'Факт превышает ожидаемый резерв' }),
  aliases: z.looseObject({ ...created, importedCountry: label, importedName: label, inventoryLotId: id }),
  sheetConnections: z.looseObject({
    ...base, url: label, selectedSheets: z.array(label), lastSuccessAt: timestamp.optional(), lastAttemptAt: timestamp.optional(), lastSnapshotId: id.optional(), lastError: text.optional(),
    sheetFormats: z.record(z.string(), z.enum(['x16', 'x30'])).optional(),
    availableSheets: z.array(z.looseObject({ name: label, gid: label })).optional(),
  }),
  importedCompositions: z.looseObject({
    ...base, sheetConnectionId: id, sheetName: label, sheetGid: label.optional(), column: count, name: label,
    sourceName: label.optional(), moySkladProductId: moySkladId.optional(), requiresMoySkladLinks: z.boolean().optional(), removed: z.boolean().optional(),
    kind: z.enum(['x16', 'x30']), items: z.array(compositionItem).min(1), enabled: z.boolean(), metadata: z.record(text, text), importedAt: timestamp,
  }),
  manualCompositions: z.looseObject({
    ...created, name: label, kind: z.enum(['x6', 'mega6', 'subscription', 'limit', 'smol6', 'smolAssorti6']), items: z.array(compositionItem).min(1), enabled: z.boolean(),
    moySkladProductId: moySkladId.optional(),
  }),
  assemblyPlans: z.looseObject({ ...created, date, status: z.enum(['draft', 'confirmed']) }),
  assemblyTasks: z.looseObject({
    priority: z.number().int().min(1).max(10).optional(),
    ...created, moySkladProductId: moySkladId.optional(), planId: id, compositionId: id, compositionKind: label, compositionSnapshot: z.array(compositionItem).min(1),
    name: label, jointAssembly: z.boolean().optional(), plannedQuantity: positiveCount, completedQuantity: count, comment: text.optional(), productionDate: date,
    status: z.enum(['draft', 'pending', 'confirmed', 'partial', 'completed', 'transferred', 'cancelled']),
  }).refine((row) => row.completedQuantity <= row.plannedQuantity, { path: ['completedQuantity'], message: 'Отчёты превышают план' }),
  assemblyReports: z.looseObject({
    ...created, taskId: id, employeeId: id.optional(), recordedBy: z.literal('administrator').optional(), participantIds: z.array(id).refine((ids) => new Set(ids).size === ids.length).optional(), originalQuantity: count.optional(), quantity: count, createdAt: timestamp, productionDate: date, comment: text.optional(),
    correctionComment: text.optional(), correctedAt: timestamp.optional(), previousQuantity: count.optional(),
    moySkladLink: z.httpUrl().optional(),
    deductions: z.array(z.looseObject({ inventoryLotId: id, reservationId: id, quantity: positiveCount, manufacturedAt: timestamp })),
  }).refine((row) => (row.participantIds?.length ?? (row.employeeId ? 1 : 0)) > 0 ||
    (row.recordedBy === 'administrator' && row.quantity === 0),
    { path: ['participantIds'], message: 'Укажите исполнителей или нулевой факт администратора' }),
  employees: z.looseObject({ ...created, lastName: label, firstName: label, active: z.boolean() }),
  productionDays: z.looseObject({ ...base, date, status: z.enum(['open', 'closed']), closedAt: timestamp.optional(), nextWorkingDate: date.optional() }),
  dailyReports: z.looseObject({
    ...created, date, produced: z.array(productionEntry), warnings: z.array(warning),
    assembled: z.array(z.looseObject({ taskId: id, name: label, plan: count, fact: count, remaining: count, employees: z.array(text).optional(), disposition: z.enum(['transferred', 'released']).optional(), comments: z.array(text) })),
  }),
  warnings: warning,
  adjustments: z.looseObject({
    ...created, entityType: z.enum(['inventory', 'report', 'production']), entityId: id,
    previousValue: z.number(), newValue: z.number(), reason: label, author: label.optional(), comment: text.optional(),
  }),
  auditEvents: z.looseObject({
    ...created, action: label, entityType: label, entityId: id, description: label,
    actor: z.object({ role: z.enum(['operator', 'admin']), sessionId: z.uuid().optional() }).optional(),
  }),
  settings: z.looseObject({
    id: z.literal('settings'), schemaVersion: positiveCount, theme: z.enum(['light', 'dark']), adminPassword: text, updatedAt: timestamp, moySkladSyncedAt: timestamp.optional(), moySkladSnapshotId: id.optional(), moySkladSources: moySkladSourcesSchema.optional(), moySkladCatalog: moySkladCatalogSchema.optional(), moySkladUnitsPerItem: moySkladUnitsSchema.optional(), moySkladSkuSnapshot: moySkladSkuSnapshotSchema.optional(), moySkladExcludedProducts: moySkladExcludedSchema.optional(), stockFacts: stockFactsSchema.optional(),
    formats: z.array(z.looseObject({ id: formatId, name: label, coefficient, unit: z.literal('шт.') })).length(4)
      .refine((formats) => new Set(formats.map((item) => item.id)).size === 4, 'Форматы должны содержать четыре разных идентификатора'),
    purposes: z.array(z.union([label, purposeDefinition])).min(1)
      .refine((items) => new Set(items.map((item) => typeof item === 'string' ? item : item.key)).size === items.length, 'Ключи назначений не должны повторяться'),
    nonWorkingDays: z.array(date), workingOverrides: z.array(date),
    calendarSource: z.looseObject({ nonWorkingDays: z.array(date), workingDays: z.array(date) }).optional(),
  }),
}

export const backupEnvelope = z.object({
  schemaVersion: positiveCount,
  exportedAt: timestamp,
  data: z.record(z.string(), z.array(z.unknown())),
})
