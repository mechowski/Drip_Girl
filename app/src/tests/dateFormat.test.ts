import { describe, expect, it, vi } from 'vitest'
import { formatDateInput, formatDateRangeRu, formatDateRu, formatDateTimeRu, isIsoDate, parseDateText } from '@/domain/dateFormat'
import { productionScheduleWarning } from '@/domain/calculations'
import type { CoffeeLot, ProductionTask } from '@/domain/types'

describe('русский формат даты', () => {
  it('форматирует ISO в дд.мм.гггг и не выдумывает дату из мусора', () => {
    expect(formatDateRu('2026-12-23')).toBe('23.12.2026')
    expect(formatDateRu('2025-10-06')).toBe('06.10.2025')
    expect(formatDateRu('')).toBe('')
    expect(formatDateRu('23.12.2026')).toBe('')
    expect(formatDateRu('2026-02-30')).toBe('')
  })

  it('проверяет, что ISO — существующая календарная дата', () => {
    expect(isIsoDate('2024-02-29')).toBe(true)
    expect(isIsoDate('2026-12-23')).toBe(true)
    expect(isIsoDate('2025-02-29')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('2026-04-31')).toBe(false)
    expect(isIsoDate('2026-1-01')).toBe(false)
    expect(isIsoDate('23.12.2026')).toBe(false)
    expect(isIsoDate('')).toBe(false)
    expect(isIsoDate('2026-12-23T00:00:00')).toBe(false)
    expect(isIsoDate('0000-01-01')).toBe(false)
  })

  it('собирает диапазон по-русски: один день, тот же месяц, разные месяцы и годы', () => {
    expect(formatDateRangeRu('2026-12-23', '2026-12-23')).toBe('23.12.2026')
    expect(formatDateRangeRu('2026-11-23', '2026-11-29')).toBe('23–29.11.2026')
    expect(formatDateRangeRu('2026-11-01', '2026-11-30')).toBe('01–30.11.2026')
    expect(formatDateRangeRu('2026-11-30', '2026-12-06')).toBe('30.11.2026 — 06.12.2026')
    expect(formatDateRangeRu('2025-11-23', '2026-11-29')).toBe('23.11.2025 — 29.11.2026')
    expect(formatDateRangeRu('2026-12-30', '2027-01-05')).toBe('30.12.2026 — 05.01.2027')
  })

  it('показывает московское время в формате чч:мм без зависимости от локали', () => {
    expect(formatDateTimeRu('2026-12-23T18:04:05.000Z')).toBe('23.12.2026, 21:04')
    expect(formatDateTimeRu('2026-12-23T20:59:59.000Z')).toBe('23.12.2026, 23:59')
    expect(formatDateTimeRu('2026-12-23T21:00:00.000Z')).toBe('24.12.2026, 00:00')
    expect(formatDateTimeRu('не дата')).toBe('')
  })
})

describe('маска и разбор поля даты', () => {
  it('ставит точки по мере ввода цифр и не теряет незавершённый текст', () => {
    expect(formatDateInput('')).toBe('')
    expect(formatDateInput('0')).toBe('0')
    expect(formatDateInput('06')).toBe('06')
    expect(formatDateInput('061')).toBe('06.1')
    expect(formatDateInput('0610')).toBe('06.10')
    expect(formatDateInput('06102')).toBe('06.10.2')
    expect(formatDateInput('06102025')).toBe('06.10.2025')
    expect(formatDateInput('06.10.2025')).toBe('06.10.2025')
    expect(formatDateInput('061020259')).toBe('06.10.2025')
  })

  it('поддерживает удаление: незавершённая строка остаётся как есть', () => {
    expect(formatDateInput('06.10.202')).toBe('06.10.202')
    expect(formatDateInput('06.10.')).toBe('06.10')
    expect(formatDateInput('06.1')).toBe('06.1')
    expect(formatDateInput('0')).toBe('0')
  })

  it('принимает вставку и автозаполнение ISO и приводит к дд.мм.гггг', () => {
    expect(formatDateInput('2025-10-06')).toBe('06.10.2025')
    expect(formatDateInput(' 2025-10-06 ')).toBe('06.10.2025')
    expect(formatDateInput('2025-1-6')).toBe('06.01.2025')
    expect(formatDateInput('2025-13-45')).toBe('45.13.2025')
    expect(formatDateInput('2025-10')).toBe('2025-10')
  })

  it('поддерживает ввод ISO с клавиатуры после перехода на дефис', () => {
    expect(formatDateInput('20.25-')).toBe('2025-')
    expect(formatDateInput('2025-1')).toBe('2025-1')
    expect(formatDateInput('2025-10-')).toBe('2025-10-')
    expect(formatDateInput('2025-10-06')).toBe('06.10.2025')
  })

  it('разбирает русскую дату, ISO и 8 цифр в ISO', () => {
    expect(parseDateText('06.10.2025')).toEqual({ iso: '2025-10-06', empty: false, valid: true, complete: true })
    expect(parseDateText('2025-10-06')).toEqual({ iso: '2025-10-06', empty: false, valid: true, complete: true })
    expect(parseDateText('06102025')).toEqual({ iso: '2025-10-06', empty: false, valid: true, complete: true })
    expect(parseDateText('29.02.2024').iso).toBe('2024-02-29')
    expect(parseDateText('')).toEqual({ iso: '', empty: true, valid: false, complete: false })
  })

  it('отличает неполную и несуществующую дату от корректной', () => {
    expect(parseDateText('06.10')).toMatchObject({ iso: '', empty: false, valid: false, complete: false })
    expect(parseDateText('2025-10-0')).toMatchObject({ iso: '', empty: false, valid: false, complete: false })
    expect(parseDateText('31.02.2026')).toMatchObject({ iso: '', empty: false, valid: false, complete: true })
    expect(parseDateText('29.02.2025')).toMatchObject({ iso: '', empty: false, valid: false, complete: true })
    expect(parseDateText('2025-13-45')).toMatchObject({ iso: '', empty: false, valid: false, complete: true })
    expect(parseDateText('45.13.2025')).toMatchObject({ iso: '', empty: false, valid: false, complete: true })
  })
})

describe('независимость русского формата от локали', () => {
  it('форматирование, маска и разбор не обращаются к Intl', () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation((() => {
      throw new Error('формат даты не должен зависеть от локали')
    }) as unknown as typeof Intl.DateTimeFormat)
    try {
      expect(formatDateRu('2026-12-23')).toBe('23.12.2026')
      expect(formatDateRangeRu('2026-11-23', '2026-11-29')).toBe('23–29.11.2026')
      expect(formatDateRangeRu('2026-11-30', '2026-12-06')).toBe('30.11.2026 — 06.12.2026')
      expect(formatDateInput('2025-10-06')).toBe('06.10.2025')
      expect(formatDateInput('06102025')).toBe('06.10.2025')
      expect(parseDateText('06.10.2025').iso).toBe('2025-10-06')
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('даты в предупреждениях производства', () => {
  const lot = { country: 'Эфиопия', name: 'Гуджи' } as unknown as CoffeeLot
  const task = (overrides: Partial<ProductionTask> = {}): ProductionTask => ({
    plannedDate: '2026-12-21', buDate: '2026-12-22', scheduleDecision: 'move', ...overrides,
  }) as unknown as ProductionTask

  it('пишет плановую дату переноса по-русски, а не ISO', () => {
    expect(productionScheduleWarning(lot, task())).toEqual({
      type: 'calendar',
      message: 'Эфиопия / Гуджи: подтвердите перенос изготовления на 21.12.2026',
    })
  })

  it('пишет даты упаковки в Б/у и изготовления по-русски', () => {
    expect(productionScheduleWarning(lot, task({ scheduleDecision: 'bu' }))).toEqual({
      type: 'bu',
      message: 'Эфиопия / Гуджи: «Запаковать в Б/у» на 22.12.2026, изготовить на 21.12.2026',
    })
  })
})
