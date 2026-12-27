import { beforeEach, describe, expect, it } from 'vitest'
import { db, exportBackup, validateBackup } from '@/persistence/db'
import { updateStockFact } from '@/persistence/repository'
import { DEFAULT_SETTINGS, type BackupData } from '@/domain/types'
import { formatStockFactDate, normalizeStockFact, stockFactAmounts, stockFactType } from '@/domain/stockFacts'
import { testCatalogProduct } from './catalogFixture'

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => { for (const table of db.tables) await table.clear() })
  await db.settings.put({ ...DEFAULT_SETTINGS, nonWorkingDays: [], workingOverrides: [] })
})

describe('факт по товарам', () => {
  it('считает дальний склад и итог от остатка МоегоСклада и факта в цеху', () => {
    expect(stockFactAmounts(193, 116)).toEqual({ workshop: 116, ms: 193, warehouse: 77, total: 193, overMs: false })
    expect(stockFactAmounts(19, 14)).toEqual({ workshop: 14, ms: 19, warehouse: 5, total: 19, overMs: false })
    expect(stockFactAmounts(10, 25)).toEqual({ workshop: 25, ms: 10, warehouse: 0, total: 25, overMs: true })
    expect(stockFactAmounts(-39, 15)).toEqual({ workshop: 15, ms: -39, warehouse: 0, total: 15, overMs: true })
    expect(stockFactAmounts(null, 5)).toEqual({ workshop: 5, ms: null, warehouse: null, total: 5, overMs: false })
    expect(stockFactAmounts(100, undefined)).toEqual({ workshop: 0, ms: 100, warehouse: 100, total: 100, overMs: false })
  })

  it('показывает тип по группе и названию товара', () => {
    const product = (name: string, group: string, category: 'drips' | 'sets') => ({ name, group, categories: [category] })
    expect(stockFactType(product('Набор', 'Готовая продукция/Дрип пакеты/Наборы дрипов/х6', 'sets'))).toBe('Х6')
    expect(stockFactType(product('Набор', 'Готовая продукция/Дрип пакеты/Наборы дрипов/х6 МЕГА', 'sets'))).toBe('МЕГА')
    expect(stockFactType(product('Набор', 'Готовая продукция/Дрип пакеты/Наборы дрипов/х16/Новые', 'sets'))).toBe('Х16')
    expect(stockFactType(product('Набор', 'Готовая продукция/Дрип пакеты/Наборы дрипов/х30', 'sets'))).toBe('Х30')
    expect(stockFactType(product('Набор', 'Готовая продукция/Дрип пакеты/Дрип пакеты Сорт 1', 'sets'))).toBe('Сорт 1')
    expect(stockFactType(product('Мега дрип Эфиопия', 'Полуфабрикаты/Дриппакеты Россыпь', 'drips'))).toBe('МЕГА')
    expect(stockFactType(product('Дрип пакет Кения', 'Полуфабрикаты/Дриппакеты Россыпь', 'drips'))).toBe('Дрип')
    expect(stockFactType(product('Набор', '', 'sets'))).toBe('Прочее')
    expect(formatStockFactDate('2026-12-06')).toBe('06.12.2026')
    expect(formatStockFactDate()).toBe('—')
  })

  it('проверяет и очищает поля карточки товара', () => {
    expect(normalizeStockFact({
      workshopQuantity: 0, workshopDate: '', workshopAddress: '  ', warehouseDate: '2026-12-07', warehouseAddress: ' EA4 ',
    })).toEqual({ workshopQuantity: 0, warehouseDate: '2026-12-07', warehouseAddress: 'EA4' })
    expect(() => normalizeStockFact({ workshopQuantity: 1.5 })).toThrow('целым неотрицательным')
    expect(() => normalizeStockFact({ workshopQuantity: -1 })).toThrow('целым неотрицательным')
    expect(() => normalizeStockFact({ workshopDate: '2026-02-30' })).toThrow('корректную дату')
    expect(() => normalizeStockFact({ extra: 1 })).toThrow('Неизвестное поле')
    expect(() => normalizeStockFact(null)).toThrow('данные карточки')
  })

  it('объединяет независимые поля и отклоняет конфликт в одном поле', async () => {
    const id = await testCatalogProduct('Тест', 'sets')
    const original = { workshopAddress: 'А', workshopQuantity: 5 }
    await updateStockFact(id, original)
    await updateStockFact(id, { ...original, workshopAddress: 'Б' }, original)
    await updateStockFact(id, { ...original, workshopQuantity: 7 }, original)
    await expect(updateStockFact(id, { ...original, workshopQuantity: 9 }, original)).rejects.toThrow('уже изменили')
    expect((await db.settings.get('settings'))?.stockFacts?.[id]).toEqual({ workshopAddress: 'Б', workshopQuantity: 7 })
  })

  it('сохраняет и очищает карточку в настройках и резервной копии', async () => {
    const productId = await testCatalogProduct('Набор дрипов Кения Кайнамуи', 'sets')
    await updateStockFact(productId, {
      workshopQuantity: 14, workshopDate: '2026-12-06', workshopAddress: ' A2 ',
      warehouseDate: '2026-12-07', warehouseAddress: 'EA4',
    })
    let settings = await db.settings.get('settings')
    expect(settings?.stockFacts?.[productId]).toEqual({
      workshopQuantity: 14, workshopDate: '2026-12-06', workshopAddress: 'A2',
      warehouseDate: '2026-12-07', warehouseAddress: 'EA4',
    })
    expect((await db.auditEvents.toArray()).some(row => row.entityType === 'stock-fact' && row.entityId === productId)).toBe(true)

    const backup = await exportBackup()
    expect(validateBackup(backup)).toEqual(backup)
    const invalid = JSON.parse(JSON.stringify(backup)) as BackupData
    ;(invalid.data.settings[0] as { stockFacts: Record<string, unknown> }).stockFacts = { [productId]: { workshopQuantity: -1 } }
    expect(() => validateBackup(invalid)).toThrow('workshopQuantity')

    await expect(updateStockFact('missing', {})).rejects.toThrow('Товар отсутствует')
    await updateStockFact(productId, {})
    settings = await db.settings.get('settings')
    expect(settings?.stockFacts).toBeUndefined()
  })
})
