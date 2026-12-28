import { describe, expect, it } from 'vitest'
import { employeeProductivity, moscowDayKey, productivityPeriodBounds } from '@/domain/productivity'
import { buildProductivityWorkbook, productivityFileName, productivityPeriodLabel } from '@/domain/productivityWorkbook'
import type { AssemblyReport, AssemblyTask, CompositionItem, Employee, ProductionEntry } from '@/domain/types'
import { readZipEntries, sheetXmlOf } from './helpers/zip'

const dripItem = (id: string, quantityPerSet: number): CompositionItem => ({ id, country: 'Страна', coffeeName: `Кофе ${id}`, formatId: 'drip', quantityPerSet })

const entry = (over: Partial<ProductionEntry> = {}): ProductionEntry => ({
  id: 'e1', taskId: 't1', lotId: 'lot', quantity: 10, responsibleId: 'ivan',
  coefficientSnapshot: 0.0121, createdAt: '2026-11-10T12:00:00.000Z', ...over,
})

const x16Snapshot = () => ['a', 'b', 'c', 'd'].map((id) => dripItem(id, 4))
const x30Snapshot = () => ['a', 'b', 'c'].map((id) => dripItem(id, 10))

const task = (over: Partial<AssemblyTask> = {}): AssemblyTask => ({
  id: 'task', planId: 'plan', compositionId: 'comp', compositionKind: 'x16',
  compositionSnapshot: x16Snapshot(), name: 'Набор ×16', plannedQuantity: 10, completedQuantity: 5,
  status: 'completed', productionDate: '2026-11-10', createdAt: '2026-11-10T09:00:00.000Z', ...over,
})

const report = (over: Partial<AssemblyReport> = {}): AssemblyReport => ({
  id: 'r1', taskId: 'task', participantIds: ['ivan', 'anna'], quantity: 5,
  deductions: [], createdAt: '2026-11-10T18:00:00.000Z', productionDate: '2026-11-10', ...over,
})

const employee = (id: string, lastName: string, active = true): Employee => ({ id, lastName, firstName: 'Пётр', active, createdAt: '2026-01-01T00:00:00.000Z' })

const employees = [employee('ivan', 'Иванов'), employee('anna', 'Петрова')]

const input = (over: Partial<{ productionEntries: ProductionEntry[]; assemblyReports: AssemblyReport[]; assemblyTasks: AssemblyTask[]; employees: Employee[] }> = {}) => ({
  productionEntries: [] as ProductionEntry[],
  assemblyReports: [] as AssemblyReport[],
  assemblyTasks: [task()] as AssemblyTask[],
  employees,
  ...over,
})

describe('периоды выработки в Europe/Moscow', () => {
  it('включает обе границы по дате работы и проверяет конец периода', () => {
    const data = input({
      productionEntries: [entry({ productionDate: '2026-10-31' }), entry({ productionDate: '2026-10-30' })],
      assemblyReports: [report({ productionDate: '2026-11-02' }), report({ productionDate: '2026-11-03' })],
    })
    const summary = employeeProductivity(data, { period: 'range', date: '2026-10-31', endDate: '2026-11-02', employeeId: 'ivan' })
    expect(summary.totals).toMatchObject({ producedDrips: 10, assembledSets: 2.5 })
    expect(productivityFileName(summary)).toBe('productivity-2026-10-31_2026-11-02.xlsx')
    for (const end of [undefined, '2026-02-30', '2026-10-30']) {
      expect(() => productivityPeriodBounds('range', '2026-10-31', end)).toThrow('конец периода')
    }
  })

  it('считает день, неделю с понедельника и календарный месяц', () => {
    expect(productivityPeriodBounds('day', '2026-11-25')).toEqual({ from: '2026-11-25', to: '2026-11-25' })
    expect(productivityPeriodBounds('week', '2026-11-25')).toEqual({ from: '2026-11-23', to: '2026-11-29' })
    expect(productivityPeriodBounds('month', '2026-11-25')).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(() => productivityPeriodBounds('day', '25.11.2026')).toThrow('корректную дату')
  })
  it('переводит момент времени в московские сутки', () => {
    expect(moscowDayKey('2026-11-10T20:59:59.000Z')).toBe('2026-11-10')
    expect(moscowDayKey('2026-11-10T21:00:00.000Z')).toBe('2026-11-11')
  })
  it('подписывает период в русском формате и указывает МСК', () => {
    const periodLabel = (period: 'day' | 'week' | 'month', date: string) =>
      productivityPeriodLabel(employeeProductivity(input({}), { period, date }))
    expect(periodLabel('day', '2026-12-23')).toBe('23.12.2026 · МСК')
    expect(periodLabel('week', '2026-11-25')).toBe('23–29.11.2026 · МСК')
    expect(periodLabel('week', '2026-12-02')).toBe('30.11.2026 — 06.12.2026 · МСК')
    expect(periodLabel('month', '2026-11-15')).toBe('01–30.11.2026 · МСК')
  })
})

describe('выработка сотрудников', () => {
  it('выгружает числовую долю сотрудника за обе границы периода, экранируя имя как текст', () => {
    const data = input({
      employees: [employee('ivan', '=Иванов & сын'), employee('anna', 'Петрова'), employee('olga', 'Сидорова')],
      assemblyReports: [
        report({ id: 'outside-start', productionDate: undefined, createdAt: '2026-11-22T20:59:59Z', quantity: 10 }),
        report({ id: 'start', productionDate: undefined, createdAt: '2026-11-22T21:00:00Z', quantity: 1, participantIds: ['ivan', 'anna', 'olga'] }),
        report({ id: 'end', productionDate: '2026-11-29', quantity: 1, participantIds: ['ivan'] }),
        report({ id: 'outside-end', productionDate: undefined, createdAt: '2026-11-29T21:00:00Z', quantity: 10 }),
      ],
    })
    const summary = employeeProductivity(data, { period: 'week', date: '2026-11-25', employeeId: 'ivan' })
    expect(summary.employees.map(({ employeeId }) => employeeId)).toEqual(['ivan'])
    expect(summary.totals.assembledDrips).toBeCloseTo(16 + 16 / 3)
    expect(productivityFileName(summary)).toBe('productivity-2026-11-23_2026-11-29.xlsx')

    const workbook = buildProductivityWorkbook(summary)
    expect(readZipEntries(workbook).every(({ crcOk }) => crcOk)).toBe(true)
    const sheet = sheetXmlOf(workbook)
    expect(sheet).toContain('Выработка сотрудников · 23–29.11.2026 · МСК')
    expect(sheet).toContain('<c r="A3" t="inlineStr"><is><t xml:space="preserve">=Иванов &amp; сын Пётр</t>')
    expect(sheet).toContain(`<c r="D3"><v>${summary.totals.assembledDrips}</v></c>`)
    expect(sheet).not.toContain('Петрова')
  })

  it('считает дневной выпуск дрипов по ответственному и исключает демо-записи', () => {
    const data = input({
      productionEntries: [
        entry({ id: 'e1', quantity: 10, responsibleId: 'ivan' }),
        entry({ id: 'e2', quantity: 20, responsibleId: 'anna', createdAt: '2026-11-10T15:00:00.000Z' }),
        entry({ id: 'e3', quantity: 7, responsibleId: 'ivan', isDemo: true }),
        entry({ id: 'e4', quantity: 5, responsibleId: 'ivan', createdAt: '2026-11-11T12:00:00.000Z' }),
      ],
    })
    const summary = employeeProductivity(data, { period: 'day', date: '2026-11-10' })
    expect(summary.period).toEqual({ type: 'day', date: '2026-11-10', from: '2026-11-10', to: '2026-11-10' })
    expect(summary.totals.producedDrips).toBe(30)
    expect(summary.employees).toEqual([
      expect.objectContaining({ employeeId: 'ivan', producedDrips: 10, assembledSets: 0, assembledDrips: 0 }),
      expect.objectContaining({ employeeId: 'anna', producedDrips: 20, assembledSets: 0, assembledDrips: 0 }),
    ])
  })
  it('относит выпуск на границе суток к московскому дню', () => {
    const data = input({
      productionEntries: [
        entry({ id: 'e1', quantity: 1, createdAt: '2026-11-10T20:59:59.000Z' }),
        entry({ id: 'e2', quantity: 2, createdAt: '2026-11-10T21:00:00.000Z' }),
      ],
    })
    expect(employeeProductivity(data, { period: 'day', date: '2026-11-10' }).totals.producedDrips).toBe(1)
    expect(employeeProductivity(data, { period: 'day', date: '2026-11-11' }).totals.producedDrips).toBe(2)
  })
  it('фильтрует по сотруднику', () => {
    const data = input({
      productionEntries: [entry({ quantity: 10, responsibleId: 'ivan' }), entry({ quantity: 20, responsibleId: 'anna' })],
      assemblyReports: [report({ quantity: 4, participantIds: ['anna'] })],
    })
    const summary = employeeProductivity(data, { period: 'day', date: '2026-11-10', employeeId: 'anna' })
    expect(summary.totals).toEqual({ producedDrips: 20, assembledSets: 4, assembledDrips: 64 })
    expect(summary.employees).toHaveLength(1)
    expect(summary.employees[0].employeeId).toBe('anna')
  })
  it('делит совместную сборку поровну и считает общий итог один раз', () => {
    const data = input({ assemblyReports: [report({ quantity: 5, participantIds: ['ivan', 'anna'] })] })
    const summary = employeeProductivity(data, { period: 'day', date: '2026-11-10' })
    expect(summary.totals).toEqual({ producedDrips: 0, assembledSets: 5, assembledDrips: 80 })
    const ivan = summary.employees.find((row) => row.employeeId === 'ivan')
    const anna = summary.employees.find((row) => row.employeeId === 'anna')
    expect(ivan).toMatchObject({ assembledSets: 2.5, assembledDrips: 40 })
    expect(anna).toMatchObject({ assembledSets: 2.5, assembledDrips: 40 })
  })
  it('считает дрипы в наборах по форматам по сохранённому составу задания', () => {
    const data = input({
      assemblyTasks: [task({ id: 't30', compositionSnapshot: x30Snapshot() })],
      assemblyReports: [report({ taskId: 't30', quantity: 3, participantIds: ['ivan'] })],
    })
    const summary = employeeProductivity(data, { period: 'day', date: '2026-11-10' })
    expect(summary.totals.assembledSets).toBe(3)
    expect(summary.totals.assembledDrips).toBe(90)
  })
  it('показывает обе роли сотрудника, выполнявшего разные работы', () => {
    const data = input({
      productionEntries: [entry({ quantity: 10, responsibleId: 'ivan' })],
      assemblyTasks: [task({ id: 't30', compositionSnapshot: x30Snapshot() })],
      assemblyReports: [report({ taskId: 't30', quantity: 4, participantIds: ['ivan', 'anna'] })],
    })
    const summary = employeeProductivity(data, { period: 'day', date: '2026-11-10', employeeId: 'ivan' })
    expect(summary.totals).toEqual({ producedDrips: 10, assembledSets: 2, assembledDrips: 60 })
    expect(summary.employees).toHaveLength(1)
  })
  it('относит исправление отчёта к первоначальной дате работы по актуальному количеству', () => {
    const data = input({
      assemblyReports: [report({ quantity: 3, previousQuantity: 5, originalQuantity: 5, productionDate: '2026-11-05', correctedAt: '2026-11-20T10:00:00.000Z', correctionComment: 'Пересчёт', participantIds: ['ivan'] })],
    })
    const onWorkDay = employeeProductivity(data, { period: 'day', date: '2026-11-05' })
    expect(onWorkDay.totals.assembledSets).toBe(3)
    const onCorrectionDay = employeeProductivity(data, { period: 'day', date: '2026-11-20' })
    expect(onCorrectionDay.totals.assembledSets).toBe(0)
    expect(onCorrectionDay.employees).toHaveLength(0)
  })
  it('считает исправленный выпуск по актуальному количеству', () => {
    const data = input({ productionEntries: [entry({ quantity: 10, responsibleId: 'ivan', comment: 'Было 15' })] })
    expect(employeeProductivity(data, { period: 'day', date: '2026-11-10' }).totals.producedDrips).toBe(10)
  })
  it('учитывает историю отключённых сотрудников', () => {
    const archived = employee('anna', 'Петрова', false)
    const data = input({
      employees: [employee('ivan', 'Иванов'), archived],
      assemblyReports: [report({ quantity: 2, participantIds: ['anna'] })],
    })
    const summary = employeeProductivity(data, { period: 'month', date: '2026-11-15' })
    expect(summary.totals.assembledSets).toBe(2)
    expect(summary.employees).toEqual([expect.objectContaining({ employeeId: 'anna', active: false, assembledSets: 2 })])
    const filtered = employeeProductivity(data, { period: 'month', date: '2026-11-15', employeeId: 'anna' })
    expect(filtered.employees[0].name).toBe('Петрова Пётр')
  })
  it('поддерживает старые отчёты с единственным сборщиком через employeeId', () => {
    const data = input({
      assemblyReports: [report({ quantity: 4, employeeId: 'ivan', participantIds: undefined })],
    })
    const summary = employeeProductivity(data, { period: 'day', date: '2026-11-10' })
    expect(summary.totals).toEqual({ producedDrips: 0, assembledSets: 4, assembledDrips: 64 })
    expect(summary.employees).toEqual([expect.objectContaining({ employeeId: 'ivan', assembledSets: 4, assembledDrips: 64 })])
  })
  it('привязывает старый отчёт без производственной даты к московскому дню регистрации', () => {
    const data = input({
      assemblyReports: [report({ quantity: 2, participantIds: ['ivan'], productionDate: '' as unknown as string, createdAt: '2026-11-10T21:00:00.000Z' })],
    })
    expect(employeeProductivity(data, { period: 'day', date: '2026-11-10' }).totals.assembledSets).toBe(0)
    expect(employeeProductivity(data, { period: 'day', date: '2026-11-11' }).totals.assembledSets).toBe(2)
  })
  it('исключает демонстрационные отчёты сборки', () => {
    const data = input({
      assemblyReports: [report({ quantity: 2, isDemo: true }), report({ quantity: 1, participantIds: ['anna'] })],
    })
    const summary = employeeProductivity(data, { period: 'day', date: '2026-11-10' })
    expect(summary.totals.assembledSets).toBe(1)
    expect(summary.employees.map((row) => row.employeeId)).toEqual(['anna'])
  })
  it('собирает неделю и месяц по опорной дате', () => {
    const data = input({
      productionEntries: [
        entry({ id: 'mon', quantity: 1, responsibleId: 'ivan', createdAt: '2026-11-23T10:00:00.000Z' }),
        entry({ id: 'sun', quantity: 2, responsibleId: 'ivan', createdAt: '2026-11-29T10:00:00.000Z' }),
        entry({ id: 'next', quantity: 4, responsibleId: 'ivan', createdAt: '2026-11-30T10:00:00.000Z' }),
      ],
    })
    const week = employeeProductivity(data, { period: 'week', date: '2026-11-25' })
    expect(week.period).toEqual({ type: 'week', date: '2026-11-25', from: '2026-11-23', to: '2026-11-29' })
    expect(week.totals.producedDrips).toBe(3)
    const month = employeeProductivity(data, { period: 'month', date: '2026-11-29' })
    expect(month.totals.producedDrips).toBe(7)
  })
})
