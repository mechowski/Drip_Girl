import { describe, expect, it } from 'vitest'
import { assemblyReportAvailability, groupAssemblyItems, groupAssemblyTasks } from '@/domain/assemblyGroups'
import { COMPOSITION_GROUP_ORDER } from '@/domain/compositionGroups'

interface TestTask {
  id: string
  status: string
  compositionKind?: string
  compositionId?: string
}

const task = (id: string, compositionKind: string | undefined, status = 'confirmed', compositionId = `composition-${id}`): TestTask => ({
  id, status, compositionKind, compositionId,
})

describe('groupAssemblyTasks: единая группировка заданий сборки', () => {
  it('раскладывает 3 строки ×6 и 2 строки ×6 МЕГА по отдельным группам', () => {
    const tasks = [
      task('x6-1', 'x6', 'confirmed'),
      task('mega-1', 'mega6', 'confirmed'),
      task('x6-2', 'x6', 'partial'),
      task('mega-2', 'mega6', 'pending'),
      task('x6-3', 'x6', 'completed'),
    ]
    const grouped = groupAssemblyTasks(tasks)

    expect(grouped.groups.map(({ kind, label, tasks: rows }) => ({ kind, label, count: rows.length }))).toEqual([
      { kind: 'x6', label: '×6', count: 3 },
      { kind: 'mega6', label: '×6 МЕГА', count: 2 },
    ])
    expect(grouped.groups.map(({ tasks: rows }) => rows.map(({ id }) => id))).toEqual([
      ['x6-1', 'x6-2', 'x6-3'],
      ['mega-1', 'mega-2'],
    ])
    expect(grouped.groups[0].tasks.map(({ id }) => id)).not.toContain('mega-1')
    expect(grouped.activeCount).toBe(5)
    expect(grouped.cancelled).toEqual([])
    expect(grouped.cancelledCount).toBe(0)
  })

  it('выносит отменённые задания отдельно вниз и не включает их в счётчики', () => {
    const tasks = [
      task('x6-1', 'x6'),
      task('x6-2', 'x6'),
      task('x6-3', 'x6'),
      task('mega-1', 'mega6'),
      task('mega-2', 'mega6'),
      task('cancelled-x6', 'x6', 'cancelled'),
      task('cancelled-mega', 'mega6', 'cancelled'),
    ]
    const grouped = groupAssemblyTasks(tasks)

    expect(grouped.groups.map(({ label, tasks: rows }) => [label, rows.length])).toEqual([
      ['×6', 3],
      ['×6 МЕГА', 2],
    ])
    expect(grouped.cancelled.map(({ id }) => id)).toEqual(['cancelled-x6', 'cancelled-mega'])
    expect(grouped.cancelledCount).toBe(2)
    expect(grouped.activeCount).toBe(5)
    const activeIds = grouped.groups.flatMap(({ tasks: rows }) => rows.map(({ id }) => id))
    expect(activeIds).not.toContain('cancelled-x6')
    expect(activeIds).not.toContain('cancelled-mega')
    expect(grouped.groups.reduce((sum, group) => sum + group.tasks.length, 0)).toBe(5)
  })

  it('соблюдает единый фиксированный порядок групп: от ×6 и ×6 МЕГА до «Другого»', () => {
    const tasks = [
      task('other', 'x99'),
      task('smol-assorti', 'smolAssorti6'),
      task('limit', 'limit'),
      task('x30', 'x30'),
      task('subscription', 'subscription'),
      task('mega', 'mega6'),
      task('smol', 'smol6'),
      task('x16', 'x16'),
      task('x6', 'x6'),
    ]
    const grouped = groupAssemblyTasks(tasks)

    expect(grouped.groups.map(({ kind }) => kind)).toEqual(COMPOSITION_GROUP_ORDER)
    expect(grouped.groups.map(({ label }) => label)).toEqual([
      '×6', '×6 МЕГА', '×16', '×30', 'Подписка', 'Лимитка', 'Смол ×6', 'Смол ассорти ×6', 'Другое',
    ])
    expect(grouped.groups.at(-1)?.tasks.map(({ id }) => id)).toEqual(['other'])
  })

  it('относит неизвестный или отсутствующий вид в «Другое», а вид состава берёт только при пустом поле задания', () => {
    const compositions = [
      { id: 'composition-legacy', kind: 'x30' },
      { id: 'composition-x16', kind: 'x16' },
      { id: 'composition-broken', kind: 'legacy' },
    ]
    const tasks = [
      task('empty-kind', undefined, 'confirmed', 'composition-legacy'),
      task('blank-kind', '  ', 'confirmed', 'composition-legacy'),
      task('explicit-unknown', 'unknown', 'confirmed', 'composition-x16'),
      task('explicit-custom', 'x99', 'confirmed', 'composition-x16'),
      task('broken-composition', undefined, 'confirmed', 'composition-broken'),
      task('without-composition', undefined, 'confirmed', 'missing'),
      task('known-wins', 'x6', 'confirmed', 'composition-x16'),
    ]
    const grouped = groupAssemblyTasks(tasks, { compositions })

    expect(grouped.groups.map(({ kind }) => kind)).toEqual(['x6', 'x30', 'other'])
    expect(grouped.groups.find(({ kind }) => kind === 'x30')?.tasks.map(({ id }) => id)).toEqual(['empty-kind', 'blank-kind'])
    expect(grouped.groups.find(({ kind }) => kind === 'x6')?.tasks.map(({ id }) => id)).toEqual(['known-wins'])
    expect(grouped.groups.find(({ kind }) => kind === 'other')?.tasks.map(({ id }) => id)).toEqual([
      'explicit-unknown', 'explicit-custom', 'broken-composition', 'without-composition',
    ])
  })

  it('возвращает пустые группы и отменённые отдельно, если активных заданий нет', () => {
    const grouped = groupAssemblyTasks([task('cancelled-1', 'x6', 'cancelled'), task('cancelled-2', 'whatever', 'cancelled')])
    expect(grouped.groups).toEqual([])
    expect(grouped.activeCount).toBe(0)
    expect(grouped.cancelled.map(({ id }) => id)).toEqual(['cancelled-1', 'cancelled-2'])
    expect(grouped.cancelledCount).toBe(2)
  })

  it('экспортирует ту же функцию под именем groupAssemblyItems', () => {
    expect(groupAssemblyItems).toBe(groupAssemblyTasks)
  })
})

describe('assemblyReportAvailability: отчёт доступен по дате, без закрытия смены', () => {
  const base = {
    status: 'confirmed', productionDate: '2026-12-24', today: '2026-12-24',
    activeEmployeeCount: 1, jointReportedToday: false,
  }

  it('разрешает отчёт за сегодня и вчера без проверки закрытых дней', () => {
    expect(assemblyReportAvailability(base)).toEqual({ available: true })
    expect(assemblyReportAvailability({ ...base, productionDate: '2026-12-23' })).toEqual({ available: true })
    expect(assemblyReportAvailability({ ...base, status: 'partial' })).toEqual({ available: true })
    expect(assemblyReportAvailability({ ...base, status: 'transferred', productionDate: '2026-12-01' })).toEqual({ available: true })
  })

  it('не даёт отчитаться за будущую дату и по завершённому или отменённому заданию', () => {
    expect(assemblyReportAvailability({ ...base, productionDate: '2026-12-25' })).toEqual({ available: false, reason: 'future' })
    expect(assemblyReportAvailability({ ...base, status: 'completed' })).toEqual({ available: false, reason: 'status' })
    expect(assemblyReportAvailability({ ...base, status: 'cancelled' })).toEqual({ available: false, reason: 'status' })
    expect(assemblyReportAvailability({ ...base, status: 'pending' })).toEqual({ available: false, reason: 'status' })
  })

  it('проверяет активных сотрудников и повторный совместный отчёт за сегодня', () => {
    expect(assemblyReportAvailability({ ...base, activeEmployeeCount: 0 })).toEqual({ available: false, reason: 'employees' })
    expect(assemblyReportAvailability({ ...base, jointAssembly: true, activeEmployeeCount: 1 })).toEqual({ available: false, reason: 'employees' })
    expect(assemblyReportAvailability({ ...base, jointAssembly: true, activeEmployeeCount: 2 })).toEqual({ available: true })
    expect(assemblyReportAvailability({ ...base, jointAssembly: true, activeEmployeeCount: 2, jointReportedToday: true }))
      .toEqual({ available: false, reason: 'joint-submitted' })
  })
})

it('приоритет важнее вида набора, старые задачи получают 5', () => {
  const { groups } = groupAssemblyTasks([
    { ...task('low', 'x6'), priority: 1 },
    task('old', 'x16'),
    { ...task('high', 'x6'), priority: 10 },
  ])
  expect(groups.flatMap(group => group.tasks.map(item => item.id))).toEqual(['high', 'old', 'low'])
})
