import { readAssemblyDay } from '@/persistence/assemblyDay'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adminSessionKey } from '@/domain/adminSession'
import { buildShiftDayReport } from '@/domain/shiftReport'
import { DEFAULT_SETTINGS, type AssemblyReport, type AssemblyTask, type DailyReport, type ManualComposition, type ProductionEntry } from '@/domain/types'
import { addCalendarDays, assemblyReportDateBounds, isAllowedAssemblyReportDate, productionEntryDay, workshopToday } from '@/domain/workshopDay'
import { db } from '@/persistence/db'
import { addEmployee, approveSchedule, closeProductionDay, confirmAssemblyPlan, correctAssemblyReport, produce, reportAssembly } from '@/persistence/repository'
import { createTestAssemblyPlan as createAssemblyPlan, createTestLot as createLot } from './catalogFixture'

const at = (iso: string) => new Date(iso)
const assertAdmin = () => vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === adminSessionKey ? 'yes' : null })

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) await table.clear()
    await db.settings.put({ ...DEFAULT_SETTINGS, nonWorkingDays: [], workingOverrides: [] })
  })
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('календарный день цеха', () => {
  it('переводит полночь по Москве отдельно от UTC', () => {
    expect(workshopToday(at('2026-12-24T20:59:59.000Z'))).toBe('2026-12-24')
    expect(workshopToday(at('2026-12-24T21:00:00.000Z'))).toBe('2026-12-25')
    expect(addCalendarDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('разрешает сборке только сегодня и вчера, включая выходные и границу года', () => {
    expect(assemblyReportDateBounds(at('2026-12-26T10:00:00+03:00'))).toEqual({ today: '2026-12-26', yesterday: '2026-12-25' })
    expect(isAllowedAssemblyReportDate('2026-12-26', at('2026-12-26T10:00:00+03:00'))).toBe(true)
    expect(isAllowedAssemblyReportDate('2026-12-25', at('2026-12-26T10:00:00+03:00'))).toBe(true)
    expect(isAllowedAssemblyReportDate('2026-12-24', at('2026-12-26T10:00:00+03:00'))).toBe(false)
    expect(isAllowedAssemblyReportDate('2027-01-01', at('2027-01-01T00:30:00+03:00'))).toBe(true)
    expect(isAllowedAssemblyReportDate('2026-12-31', at('2027-01-01T00:30:00+03:00'))).toBe(true)
    expect(isAllowedAssemblyReportDate('2026-12-30', at('2027-01-01T00:30:00+03:00'))).toBe(false)
  })
})

describe('смена без закрытия', () => {
  it('выпуск записывает фактический день и остаётся доступен на следующий день с прежним ID', async () => {
    assertAdmin()
    vi.setSystemTime(at('2026-12-24T07:00:00.000Z'))
    const employee = await addEmployee('Анна', 'Иванова')
    const lot = await createLot({
      country: 'Эфиопия', name: 'Гуджи', roastDate: '2026-12-20', degassingDays: 3, weightKg: 1.21,
      allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 1.21 }],
    })
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    if (!task.approved) await approveSchedule(task.id)
    const receipt = await produce(task.id, 25, employee.id)
    expect(receipt.task.producedQuantity).toBe(25)
    const first = (await db.productionEntries.toArray())[0]
    expect(first).toMatchObject({ quantity: 25, productionDate: '2026-12-24' })
    expect(first.createdAt).toBe('2026-12-24T07:00:00.000Z')

    vi.setSystemTime(at('2026-12-25T07:00:00.000Z'))
    const afterMidnight = await db.productionTasks.get(task.id)
    expect(afterMidnight).toMatchObject({ id: task.id, plannedQuantity: 100, producedQuantity: 25, status: 'open', plannedDate: task.plannedDate })
    await produce(task.id, 5, employee.id)
    const entries = await db.productionEntries.toArray()
    expect(entries.map(productionEntryDay).sort()).toEqual(['2026-12-24', '2026-12-25'])
    expect(entries.find((entry) => entry.quantity === 5)?.createdAt).toBe('2026-12-25T07:00:00.000Z')
  })

  it('не выпускает продукцию по будущей задаче', async () => {
    assertAdmin()
    vi.setSystemTime(at('2026-12-24T07:00:00.000Z'))
    const employee = await addEmployee('Анна', 'Иванова')
    const lot = await createLot({
      country: 'Эфиопия', name: 'Гуджи', roastDate: '2026-12-20', degassingDays: 3, weightKg: 1.21,
      allocations: [{ formatId: 'drip', purpose: 'x16', weightKg: 1.21 }],
    })
    const task = (await db.productionTasks.where('lotId').equals(lot.id).first())!
    await db.productionTasks.update(task.id, { plannedDate: '2026-12-26' })
    await expect(produce(task.id, 1, employee.id)).rejects.toThrow('ещё не доступна')
    expect(await db.productionEntries.count()).toBe(0)
    expect(await db.inventory.count()).toBe(0)
  })

  it('отклоняет старую операцию закрытия смены для администратора и не меняет данные', async () => {
    assertAdmin()
    vi.setSystemTime(at('2026-12-24T07:00:00.000Z'))
    await db.productionDays.put({ id: 'legacy', date: '2026-12-23', status: 'closed', closedAt: '2026-12-23T18:00:00.000Z' })
    await expect(closeProductionDay('2026-12-24')).rejects.toThrow('отключено')
    expect(await db.dailyReports.count()).toBe(0)
    expect(await db.productionDays.where('date').equals('2026-12-24').count()).toBe(0)
    expect((await db.productionDays.get('legacy'))?.status).toBe('closed')
  })
})

async function assemblyFixture(quantity = 10, jointAssembly = false) {
  const employee = await addEmployee('Анна', 'Иванова')
  const now = new Date().toISOString()
  const lot = await createLot({
    country: 'Эфиопия', name: 'Гуджи', roastDate: '2026-12-20', degassingDays: 3, weightKg: 1.452,
    allocations: [{ formatId: 'drip', purpose: 'x6', weightKg: 1.452 }],
  })
  const production = (await db.productionTasks.where('lotId').equals(lot.id).first())!
  if (!production.approved) await approveSchedule(production.id)
  await produce(production.id, 120, employee.id)
  const [stock] = await db.inventory.toArray()
  const productId = stock.moySkladProductId
  const composition: ManualComposition = {
    id: 'composition', name: 'Гуджи ×6', kind: 'x6', enabled: true, createdAt: now,
    items: [{ id: 'guji', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip', quantityPerSet: 6, moySkladProductId: productId }],
  }
  await db.manualCompositions.put(composition)
  const planId = await createAssemblyPlan([{ composition, quantity, jointAssembly }], '2026-12-24')
  const task = (await db.assemblyTasks.where('planId').equals(planId).first())!
  await confirmAssemblyPlan(planId)
  return { employee, task, stock }
}

describe('дата сборки и отчёт дня', () => {
  it('сохраняет движения и резерв при исправлении вчерашнего факта и продолжении сегодня', async () => {
    assertAdmin()
    vi.setSystemTime(at('2026-12-24T07:00:00Z'))
    const { task, employee, stock } = await assemblyFixture()
    expect(await db.inventoryTransactions.toArray()).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'receipt', quantity: 120 }),
      expect.objectContaining({ type: 'reserve', quantity: 60 }),
    ]))
    const before = await db.inventoryTransactions.count()
    const failure = vi.spyOn(db.assemblyReports, 'add').mockRejectedValueOnce(new Error('Ошибка записи'))
    try {
      await expect(reportAssembly(task.id, employee.id, 4)).rejects.toThrow('Ошибка записи')
    } finally {
      failure.mockRestore()
    }
    expect(await db.inventoryTransactions.count()).toBe(before)
    expect(await db.inventory.get(stock.id)).toMatchObject({ quantity: 120, reserved: 60 })
    expect(await db.assemblyReports.count()).toBe(0)
    const first = await reportAssembly(task.id, employee.id, 4)
    vi.setSystemTime(at('2026-12-25T07:00:00Z'))
    await correctAssemblyReport(first.id, 2, 'Пересчёт', { expectedQuantity: 4 })
    await expect(correctAssemblyReport(first.id, 1, 'Поздняя правка', { expectedQuantity: 4 })).rejects.toThrow('уже изменился')
    await reportAssembly(task.id, employee.id, 3)
    expect(await db.assemblyReports.orderBy('createdAt').toArray()).toMatchObject([
      { productionDate: '2026-12-24', quantity: 2, previousQuantity: 4 },
      { productionDate: '2026-12-25', quantity: 3 },
    ])
    expect(await db.assemblyTasks.get(task.id)).toMatchObject({ completedQuantity: 5, status: 'partial' })
    expect(await db.inventory.get(stock.id)).toMatchObject({ quantity: 90, reserved: 30 })
    expect(await db.reservations.toArray()).toMatchObject([{ quantity: 60, consumedQuantity: 30, status: 'active' }])
    expect(await db.auditEvents.filter(row => row.action === 'correct' && row.entityId === first.id).count()).toBe(1)
  })

  it('сверяет совместную сборку за два дня с отчётом и заменяет исправленный день целиком', async () => {
    assertAdmin()
    vi.setSystemTime(at('2026-12-24T07:00:00Z'))
    const { task, employee } = await assemblyFixture(15, true)
    const participants = [employee.id, (await addEmployee('Яна', 'Петрова')).id]
    const first = await reportAssembly(task.id, participants, 10, 'Личные данные')
    const days = new Map<string, number>()
    async function refresh(date: string) {
      const result = await readAssemblyDay(date)
      const total = result.reports.reduce((sum, row) => sum + row.quantity, 0)
      const ui = buildShiftDayReport({
        assemblyTasks: await db.assemblyTasks.toArray(), assemblyReports: await db.assemblyReports.toArray(),
        dailyReports: [], productionEntries: [], warnings: [],
      }, date)
      expect(total).toBe(ui.assembled.reduce((sum, row) => sum + row.fact, 0))
      days.set(date, total)
      return result
    }
    const yesterday = '2026-12-24'
    expect(await refresh(yesterday)).toEqual({
      version: 1, date: yesterday, generatedAt: new Date().toISOString(),
      reports: [{ id: first.id, taskId: task.id, quantity: 10 }],
    })
    vi.setSystemTime(at('2026-12-25T07:00:00Z'))
    await reportAssembly(task.id, participants, 3)
    await correctAssemblyReport(first.id, 8, 'Пересчёт')
    for (const date of [yesterday, '2026-12-25']) await refresh(date)
    expect((await refresh(yesterday)).reports[0].correctedAt).toBe(new Date().toISOString())
    expect([...days.values()]).toEqual([8, 3])
    await correctAssemblyReport(first.id, 0, 'Отмена')
    await refresh(yesterday)
    expect(days.get(yesterday)).toBe(0)
    await db.assemblyReports.add({ ...first, id: 'demo', isDemo: true, productionDate: '2026-12-26' })
    expect((await readAssemblyDay('2026-12-26')).reports).toEqual([])
    await expect(readAssemblyDay('2026-02-30')).rejects.toThrow('дата')
  })

  it('принимает сборку за вчера, отделяет время ввода и отклоняет невозможные даты', async () => {
    vi.setSystemTime(at('2026-12-25T07:00:00.000Z'))
    const { employee, task, stock } = await assemblyFixture()
    await expect(reportAssembly(task.id, employee.id, 1, '', false, '2026-12-26')).rejects.toThrow('сегодняшней или вчерашней')
    await expect(reportAssembly(task.id, employee.id, 1, '', false, '2026-12-23')).rejects.toThrow('сегодняшней или вчерашней')
    await expect(reportAssembly(task.id, employee.id, 1, '', false, '2026-13-01')).rejects.toThrow('корректную дату')
    expect(await db.assemblyReports.count()).toBe(0)
    expect((await db.assemblyTasks.get(task.id))?.completedQuantity).toBe(0)
    expect((await db.inventory.get(stock.id))?.reserved).toBe(60)

    const report = await reportAssembly(task.id, employee.id, 2, '', false, '2026-12-24')
    expect(report.productionDate).toBe('2026-12-24')
    expect(report.createdAt).toBe('2026-12-25T07:00:00.000Z')
    expect((await db.inventory.get(stock.id))).toMatchObject({ quantity: 108, reserved: 48 })
    expect((await db.assemblyTasks.get(task.id))?.completedQuantity).toBe(2)

    vi.setSystemTime(at('2026-12-25T15:00:00.000Z'))
    const again = await reportAssembly(task.id, employee.id, 3, '', false, '2026-12-24')
    expect(again.createdAt).toBe('2026-12-25T15:00:00.000Z')
    const reports = await db.assemblyReports.toArray()
    expect(reports.filter((row) => row.productionDate === '2026-12-24')).toHaveLength(2)
    expect((await db.inventory.get(stock.id))).toMatchObject({ quantity: 90, reserved: 30 })
    const dayReport = buildShiftDayReport({
      productionEntries: [], assemblyTasks: await db.assemblyTasks.toArray(), assemblyReports: reports,
      dailyReports: [], warnings: [],
    }, '2026-12-24')
    expect(dayReport.archived).toBe(false)
    expect(dayReport.assembled).toEqual([expect.objectContaining({ taskId: task.id, fact: 5, remaining: 5 })])
  })

  it('завершение сборки сегодня сохраняет вчерашние план, факт и остаток', async () => {
    vi.setSystemTime(at('2026-12-25T10:00:00+03:00'))
    const { employee, task } = await assemblyFixture()
    await reportAssembly(task.id, employee.id, 4, '', false, '2026-12-24')
    await reportAssembly(task.id, employee.id, 6, '', false, '2026-12-25')
    const source = { productionEntries: [], assemblyTasks: await db.assemblyTasks.toArray(),
      assemblyReports: await db.assemblyReports.toArray(), dailyReports: [], warnings: [] }
    expect(buildShiftDayReport(source, '2026-12-24').assembled[0]).toMatchObject({ plan: 10, fact: 4, remaining: 6 })
    expect(buildShiftDayReport(source, '2026-12-25').assembled[0]).toMatchObject({ plan: 6, fact: 6, remaining: 0 })
  })

  it('в новогоднюю границу вчерашняя сборка попадает в декабрь, а не в январь', async () => {
    vi.setSystemTime(at('2027-01-01T00:30:00+03:00'))
    const { employee, task, stock } = await assemblyFixture()
    const report = await reportAssembly(task.id, employee.id, 2, '', false, '2026-12-31')
    expect(report.productionDate).toBe('2026-12-31')
    expect(report.createdAt).toBe('2026-12-31T21:30:00.000Z')
    const reports = await db.assemblyReports.toArray()
    expect(reports.filter((row) => row.productionDate === '2026-12-31')).toHaveLength(1)
    expect(reports.filter((row) => row.productionDate === '2027-01-01')).toHaveLength(0)
    expect((await db.inventory.get(stock.id))).toMatchObject({ quantity: 108, reserved: 48 })
    const december = buildShiftDayReport({ productionEntries: [], assemblyTasks: await db.assemblyTasks.toArray(), assemblyReports: reports, dailyReports: [], warnings: [] }, '2026-12-31')
    expect(december.assembled[0].fact).toBe(2)
  })

  it('поверх старого архива добавляет только поздние события и не удваивает старые строки', () => {
    const oldEntry: ProductionEntry = {
      id: 'old-entry', taskId: 'p1', lotId: 'lot', quantity: 25, responsibleId: 'e', coefficientSnapshot: 0.0121,
      createdAt: '2026-12-24T07:00:00.000Z',
    }
    const lateEntry: ProductionEntry = { ...oldEntry, id: 'late-entry', quantity: 2, productionDate: '2026-12-24', createdAt: '2026-12-25T07:00:00.000Z' }
    const task: AssemblyTask = {
      id: 't1', planId: 'plan', compositionId: 'c', compositionKind: 'x6', compositionSnapshot: [], name: 'Набор',
      plannedQuantity: 10, completedQuantity: 7, status: 'partial', productionDate: '2026-12-24', createdAt: '2026-12-24T06:00:00.000Z',
    }
    const oldReport: AssemblyReport = { id: 'r1', taskId: 't1', employeeId: 'e', quantity: 4, deductions: [], productionDate: '2026-12-24', createdAt: '2026-12-24T16:00:00.000Z' }
    const lateReport: AssemblyReport = { ...oldReport, id: 'r2', quantity: 3, createdAt: '2026-12-25T08:00:00.000Z' }
    const archive: DailyReport = {
      id: 'archive', date: '2026-12-24', produced: [oldEntry],
      assembled: [{ taskId: 't1', name: 'Набор', plan: 10, fact: 4, remaining: 6, comments: [] }],
      warnings: [], createdAt: '2026-12-24T17:00:00.000Z',
    }
    const source = { productionEntries: [oldEntry, lateEntry], assemblyTasks: [task], assemblyReports: [oldReport, lateReport], dailyReports: [archive], warnings: [] }
    const archived = buildShiftDayReport(source, '2026-12-24')
    expect(archived.archived).toBe(true)
    expect(archived.produced.map((entry) => [entry.id, entry.quantity])).toEqual([['old-entry', 25], ['late-entry', 2]])
    expect(archived.assembled).toEqual([expect.objectContaining({ taskId: 't1', fact: 7, remaining: 3 })])
    const withoutArchive = buildShiftDayReport({ ...source, dailyReports: [] }, '2026-12-24')
    expect(withoutArchive.produced.reduce((sum, entry) => sum + entry.quantity, 0)).toBe(27)
    expect(withoutArchive.assembled[0].fact).toBe(7)
  })
})
