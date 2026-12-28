import { taskPriority } from '@/domain/priority'
import { moySkladCatalogSchema, moySkladExcludedSchema, moySkladSourcesSchema, moySkladUnitsSchema, stockFactsSchema } from './backupSchema'
import { addDays, format } from 'date-fns'
import { db, tableNames } from './db'
import { readAppSnapshot } from './snapshot'
import { autoPickCompositionLinks, syncMatchingWarnings } from './compositions'
import { fitsExpectedReservations } from '@/domain/expectedOutput'
import { hasAdminSession } from '@/domain/adminSession'
import { type ShiftCloseDecision } from '@/domain/assemblyReports'
import { summarizeAssemblyDay } from '@/domain/shiftReport'
import { buildProductionTasks, kilograms, lotHasProductionActivity, matchesTaskAllocation, normalizeCoffeeName, plannedOutput, plannedTaskSchedule, productionScheduleWarning, productionTaskKey, purposesForFormat, remainingCoffee, sameSchedule, uid, validateAllocations } from '@/domain/calculations'
import { moySkladSetName } from '@/domain/compositions'
import { assertDegassingDays, isCalendarDate, parseCalendarSource, scheduleDegassing } from '@/domain/calendar'
import { SCHEMA_VERSION, type AppSettings, type AssemblyTask, type CalendarSource, type CoffeeLot, type DailyReport, type AssemblyReport, type CompositionItem, type Employee, type FormatId, type ImportedComposition, type InventoryLot, type LotAllocation, type ManualComposition, type MoySkladProduct, type ProductionTask, type StockFact } from '@/domain/types'
import { normalizeStockFact, stockFactIsEmpty } from '@/domain/stockFacts'
import { purposeLabeler, purposeUsage, validatePurposeName, type PurposeUsage } from '@/domain/purposes'
import { allTables, today, audit, warn, getSettings } from './repositoryShared'
import { produce } from './production'

export { addManualComposition, saveImportedCompositions, toggleComposition, updateManualComposition } from './compositions'
export { getSettings } from './repositoryShared'
export { correctAssemblyReport, reportAssembly } from './assemblyFacts'
export { adjustInventory, reassignInventory } from './inventory'
export { createAssemblyPlan, recordReservationWarning, confirmAssemblyPlan, type AssemblyTaskEditInput, type AssemblyTaskEditApproval, updateAssemblyTask, cancelAssemblyTask } from './assemblyPlans'
export { produce, writeOffProduction } from './production'

export async function setMoySkladDripExcluded(productId: string, excluded: boolean) {
  if (typeof excluded !== 'boolean' || !moySkladExcludedSchema.safeParse([productId]).success) {
    throw new Error('Укажите дрип и действие для него')
  }
  await db.transaction('rw', [db.settings, db.auditEvents], async () => {
    const settings = await getSettings()
    const product = settings.moySkladCatalog?.products.find(row => row.id === productId && row.categories.includes('drips'))
    if (excluded && !product) throw new Error('Дрип отсутствует в словаре МоегоСклада')
    const excludedIds = new Set(settings.moySkladExcludedProducts ?? [])
    if (excludedIds.has(productId) === excluded) return
    if (excluded) excludedIds.add(productId)
    else excludedIds.delete(productId)
    await db.settings.update('settings', { moySkladExcludedProducts: [...excludedIds], updatedAt: new Date().toISOString() })
    await audit('update', 'settings', 'settings', `${excluded ? 'Скрыт при создании лотов' : 'Возвращён в поиск лотов'}: ${product?.name ?? productId}`)
  })
}

export async function updateStockFact(productId: string, input: unknown, original?: StockFact) {
  if (typeof productId !== 'string' || !productId.trim()) throw new Error('Укажите товар')
  const id = productId.trim()
  const fact: StockFact = normalizeStockFact(input)
  await db.transaction('rw', [db.settings, db.auditEvents], async () => {
    const settings = await getSettings()
    const product = settings.moySkladCatalog?.products.find(row => row.id === id)
    if (!product) throw new Error('Товар отсутствует в словаре МоегоСклада')
    const facts = { ...(settings.stockFacts ?? {}) }
    if (original !== undefined) {
      const base = normalizeStockFact(original)
      const current = facts[id] ?? {}
      const fields = new Set([...Object.keys(base), ...Object.keys(current), ...Object.keys(fact)] as (keyof StockFact)[])
      for (const field of fields) {
        if (current[field] === base[field] || current[field] === fact[field]) continue
        if (fact[field] !== base[field]) throw new Error('Это поле уже изменили. Откройте карточку заново и проверьте данные.')
        if (current[field] === undefined) delete fact[field]
        else Object.assign(fact, { [field]: current[field] })
      }
    }
    const next = stockFactIsEmpty(fact) ? undefined : fact
    if (JSON.stringify(facts[id] ?? null) === JSON.stringify(next ?? null)) return
    if (next) facts[id] = next
    else delete facts[id]
    await db.settings.put({ ...settings, stockFacts: Object.keys(facts).length ? facts : undefined, updatedAt: new Date().toISOString() })
    await audit('update', 'stock-fact', id, `Карточка товара «${product.name}»: ${next ? 'сохранены данные факта' : 'данные факта очищены'}`)
  })
}

export async function updateSettings(patch: Partial<AppSettings>) {
  if (patch.moySkladSources !== undefined && !moySkladSourcesSchema.safeParse(patch.moySkladSources).success) {
    throw new Error('Некорректный выбор групп или складов МоегоСклада')
  }
  if (patch.moySkladCatalog !== undefined && !moySkladCatalogSchema.safeParse(patch.moySkladCatalog).success) {
    throw new Error('Некорректный словарь товаров МоегоСклада')
  }
  if (patch.moySkladUnitsPerItem !== undefined && !moySkladUnitsSchema.safeParse(patch.moySkladUnitsPerItem).success) {
    throw new Error('Коэффициент перевода в штуки должен быть целым положительным числом')
  }
  if (patch.moySkladExcludedProducts !== undefined && !moySkladExcludedSchema.safeParse(patch.moySkladExcludedProducts).success) {
    throw new Error('Некорректный список исключённых товаров МоегоСклада')
  }
  if (patch.stockFacts !== undefined && !stockFactsSchema.safeParse(patch.stockFacts).success) {
    throw new Error('Некорректные данные факта по товарам')
  }
  await db.transaction('rw', [db.settings, db.auditEvents, db.expectedReservations, db.productionTasks, db.allocations, db.productionEntries, db.manualCompositions, db.importedCompositions, db.lots, db.inventory, db.assemblyTasks, db.warnings], async () => {
    const current = await getSettings()
    if (patch.moySkladUnitsPerItem && Object.keys(patch.moySkladUnitsPerItem).some(id =>
      !current.moySkladCatalog?.products.some(row => row.id === id))) throw new Error('Товар отсутствует в словаре МоегоСклада')
    const next = { ...current, ...patch,
      ...(patch.moySkladUnitsPerItem && { moySkladUnitsPerItem: { ...current.moySkladUnitsPerItem, ...patch.moySkladUnitsPerItem } }),
      id: 'settings' as const, schemaVersion: SCHEMA_VERSION, updatedAt: new Date().toISOString() }
    if (patch.adminPassword !== undefined && !patch.adminPassword.trim()) throw new Error('Укажите пароль администратора')
    if (next.formats.some((item) => !item.name.trim() || !Number.isFinite(item.coefficient) || item.coefficient <= 0)) {
      throw new Error('Укажите название и положительный коэффициент каждого формата')
    }
    if (patch.formats) {
      const affected = new Set(next.formats.filter((item) =>
        item.coefficient !== current.formats.find(({ id }) => id === item.id)?.coefficient).map(({ id }) => id))
      if (affected.size) {
        const claims = await db.expectedReservations.toArray()
        const taskIds = [...new Set(claims.map(({ productionTaskId }) => productionTaskId))]
        const tasks = (await db.productionTasks.bulkGet(taskIds)).filter((task) => task && affected.has(task.formatId))
        for (const task of tasks) {
          if (!task) continue
          const [allocations, entries] = await Promise.all([
            db.allocations.where('lotId').equals(task.lotId).toArray(),
            db.productionEntries.where('taskId').equals(task.id).toArray(),
          ])
          if (!fitsExpectedReservations(task, next, allocations, entries, claims.filter(({ productionTaskId }) => productionTaskId === task.id))) {
            throw new Error('Новый коэффициент уменьшает выпуск ниже подтверждённого резерва сборки')
          }
        }
      }
    }
    if (patch.moySkladCatalog) {
      const changedCompositions: Array<ManualComposition | ImportedComposition> = []
      for (const composition of await db.manualCompositions.toArray()) {
        const bound = autoPickCompositionLinks(composition, next.moySkladCatalog, next.moySkladExcludedProducts)
        const name = moySkladSetName(bound, next.moySkladCatalog) ?? moySkladSetName(bound, current.moySkladCatalog) ?? bound.name
        if (bound === composition && name === composition.name) continue
        const updated: ManualComposition = { ...bound, name }
        await db.manualCompositions.put(updated)
        changedCompositions.push(updated)
      }
      for (const composition of await db.importedCompositions.filter(row => !row.removed).toArray()) {
        const bound = autoPickCompositionLinks(composition, next.moySkladCatalog, next.moySkladExcludedProducts)
        const catalogName = moySkladSetName(bound, next.moySkladCatalog) ?? moySkladSetName(bound, current.moySkladCatalog)
        const nextName = catalogName ?? bound.name
        const nextSourceName = catalogName !== undefined ? bound.sourceName ?? bound.name : bound.sourceName
        if (bound === composition && nextName === composition.name && nextSourceName === composition.sourceName) continue
        const updated: ImportedComposition = {
          ...bound,
          ...(catalogName !== undefined ? { name: catalogName, sourceName: nextSourceName } : {}),
        }
        await db.importedCompositions.put(updated)
        changedCompositions.push(updated)
      }
      if (changedCompositions.length) await syncMatchingWarnings(changedCompositions)
      const setNames = new Map(patch.moySkladCatalog.products.filter(row => row.categories.includes('sets')).map(row => [row.id, row.name]))
      const taskRows = await db.assemblyTasks.filter(task => Boolean(task.moySkladProductId)).toArray()
      for (const task of taskRows) {
        const name = setNames.get(task.moySkladProductId ?? '')
        if (name !== undefined && name !== task.name) await db.assemblyTasks.update(task.id, { name })
      }
      const drips = new Map(patch.moySkladCatalog.products.filter(row => row.categories.includes('drips')).map(row => [row.id, row.name]))
      const lots = await db.lots.filter(lot => Boolean(lot.moySkladProductId)).toArray()
      for (const lot of lots) {
        const name = drips.get(lot.moySkladProductId ?? '')
        if (name === undefined || (lot.name === name && lot.moySkladProductName === name)) continue
        const updated = { ...lot, name, moySkladProductName: name }
        await db.lots.put(updated)
        if (lot.name !== name) await updateLotLabels(updated, await db.inventory.where('sourceLotId').equals(lot.id).toArray())
      }
    }
    await db.settings.put(next)
    await audit('update', 'settings', 'settings', 'Настройки обновлены')
  })
}

export async function addEmployee(firstName: string, lastName: string, isDemo = false): Promise<Employee> {
  if (!firstName.trim() || !lastName.trim()) throw new Error('Укажите имя и фамилию сотрудника')
  return db.transaction('rw', db.employees, db.auditEvents, async () => {
    const duplicate = (await db.employees.toArray()).some((employee) =>
      normalizeCoffeeName(employee.firstName) === normalizeCoffeeName(firstName)
      && normalizeCoffeeName(employee.lastName) === normalizeCoffeeName(lastName))
    if (duplicate) throw new Error('Такой сотрудник уже есть')
    const employee: Employee = { id: uid(), firstName: firstName.trim(), lastName: lastName.trim(), active: true, createdAt: new Date().toISOString(), isDemo }
    await db.employees.add(employee)
    await audit('create', 'employee', employee.id, `Добавлен сотрудник ${lastName} ${firstName}`, isDemo)
    return employee
  })
}

export async function toggleEmployee(id: string) {
  await db.transaction('rw', db.employees, db.auditEvents, async () => {
    const employee = await db.employees.get(id)
    if (!employee) throw new Error('Сотрудник не найден')
    await db.employees.update(id, { active: !employee.active })
    await audit('update', 'employee', id, employee.active ? 'Сотрудник отключён' : 'Сотрудник включён', employee.isDemo)
  })
}

export interface NewLotInput {
  priority?: number
  moySkladProductId?: string
  country: string
  name: string
  roastDate: string
  weightKg: number
  degassingDays: number
  responsibleId?: string
  comment?: string
  allocations: Array<{ formatId: FormatId; purpose: string; weightKg: number; degassingDays?: number; comment?: string }>
}

function lotIdentity(input: Pick<NewLotInput, 'country' | 'name' | 'comment'>) {
  if (!input.country.trim() || !input.name.trim()) throw new Error('Укажите страну и название лота')
  return { country: input.country.trim(), name: input.name.trim(), comment: input.comment }
}

function lotFields(input: NewLotInput) {
  const identity = lotIdentity(input)
  if (!isCalendarDate(input.roastDate)) throw new Error('Укажите корректную дату обжарки')
  assertDegassingDays(input.degassingDays)
  if (!input.allocations.length) throw new Error('Добавьте хотя бы одно назначение')
  const allocationError = validateAllocations(input.weightKg, input.allocations)
  if (allocationError) throw new Error(allocationError)
  return { ...identity, roastDate: input.roastDate, weightKg: input.weightKg, degassingDays: input.degassingDays, responsibleId: input.responsibleId }
}

async function lotAllocations(lot: CoffeeLot, input: NewLotInput, settings: AppSettings, current: LotAllocation[] = []) {
  if (input.responsibleId && !(await db.employees.get(input.responsibleId))?.active) throw new Error('Выберите активного ответственного')
  return input.allocations.map((item, position): LotAllocation => {
    if (item.degassingDays !== undefined) assertDegassingDays(item.degassingDays)
    if (!purposesForFormat(item.formatId, settings.purposes).includes(item.purpose)) throw new Error('Выберите назначение для каждого формата')
    return { ...item, position, id: current[position]?.id ?? uid(), lotId: lot.id, isDemo: lot.isDemo }
  })
}

function lotProduct(settings: AppSettings, requested?: string, previous?: CoffeeLot) {
  if (!requested || previous?.moySkladProductId === requested) return {}
  if (previous?.moySkladProductId) throw new Error('У лота уже есть привязка к товару МоегоСклада')
  if (!previous && settings.moySkladExcludedProducts?.includes(requested)) throw new Error('Товар исключён из создания лотов в настройках МоегоСклада')
  const product = settings.moySkladCatalog?.products.find(row => row.id === requested && row.active && row.categories.includes('drips'))
  if (!product) throw new Error('Выберите активный товар-дрип из словаря МоегоСклада')
  return { moySkladProductId: product.id, moySkladProductName: product.name }
}

export async function createLot(input: NewLotInput, isDemo = false): Promise<CoffeeLot> {
  return db.transaction('rw', allTables(), async () => {
    const settings = await getSettings()
    if (!isDemo && !input.moySkladProductId) throw new Error('Выберите дрип из словаря МоегоСклада')
    const product = lotProduct(settings, input.moySkladProductId)
    const lot: CoffeeLot = { id: uid(), ...lotFields({ ...input, name: product.moySkladProductName ?? input.name }),
      ...product, createdAt: new Date().toISOString(), isDemo }
    const allocations = await lotAllocations(lot, input, settings)
    const tasks = buildProductionTasks(lot, allocations, settings, scheduleDegassing)
      .map((task) => ({ ...task, responsibleId: lot.responsibleId, isDemo }))
    await db.lots.add(lot)
    await db.allocations.bulkAdd(allocations)
    for (const task of tasks) task.priority = taskPriority(input.priority)
    await db.productionTasks.bulkAdd(tasks)
    for (const task of tasks) await warnAboutSchedule(lot, task, settings)
    await audit('create', 'lot', lot.id, `Создан лот ${lot.country} / ${lot.name}, ${lot.weightKg} кг`, isDemo)
    return lot
  })
}

async function readLotActivity(lotId: string) {
  const [tasks, entries, inventory] = await Promise.all([
    db.productionTasks.where('lotId').equals(lotId).toArray(),
    db.productionEntries.filter((entry) => entry.lotId === lotId).first(),
    db.inventory.where('sourceLotId').equals(lotId).toArray(),
  ])
  const expected = tasks.length
    ? await db.expectedReservations.where('productionTaskId').anyOf(tasks.map(({ id }) => id)).first() : undefined
  return { tasks, inventory, expected, hasActivity: lotHasProductionActivity(tasks, Boolean(entries), inventory.length > 0) }
}

async function updateLotLabels(lot: CoffeeLot, inventory: InventoryLot[]) {
  const labels = { country: lot.country, coffeeName: lot.name }
  await db.inventory.bulkPut(inventory.map((item) => ({
    ...item, ...labels, moySkladProductId: lot.moySkladProductId ?? item.moySkladProductId,
  })))
}

export async function updateLot(lotId: string, input: Pick<NewLotInput, 'country' | 'name' | 'comment' | 'moySkladProductId'> | NewLotInput) {
  await db.transaction('rw', allTables(), async () => {
    const previous = await db.lots.get(lotId)
    if (!previous) throw new Error('Лот не найден')
    const { tasks, inventory } = await readLotActivity(lotId)
    const settings = await getSettings()
    const product = lotProduct(settings, input.moySkladProductId, previous)
    const identity = lotIdentity({ ...input, country: previous.country, name: product.moySkladProductName ?? previous.name })
    const renamed = previous.name !== identity.name
    let lot = { ...previous, ...identity, ...product }
    if ('allocations' in input) {
      lot = { ...previous, ...lotFields({ ...input, ...identity }), ...product }
      const current = (await db.allocations.where('lotId').equals(lotId).toArray()).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      const allocations = await lotAllocations(lot, input, settings, current)
      const byFormat = new Map(tasks.map((task) => [task.formatId, task]))
      const byPurpose = new Map(tasks.map((task) => [productionTaskKey(task), task]))
      const usedTaskIds = new Set<string>()
      const planningSettings = { ...settings, formats: settings.formats.map((item) => ({
        ...item, coefficient: byFormat.get(item.id)?.coefficientSnapshot ?? item.coefficient,
      })) }
      const entries = await db.productionEntries.filter((entry) => entry.lotId === lotId).toArray()
      const expectedRows = tasks.length
        ? await db.expectedReservations.where('productionTaskId').anyOf(tasks.map(({ id }) => id)).toArray() : []
      const assemblyNames = new Map((await db.assemblyTasks.bulkGet([...new Set(expectedRows.map((row) => row.assemblyTaskId))]))
        .flatMap((task) => task ? [[task.id, task.name] as const] : []))
      const label = purposeLabeler(settings.purposes)
      const formatName = (formatId: FormatId) => settings.formats.find((item) => item.id === formatId)?.name ?? formatId
      const taskTitle = (task: Pick<ProductionTask, 'formatId' | 'purpose'>) =>
        [formatName(task.formatId), task.purpose ? label(task.purpose) : undefined].filter(Boolean).join(' · ')
      const nextTasks: ProductionTask[] = []
      for (const task of buildProductionTasks(lot, allocations, planningSettings, scheduleDegassing)) {
        const previousTask = byPurpose.get(productionTaskKey(task)) ?? byPurpose.get(productionTaskKey({ formatId: task.formatId }))
        const old = previousTask && !usedTaskIds.has(previousTask.id) ? previousTask : undefined
        if (old) usedTaskIds.add(old.id)
        const coefficient = old?.coefficientSnapshot ?? task.coefficientSnapshot!
        const plannedQuantity = allocations.filter((allocation) => matchesTaskAllocation(task, allocation))
          .reduce((sum, allocation) => sum + plannedOutput(allocation.weightKg, coefficient), 0)
        if (!Number.isSafeInteger(plannedQuantity)) throw new Error('Слишком большое плановое количество')
        const taskEntries = old ? entries.filter((entry) => entry.taskId === old.id) : []
        let status: ProductionTask['status'] = old?.status === 'cancelled' ? 'cancelled' : 'open'
        let schedule = { readyDate: task.readyDate, plannedDate: task.plannedDate, buDate: task.buDate, actualDegassingDays: task.actualDegassingDays, scheduleDecision: task.scheduleDecision }
        let approved = old && sameSchedule(old, task) ? old.approved : task.approved
        if (old) {
          // Факты не переписываются: новый план и вес должны их покрывать.
          if (plannedQuantity < old.producedQuantity) {
            throw new Error(`Нельзя уменьшить план ниже уже изготовленного по задаче «${taskTitle(old)}»: изготовлено ${old.producedQuantity} шт., новый план — ${plannedQuantity} шт. Увеличьте вес или измените раскладку.`)
          }
          const historicalWeight = taskEntries.reduce((sum, entry) => sum + entry.quantity * entry.coefficientSnapshot, 0)
          const historicalQuantity = taskEntries.reduce((sum, entry) => sum + entry.quantity, 0)
          const unrecordedQuantity = Math.max(0, old.producedQuantity - historicalQuantity)
          const consumedWeight = historicalWeight + unrecordedQuantity * coefficient + old.writtenOffKg
          if (task.sourceWeightKg + 1e-9 < consumedWeight) {
            throw new Error(`Нельзя уменьшить вес задачи «${taskTitle(old)}» ниже уже израсходованного кофе: выпущено ${old.producedQuantity} шт. и списано ${kilograms(old.writtenOffKg)}, новый вес — ${kilograms(task.sourceWeightKg)}.`)
          }
          const formatDef = settings.formats.find((item) => item.id === old.formatId)
          const remainder = formatDef
            ? remainingCoffee({ ...task, coefficientSnapshot: coefficient, producedQuantity: old.producedQuantity, writtenOffKg: old.writtenOffKg }, formatDef, taskEntries)
            : 0
          status = old.status === 'cancelled' ? 'cancelled'
            : (old.producedQuantity >= plannedQuantity || remainder <= 1e-9 ? 'completed' : 'open')
          const keepHistory = old.status !== 'open' && status !== 'open'
          if (keepHistory) {
            schedule = { readyDate: old.readyDate, plannedDate: old.plannedDate, buDate: old.buDate, actualDegassingDays: old.actualDegassingDays, scheduleDecision: old.scheduleDecision }
            approved = old.approved
          } else {
            if (old.inBU) {
              // Упаковано в Б/у: дату упаковки не переписываем, перенос подтверждается заново.
              schedule = { ...schedule, buDate: old.buDate, ...(schedule.scheduleDecision === 'bu' ? { scheduleDecision: 'move' as const } : {}) }
            }
            approved = sameSchedule(old, schedule) ? old.approved : schedule.scheduleDecision === 'none'
          }
        }
        const nextTask: ProductionTask = {
          ...task, priority: taskPriority(old?.priority ?? input.priority), coefficientSnapshot: coefficient, plannedQuantity, id: old?.id ?? task.id, createdAt: old?.createdAt ?? task.createdAt,
          producedQuantity: old?.producedQuantity ?? 0, writtenOffKg: old?.writtenOffKg ?? 0,
          ...schedule, approved, status, inBU: old?.inBU ?? false, responsibleId: lot.responsibleId, isDemo: lot.isDemo,
        }
        const claims = expectedRows.filter((row) => row.productionTaskId === (old?.id ?? task.id))
        if (claims.length && (!old || nextTask.plannedDate > old.plannedDate || !nextTask.approved ||
          (nextTask.scheduleDecision === 'bu' && !nextTask.inBU) || !fitsExpectedReservations(nextTask, settings, allocations, taskEntries, claims))) {
          const names = [...new Set(claims.map((claim) => assemblyNames.get(claim.assemblyTaskId) ?? 'Задание сборки'))]
          throw new Error(`Подтверждённые ожидаемые резервы сборки не выполняются: ${names.map((name) => `«${name}»`).join(', ')} по задаче «${taskTitle(nextTask)}». Сначала пересмотрите резерв или измените раскладку.`)
        }
        nextTasks.push(nextTask)
      }
      const nextById = new Map(nextTasks.map((task) => [task.id, task]))
      const obsolete = tasks.filter((task) => !nextById.has(task.id))
      const obsoleteWithFacts = obsolete.filter((task) => task.producedQuantity > 0 || task.writtenOffKg > 0 || task.inBU
        || task.status === 'completed' || entries.some((entry) => entry.taskId === task.id))
      if (obsoleteWithFacts.length) {
        const details = obsoleteWithFacts.map((task) =>
          `«${taskTitle(task)}»: выпущено ${task.producedQuantity} шт., списано ${kilograms(task.writtenOffKg)}`).join('; ')
        throw new Error(`Нельзя убрать назначение с фактическими операциями (${details}). Сначала приведите связанные данные в согласованное состояние.`)
      }
      const obsoleteClaims = expectedRows.filter((row) => obsolete.some((task) => task.id === row.productionTaskId))
      if (obsoleteClaims.length) {
        const names = [...new Set(obsoleteClaims.map((claim) => assemblyNames.get(claim.assemblyTaskId) ?? 'Задание сборки'))]
        throw new Error(`Нельзя убрать задачу, на которую опирается подтверждённый ожидаемый резерв сборки: ${names.map((name) => `«${name}»`).join(', ')}. Сначала пересмотрите резерв.`)
      }
      const oldById = new Map(tasks.map((task) => [task.id, task]))
      await db.allocations.bulkDelete(current.slice(allocations.length).map(({ id }) => id))
      await db.allocations.bulkPut(allocations)
      await db.productionTasks.bulkDelete(obsolete.map(({ id }) => id))
      await db.productionTasks.bulkPut(nextTasks)
      for (const task of tasks) {
        const next = nextById.get(task.id)
        if (!next || renamed || !sameSchedule(task, next)) await readScheduleWarnings(task.id, ['calendar', 'bu'])
      }
      for (const task of nextTasks) {
        const old = oldById.get(task.id)
        if (!task.approved && (!old || renamed || !sameSchedule(old, task))) await warnAboutSchedule(lot, task, settings)
      }
    }
    if (renamed || product.moySkladProductId) await updateLotLabels(lot, inventory)
    await db.lots.put(lot)
    await audit('update', 'lot', lotId, `Изменён лот ${lot.country} / ${lot.name}${'allocations' in input ? ' · план пересчитан' : ''}`, lot.isDemo)
  })
}

export async function deleteLot(lotId: string) {
  await db.transaction('rw', allTables(), async () => {
    const lot = await db.lots.get(lotId)
    if (!lot) throw new Error('Лот не найден')
    const { tasks, expected, hasActivity } = await readLotActivity(lotId)
    if (expected) throw new Error('Под выпуск этого лота уже подтверждён резерв сборки')
    if (hasActivity) throw new Error('У лота есть выпуск, списание, упаковка в Б/у или партия на стоке')
    await db.allocations.where('lotId').equals(lotId).delete()
    await db.productionTasks.bulkDelete(tasks.map(({ id }) => id))
    await db.warnings.filter((warning) => warning.lotId === lotId && !warning.read).modify({ read: true })
    await db.lots.delete(lotId)
    await audit('delete', 'lot', lotId, `Удалён лот ${lot.country} / ${lot.name}`, lot.isDemo)
  })
}

async function warnAboutSchedule(lot: CoffeeLot, task: ProductionTask, settings: AppSettings) {
  const warning = productionScheduleWarning(lot, task, purposeLabeler(settings.purposes))
  if (warning) await warn(warning.type, warning.message, { lotId: lot.id, taskId: task.id }, lot.isDemo)
}

async function readScheduleWarnings(taskId: string, types: Array<'calendar' | 'bu'>) {
  await db.warnings.filter((warning) => warning.taskId === taskId && types.some((type) => type === warning.type)).modify({ read: true })
}

async function rescheduleProductionTask(task: ProductionTask, lot: CoffeeLot, allocations: LotAllocation[], settings: AppSettings) {
  const relevant = allocations.filter((item) => matchesTaskAllocation(task, item))
  if (!relevant.length) return
  const schedule = plannedTaskSchedule(lot, relevant, settings, scheduleDegassing)
  if (task.inBU) {
    schedule.buDate = task.buDate
    if (schedule.scheduleDecision === 'bu') schedule.scheduleDecision = 'move'
    if (schedule.plannedDate === task.plannedDate) return
  }
  if (schedule.readyDate === task.readyDate && schedule.plannedDate === task.plannedDate && schedule.buDate === task.buDate && schedule.scheduleDecision === task.scheduleDecision) return
  const approved = schedule.scheduleDecision === 'none'
  if ((!approved || schedule.plannedDate > task.plannedDate) && await db.expectedReservations.where('productionTaskId').equals(task.id).first()) {
    throw new Error('Сначала пересмотрите ожидаемый резерв сборки перед переносом выпуска')
  }
  await db.productionTasks.update(task.id, { ...schedule, approved })
  await readScheduleWarnings(task.id, ['calendar', 'bu'])
  await warnAboutSchedule(lot, { ...task, ...schedule, approved }, settings)
}

export async function updateLotDegassing(lotId: string, days: number, allocationDays: Record<string, number | undefined>) {
  assertDegassingDays(days)
  await db.transaction('rw', allTables(), async () => {
    const lot = await db.lots.get(lotId)
    if (!lot) throw new Error('Лот не найден')
    const allocations = await db.allocations.where('lotId').equals(lotId).toArray()
    const tasks = await db.productionTasks.where('lotId').equals(lotId).toArray()
    const settings = await getSettings()
    const nextAllocations = allocations.map((item) => {
      const degassingDays = Object.hasOwn(allocationDays, item.id) ? allocationDays[item.id] : item.degassingDays
      if (degassingDays !== undefined) assertDegassingDays(degassingDays)
      return { ...item, degassingDays }
    })
    const changedAllocations = allocations.filter((item, index) =>
      (item.degassingDays ?? lot.degassingDays) !== (nextAllocations[index].degassingDays ?? days))
    const changedTasks = tasks.filter((task) => changedAllocations.some((item) => matchesTaskAllocation(task, item)))
    if (changedTasks.some((task) => task.status !== 'open' || task.producedQuantity > 0 || task.inBU)) throw new Error('Нельзя изменить срок назначения после изготовления или упаковки в Б/у')
    const updated = { ...lot, degassingDays: days }
    await db.lots.put(updated)
    await db.allocations.bulkPut(nextAllocations)
    for (const task of changedTasks) {
      await rescheduleProductionTask(task, updated, nextAllocations, settings)
    }
    await audit('schedule', 'lot', lot.id, `Изменён срок дегазации: ${lot.country} / ${lot.name}`, lot.isDemo)
  })
}

export async function updateProductionCalendar(change: CalendarSource | { day: string; mode: 'working' | 'closed' | 'default' }) {
  await db.transaction('rw', allTables(), async () => {
    const settings = { ...await getSettings() }
    if ('day' in change) {
      const { day, mode } = change
      if (!isCalendarDate(day)) throw new Error('Укажите корректную дату')
      settings.nonWorkingDays = settings.nonWorkingDays.filter((item) => item !== day)
      settings.workingOverrides = settings.workingOverrides.filter((item) => item !== day)
      if (mode === 'working') settings.workingOverrides.push(day)
      if (mode === 'closed') settings.nonWorkingDays.push(day)
    } else {
      settings.calendarSource = parseCalendarSource(change)
    }
    await updateSettings(settings)
    const tasks = await db.productionTasks.where('status').equals('open').filter((task) => task.producedQuantity === 0).toArray()
    const lotIds = [...new Set(tasks.map((task) => task.lotId))]
    const lots = new Map((await db.lots.bulkGet(lotIds)).flatMap((lot) => lot ? [[lot.id, lot] as const] : []))
    const allocations = new Map<string, LotAllocation[]>()
    for (const item of await db.allocations.where('lotId').anyOf(lotIds).toArray()) {
      const items = allocations.get(item.lotId)
      if (items) items.push(item)
      else allocations.set(item.lotId, [item])
    }
    for (const task of tasks) {
      const lot = lots.get(task.lotId)
      if (lot) await rescheduleProductionTask(task, lot, allocations.get(lot.id) ?? [], settings)
    }
  })
}

export async function setProductionPriority(taskId: string, value: number) {
  if (!hasAdminSession()) throw new Error('Изменить приоритет может только администратор')
  const priority = taskPriority(value)
  await db.transaction('rw', allTables(), async () => {
    const task = await db.productionTasks.get(taskId)
    if (!task || task.status !== 'open') throw new Error('Задача недоступна')
    if (taskPriority(task.priority) === priority) return
    await db.productionTasks.update(taskId, { priority })
    await audit('update', 'production', taskId, `Приоритет: ${taskPriority(task.priority)} → ${priority}`, task.isDemo)
  })
}

export async function approveSchedule(taskId: string) {
  await db.transaction('rw', allTables(), async () => {
    const task = await db.productionTasks.get(taskId)
    if (!task || task.status !== 'open') throw new Error('Задача недоступна')
    if (task.approved) return
    await db.productionTasks.update(taskId, { approved: true })
    if (task.scheduleDecision === 'move') await readScheduleWarnings(taskId, ['calendar'])
    await audit('approve', 'production', taskId, task.scheduleDecision === 'bu' ? 'Упаковка в Б/у согласована' : 'Производственная дата подтверждена администратором', task.isDemo)
  })
}

export async function markBU(taskId: string) {
  await db.transaction('rw', allTables(), async () => {
    const task = await db.productionTasks.get(taskId)
    if (!task || task.status !== 'open' || task.scheduleDecision !== 'bu') throw new Error('Задача упаковки в Б/у недоступна')
    if (!task.approved) throw new Error('Сначала подтвердите упаковку в Б/у')
    if (task.inBU) return
    await db.productionTasks.update(taskId, { inBU: true })
    await readScheduleWarnings(taskId, ['bu'])
    await audit('update', 'production', taskId, 'Выполнена операция «Запаковать в Б/у»', task.isDemo)
  })
}

export async function warnAdmin(taskId: string, message: string) {
  if (!message.trim()) throw new Error('Напишите сообщение администратору')
  await db.transaction('rw', [db.assemblyTasks, db.warnings], async () => {
    const task = await db.assemblyTasks.get(taskId)
    if (!task || !['confirmed', 'partial', 'transferred'].includes(task.status)) throw new Error('Задание недоступно')
    await warn('employee', message.trim(), { taskId }, task.isDemo)
  })
}

export function tasksToTransfer(tasks: AssemblyTask[], date: string) {
  return tasks.filter((task) => task.productionDate <= date && ['confirmed', 'partial', 'transferred'].includes(task.status) && task.completedQuantity < task.plannedQuantity)
}

export function summarizeAssembly(tasks: AssemblyTask[], reports: AssemblyReport[], date: string): DailyReport['assembled'] {
  return summarizeAssemblyDay(tasks, reports, date)
}

export async function closeProductionDay(date = today(), decisions: ShiftCloseDecision[] = []) {
  void date
  void decisions
  // Закрытие смены отключено: открытые задания остаются в работе и переходят
  // на следующий день сами. Старые архивы dailyReports продолжают читаться.
  throw new Error('Закрытие смены отключено: открытые задания переходят на следующий день автоматически')
}

export async function addPurpose(rawName: string): Promise<PurposeUsage | undefined> {
  if (!hasAdminSession()) throw new Error('Добавить назначение может только администратор')
  if (typeof rawName !== 'string') throw new Error('Укажите название назначения')
  const name = rawName.trim()
  return db.transaction('rw', allTables(), async () => {
    const settings = await getSettings()
    const error = validatePurposeName(settings.purposes, undefined, name)
    if (error) throw new Error(error)
    const key = `custom-${uid()}`
    await db.settings.put({ ...settings, purposes: [...settings.purposes, { key, name }], updatedAt: new Date().toISOString() })
    await audit('create', 'purpose', key, `Добавлено назначение «${name}»`)
    return purposeUsage(await readAppSnapshot(), key)
  })
}

export async function renamePurpose(key: string, rawName: string): Promise<PurposeUsage> {
  if (!hasAdminSession()) throw new Error('Переименовать назначение может только администратор')
  if (typeof key !== 'string' || typeof rawName !== 'string') throw new Error('Укажите назначение и новое название')
  const name = rawName.trim()
  return db.transaction('rw', allTables(), async () => {
    const settings = await getSettings()
    const current = settings.purposes.find((item) => item.key === key)
    if (!current) throw new Error('Назначение не найдено')
    const error = validatePurposeName(settings.purposes, key, name)
    if (error) throw new Error(error)
    const usage = purposeUsage(await readAppSnapshot(), key)
    if (current.name === name) return usage
    await db.settings.put({
      ...settings, purposes: settings.purposes.map((item) => item.key === key ? { ...item, name } : item),
      updatedAt: new Date().toISOString(),
    })
    const reservations = usage.reservations + usage.expectedReservations
    await audit('rename', 'purpose', key,
      `Назначение «${current.name}» переименовано в «${name}». Затронуто: лотов ${usage.lots}, задач ${usage.tasks}, строк стока ${usage.inventory}, резервов ${reservations}`)
    return usage
  })
}

function referencesDemo(value: unknown, demoIds: Set<string>): boolean {
  if (Array.isArray(value)) return value.some((item) => referencesDemo(item, demoIds))
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, field]) => {
    if (key.endsWith('Id') && typeof field === 'string') return demoIds.has(field)
    return referencesDemo(field, demoIds)
  })
}

export async function clearDemoData() {
  await db.transaction('rw', allTables(), async () => {
    const names = tableNames.filter((name) => name !== 'settings')
    const tables = await Promise.all(names.map(async (name) => ({
      name,
      rows: await db.table<{ id: string; isDemo?: boolean }, string>(name).toArray(),
    })))
    const demoIds = new Set(tables.flatMap(({ rows }) => rows.filter((row) => row.isDemo).map((row) => row.id)))
    const tasks = await db.assemblyTasks.toArray()
    const plansWithDemo = new Set(tasks.filter((task) => task.isDemo).map((task) => task.planId))
    for (const task of tasks) if (!task.isDemo) plansWithDemo.delete(task.planId)
    for (const id of plansWithDemo) demoIds.add(id)
    const journalTables = new Set<string>(['adjustments', 'auditEvents', 'warnings'])
    for (const { name, rows } of tables) {
      if (journalTables.has(name) || name === 'dailyReports') continue
      if (rows.some((row) => !demoIds.has(row.id) && referencesDemo(row, demoIds))) {
        throw new Error('Демо используется в рабочих операциях. Очистка прервана, чтобы сохранить связанные данные.')
      }
    }
    await db.dailyReports.toCollection().modify((report) => {
      report.produced = report.produced.filter((entry) => !demoIds.has(entry.id) && !referencesDemo(entry, demoIds))
      report.assembled = report.assembled.filter((entry) => !demoIds.has(entry.taskId))
      report.warnings = report.warnings.filter((entry) => !demoIds.has(entry.id) && !referencesDemo(entry, demoIds))
    })
    for (const { name, rows } of tables) {
      const ids = rows.filter((row) => demoIds.has(row.id)
        || (journalTables.has(name) && referencesDemo(row, demoIds))).map((row) => row.id)
      if (ids.length) await db.table(name).bulkDelete(ids)
    }
  })
}

export async function seedDemoData() {
  await db.transaction('rw', allTables(), async () => {
    if ((await db.lots.filter((lot) => Boolean(lot.isDemo)).count()) > 0) throw new Error('Демонстрационные данные уже добавлены')
    const employees = await db.employees.toArray()
    async function demoEmployee(firstName: string, lastName: string) {
      let candidate = lastName
      let suffix = 1
      while (employees.some((item) => normalizeCoffeeName(item.firstName) === normalizeCoffeeName(firstName)
        && normalizeCoffeeName(item.lastName) === normalizeCoffeeName(candidate))) {
        candidate = `${lastName} (демо ${suffix++})`
      }
      return addEmployee(firstName, candidate, true)
    }
    const first = await demoEmployee('Анна', 'Иванова')
    await demoEmployee('Мария', 'Петрова')
    const coffees = [['Эфиопия', 'Гуджи'], ['Колумбия', 'Уила'], ['Бразилия', 'Серрадо'], ['Кения', 'Ньери']]
    const settings = await getSettings()
    const catalogProducts: MoySkladProduct[] = [...(settings.moySkladCatalog?.products ?? [])]
    let catalogChanged = false
    function ensureDemoProduct(name: string, category: 'drips' | 'sets', id: string, group = 'Демо') {
      const existing = catalogProducts.find((product) => product.name === name && product.active && product.categories.includes(category))
      if (existing) return existing
      const product: MoySkladProduct = {
        id, name, article: '', group, unit: 'шт.', type: 'product', categories: [category], active: true,
      }
      catalogProducts.push(product)
      catalogChanged = true
      return product
    }
    const setProduct = ensureDemoProduct('Восточная коллекция ×16', 'sets', 'dddddddd-dddd-4ddd-8ddd-000000000010')
    const demoCoffees = coffees.map(([country, name], index) => ({
      country, name, product: ensureDemoProduct(name, 'drips', `dddddddd-dddd-4ddd-8ddd-00000000000${index + 1}`),
    }))
    if (catalogChanged) {
      await db.settings.put({ ...settings, moySkladCatalog: { updatedAt: new Date().toISOString(), products: catalogProducts } })
    }
    const roastDate = format(addDays(new Date(), -7), 'yyyy-MM-dd')
    const coefficient = settings.formats.find((format) => format.id === 'drip')?.coefficient ?? 0.0121
    const weightKg = Math.max(2.5, coefficient * 100)
    const items: CompositionItem[] = []
    for (const { country, name, product } of demoCoffees) {
      const lot = await createLot({ country, name, moySkladProductId: product.id, roastDate, weightKg, degassingDays: 3, responsibleId: first.id, allocations: [{ formatId: 'drip', purpose: 'x16', weightKg }] }, true)
      const task = await db.productionTasks.where('lotId').equals(lot.id).first()
      if (!task) throw new Error('Не удалось создать демонстрационную задачу')
      if (!task.approved) await approveSchedule(task.id)
      if (task.scheduleDecision === 'bu') await markBU(task.id)
      await produce(task.id, task.plannedQuantity, first.id, 'Демонстрационное изготовление', true)
      items.push({ id: uid(), country, coffeeName: name, formatId: 'drip', quantityPerSet: 4, moySkladProductId: product.id })
    }
    await db.importedCompositions.add({ id: uid(), sheetConnectionId: 'demo', sheetName: '×16', column: 1, name: 'Восточная коллекция ×16', kind: 'x16', moySkladProductId: setProduct.id, items, enabled: true, metadata: { Источник: 'Демонстрационные данные' }, importedAt: new Date().toISOString(), isDemo: true })
  })
}
