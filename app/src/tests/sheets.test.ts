import { testCatalogProduct } from './catalogFixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compositionCapacity } from '@/domain/calculations'
import { localCsvName, validateManualComposition } from '@/domain/compositions'
import type { AssemblyTask, CompositionItem, InventoryLot, SheetConnection } from '@/domain/types'
import { listPublicSheets, parseCompositionSheet, parsePublicSheetList, spreadsheetId } from '@/integrations/googleSheets'
import { isSheetRefreshDue, refreshPublicSheets } from '@/integrations/sheetSync'
import { addManualComposition, deleteComposition, linkMoySkladComposition, saveCsvCompositions, toggleComposition, updateImportedComposition, updateManualComposition } from '@/persistence/compositions'
import { db } from '@/persistence/db'

const url = 'https://docs.google.com/spreadsheets/d/test_document/edit#gid=1'
const standardSheets: SheetConnection = { id: 'connection', url, selectedSheets: ['×16::1', '×30::2'] }
const csv = (count: number, names = ['Утренний', 'Вечерний'], change?: string) => {
  const header = `Набор,${names.join(',')}`
  const lotRows = Array.from({ length: count }, (_, index) => {
    const number = index + 1
    return `Страна ${number} / локация ${number},${names.map((_, column) => `Страна ${column + 1} / ${index === 0 && change ? change : `Лот ${number}`}`).join(',')}`
  })
  return [header, ...lotRows].join('\n')
}

function coffee(name: string, quantityPerSet: number, formatId: CompositionItem['formatId'] = 'drip'): CompositionItem {
  return { id: name, country: 'Страна', coffeeName: name, formatId, quantityPerSet, moySkladProductId: `product-${name}` }
}

function stock(item: CompositionItem, quantity: number, reserved = 0): InventoryLot {
  return { id: item.id, sourceLotId: item.id, productionTaskId: 'task', moySkladProductId: item.moySkladProductId, country: item.country, coffeeName: item.coffeeName, formatId: item.formatId, purpose: 'x6', quantity, reserved, manufacturedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', inBU: false }
}

beforeEach(async () => {
  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) await table.clear()
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('Чтение опубликованных листов и структур CSV', () => {
  it('извлекает все видимые листы и декодирует названия без выполнения скрипта Google', async () => {
    const html = String.raw`items.push({name: "Дрипы \u00d716", pageUrl: "https:\/\/docs.google.com\/", gid: "1"});items.push({name: "Состав \x2230\x22", pageUrl: "", gid: "2"});`
    expect(parsePublicSheetList(html)).toEqual([{ name: 'Дрипы ×16', gid: '1' }, { name: 'Состав "30"', gid: '2' }])
    const fetch = vi.fn(async () => new Response(html))
    vi.stubGlobal('fetch', fetch)
    await expect(listPublicSheets(url)).resolves.toHaveLength(2)
    expect(fetch).toHaveBeenCalledWith('https://docs.google.com/spreadsheets/d/test_document/htmlview', expect.objectContaining({ credentials: 'omit' }))
    expect(spreadsheetId('https://docs.google.com/spreadsheets/d/e/pub-ID/pubhtml')).toBe('pub-ID')
    expect(() => spreadsheetId('https://other.example/spreadsheets/d/test')).toThrow('docs.google.com')
  })

  it('находит имена и лоты по заголовкам, сохраняет метаданные, обрабатывает все колонки', () => {
    const text = '\ufeffОтчёт,Ноябрь,Ноябрь\r\nНаименование набора,Первый,Второй\r\n' +
      'Страна 1,Эфиопия,Колумбия\r\nНазвание лота 1,Гуджи,Уила\r\n' +
      'Страна 2 / локация 2,Кения / Ньери,Уганда / Капчорва\r\n' +
      'Вкусовые ноты,"яблоко, какао",черника\r\nЛот 3,Перу / Кахамарка,Бразилия / Серрадо\r\nПакетов на лот,10,10'
    const result = parseCompositionSheet(text, 'Сезонные ×30', 'id', '9')
    expect(result.map((item) => item.name)).toEqual(['Первый', 'Второй'])
    expect(result[0].items.map(({ coffeeName, quantityPerSet }) => [coffeeName, quantityPerSet])).toEqual([['Гуджи', 10], ['Ньери', 10], ['Кахамарка', 10]])
    expect(result[0]).toMatchObject({ sheetGid: '9', column: 2, metadata: { Отчёт: 'Ноябрь', 'Вкусовые ноты': 'яблоко, какао' } })
  })

  it('показывает лист и колонку, если состав пустой, неполный или повторяется', () => {
    expect(() => parseCompositionSheet(csv(4, ['Утро', ' утро ']), '×16', 'id')).toThrow('колонка 3')
    expect(() => parseCompositionSheet(csv(4).replace('Страна 2 / Лот 4', ''), '×16', 'id')).toThrow('колонка 3')
    expect(() => parseCompositionSheet(csv(4).replace('Страна 1 / Лот 4', 'Страна 1 / Лот 3'), '×16', 'id')).toThrow('указан несколько раз')
    expect(() => parseCompositionSheet(csv(3) + '\nПакетов 1,9,10', '×30', 'id')).toThrow('10 пакетов')
    expect(() => parseCompositionSheet(csv(2), 'Неизвестный лист', 'id')).toThrow('Неизвестный лист')
    expect(parseCompositionSheet(csv(4), 'Коллекция', 'id')[0].kind).toBe('x16')
  })
})

describe('Импорт и последняя рабочая версия', () => {
  it('применяет действия CSV атомарно и сохраняет связь, пропущенный набор и источник', async () => {
    const connection = { id: 'local-csv', url: localCsvName, selectedSheets: [] }
    const [existing, skipped] = parseCompositionSheet(csv(4), '×16', connection.id)
    const linked = { ...existing, moySkladProductId: '00000000-0000-4000-8000-000000000001' }
    await db.sheetConnections.add(connection)
    await db.importedCompositions.bulkAdd([linked, skipped])
    const [update, added] = parseCompositionSheet(csv(4, [existing.name, 'Новый'], 'Другой лот'), '×16', connection.id)

    await expect(saveCsvCompositions(connection, connection, [
      { action: 'update', targetId: existing.id, composition: update },
      { action: 'update', targetId: 'нет цели', composition: added },
    ])).rejects.toThrow('Выберите существующий набор')
    expect(await db.importedCompositions.get(existing.id)).toEqual(linked)
    expect(await db.sheetConnections.get(connection.id)).toEqual(connection)

    const apply = () => saveCsvCompositions(connection, connection, [
      { action: 'update', targetId: existing.id, composition: { ...update, moySkladProductId: linked.moySkladProductId } },
      { action: 'add', composition: added },
      { action: 'skip', composition: skipped },
    ])
    await expect(apply()).resolves.toEqual({ added: 1, updated: 1, skipped: 1 })
    await expect(apply()).rejects.toThrow('Откройте предпросмотр заново')
    expect(await db.importedCompositions.get(skipped.id)).toEqual(skipped)
    expect(await db.importedCompositions.get(existing.id)).toMatchObject({
      moySkladProductId: linked.moySkladProductId,
      items: [expect.objectContaining({ coffeeName: 'Другой лот' }), ...Array(3).fill(expect.any(Object))],
    })
    expect(await db.importedCompositions.count()).toBe(3)
  })

  it('обновляет несколько листов атомарно, сохраняет выключенные составы и снимок задания', async () => {
    let first = csv(4)
    let second = csv(3)
    let offline = false
    vi.stubGlobal('fetch', vi.fn(async (endpoint: string) => {
      if (offline) throw new TypeError('Failed to fetch')
      return new Response(endpoint.endsWith('gid=1') ? first : second, { headers: { 'content-type': 'text/csv' } })
    }))
    await expect(refreshPublicSheets(standardSheets, null)).resolves.toBe(4)
    const initial = (await db.importedCompositions.toArray()).find((item) => item.kind === 'x16' && item.name === 'Утренний')!
    await toggleComposition(initial.id, true)
    const task: AssemblyTask = { id: 'assembly-task', planId: 'plan', compositionId: initial.id, compositionKind: initial.kind, compositionSnapshot: initial.items, name: initial.name, plannedQuantity: 5, completedQuantity: 0, status: 'confirmed', productionDate: '2026-11-18', createdAt: '2026-11-18T00:00:00Z' }
    await db.assemblyTasks.add(task)
    const expected = (await db.sheetConnections.get(standardSheets.id))!
    const known = await db.importedCompositions.toArray()
    first = csv(4, ['Вечерний', 'Утренний'], 'Обновлённый лот')
    second = csv(2)
    await expect(refreshPublicSheets(expected, expected)).rejects.toThrow('Лист «×30»')
    expect(await db.importedCompositions.toArray()).toEqual(known)
    expect(await db.sheetConnections.get(standardSheets.id)).toMatchObject({ lastSuccessAt: expected.lastSuccessAt, lastError: expect.stringContaining('×30') })
    offline = true
    await expect(refreshPublicSheets(expected, expected)).rejects.toThrow('Проверьте сеть')
    expect(await db.importedCompositions.toArray()).toEqual(known)
    expect(await db.warnings.where('type').equals('import').count()).toBe(2)
    offline = false
    second = csv(3)
    await expect(refreshPublicSheets(expected, expected)).resolves.toBe(4)
    const updated = await db.importedCompositions.get(initial.id)
    expect(updated).toMatchObject({ column: 3, enabled: false, items: [expect.objectContaining({ coffeeName: 'Обновлённый лот' }), ...Array(3).fill(expect.any(Object))] })
    expect(await db.assemblyTasks.get(task.id)).toEqual(task)
    expect((await db.sheetConnections.get(expected.id))?.lastError).toBeUndefined()
  })

  it('применяет актуальные позиции таблицы и сохраняет удаление состава после обновления', async () => {
    const connection = { ...standardSheets, selectedSheets: ['×16::1'] }
    let names = ['Утренний', 'Вечерний']
    vi.stubGlobal('fetch', vi.fn(async () => new Response(csv(4, names))))
    await refreshPublicSheets(connection, null)
    const [edited, removed] = await db.importedCompositions.orderBy('id').toArray()
    const items = edited.items.map((item, index) => index === 0 ? { ...item, coffeeName: 'Правильный лот' } : item)
    await updateImportedComposition(edited.id, items)
    await deleteComposition(removed.id, true)
    const expected = (await db.sheetConnections.get(connection.id))!
    await refreshPublicSheets(expected, expected)
    const refreshed = await db.importedCompositions.get(edited.id)
    expect(refreshed?.name).toBe(edited.name)
    expect(refreshed?.items.map((item) => item.coffeeName)).toEqual(['Лот 1', 'Лот 2', 'Лот 3', 'Лот 4'])
    expect(await db.importedCompositions.get(removed.id)).toMatchObject({ removed: true, enabled: false })
    expect(await db.importedCompositions.count()).toBe(2)
    names = [edited.name]
    const partial = (await db.sheetConnections.get(connection.id))!
    await refreshPublicSheets(partial, partial)
    expect(await db.importedCompositions.get(removed.id)).toMatchObject({ removed: true, enabled: false })
    names = ['Утренний', 'Вечерний']
    const restored = (await db.sheetConnections.get(connection.id))!
    await refreshPublicSheets(restored, restored)
    expect(await db.importedCompositions.toArray()).toHaveLength(2)
    expect(await db.importedCompositions.get(removed.id)).toMatchObject({ removed: true, enabled: false })
  })

  it('подставляет уникальные товары при фоновом обновлении, предупреждает о невыбранной позиции и закрывает предупреждение после выбора', async () => {
    const connection = { ...standardSheets, selectedSheets: ['×16::1'] }
    const setProduct = await testCatalogProduct('Утренний', 'sets')
    const lot2 = await testCatalogProduct('Дрип Страна 1 Лот 2', 'drips')
    const lot3 = await testCatalogProduct('Дрип Страна 1 Лот 3', 'drips')
    const lot4 = await testCatalogProduct('Дрип Страна 1 Лот 4', 'drips')
    const replacement = await testCatalogProduct('Дрип Замена', 'drips')
    const changed = csv(4, ['Утренний']).replace('Страна 1 / Лот 1', 'Страна 1 / Нужна замена')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(changed)))
    await refreshPublicSheets(connection, null)
    const saved = (await db.importedCompositions.toArray())[0]
    expect(saved).toMatchObject({ name: 'Утренний', moySkladProductId: setProduct })
    expect(saved.items.map((item) => item.moySkladProductId)).toEqual([undefined, lot2, lot3, lot4])
    expect(saved.items.every((item) => !('inventoryLotId' in item))).toBe(true)
    const warning = await db.warnings.where('type').equals('unmatched').filter((item) => item.compositionId === saved.id).first()
    expect(warning).toMatchObject({ read: false, message: expect.stringContaining('Нужна замена') })
    expect(compositionCapacity(saved.items, [])).toMatchObject({ maximum: 0, valid: false })

    await linkMoySkladComposition(saved.id, replacement, saved.items[0].id)
    const updated = (await db.importedCompositions.get(saved.id))!
    expect(updated.items[0]).toMatchObject({ moySkladProductId: replacement, coffeeName: 'Дрип Замена', country: 'МойСклад' })
    expect(updated.items[0]).not.toHaveProperty('inventoryLotId')
    expect(await db.warnings.get(warning!.id)).toMatchObject({ read: true })
    const other = await testCatalogProduct('Вторая замена', 'drips')
    await updateImportedComposition(saved.id, updated.items.map((item, index) => index === 1
      ? { ...item, country: 'МойСклад', coffeeName: 'Вторая замена', moySkladProductId: other } : item))
    const current = (await db.sheetConnections.get(connection.id))!
    await refreshPublicSheets(current, current)
    expect((await db.importedCompositions.get(saved.id))?.items.map(item => item.moySkladProductId)).toEqual([replacement, other, lot3, lot4])
    vi.stubGlobal('fetch', vi.fn(async () => new Response(changed.replace('Нужна замена', 'Другой кофе'))))
    const latest = (await db.sheetConnections.get(connection.id))!
    await refreshPublicSheets(latest, latest)
    expect((await db.importedCompositions.get(saved.id))?.items[0].moySkladProductId).not.toBe(replacement)
  })

  it('отклоняет устаревшее обновление, если другая вкладка уже сохранила снимок', async () => {
    const connection = { ...standardSheets, selectedSheets: ['×16::1'] }
    let contents = csv(4)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(contents)))
    await refreshPublicSheets(connection, null)
    const expected = (await db.sheetConnections.get(connection.id))!
    contents = csv(4, ['Актуальный', 'Вечерний'])
    await refreshPublicSheets(expected, expected)
    contents = csv(4, ['Устаревший', 'Вечерний'])
    await expect(refreshPublicSheets(expected, expected)).rejects.toThrow('Настройки таблицы изменились')
    expect((await db.importedCompositions.toArray()).map(({ name }) => name)).toContain('Актуальный')
    expect((await db.sheetConnections.get(connection.id))?.lastError).toBeUndefined()
  })

  it('считает срок обновления от успешного импорта и ограничивает повторы после ошибки', () => {
    const moment = Date.parse('2026-11-18T12:00:00Z')
    expect(isSheetRefreshDue({ ...standardSheets, lastSuccessAt: '2026-11-17T12:00:00Z' }, moment)).toBe(true)
    expect(isSheetRefreshDue({ ...standardSheets, lastSuccessAt: '2026-11-17T13:00:00Z' }, moment)).toBe(false)
    expect(isSheetRefreshDue({ ...standardSheets, lastAttemptAt: '2026-11-18T11:01:00Z' }, moment)).toBe(false)
    expect(isSheetRefreshDue({ ...standardSheets, url: 'Локальный CSV' }, moment)).toBe(false)
  })

})

describe('Ручные составы', () => {
  it('поддерживает ×6, Мега ×6, подписку и смешанную лимитку', () => {
    const drip = coffee('Дрип', 6)
    const mega = coffee('Мега', 6, 'mega')
    expect(() => validateManualComposition('Дрип', 'x6', [drip])).not.toThrow()
    expect(() => validateManualComposition('Мега', 'mega6', [mega])).not.toThrow()
    expect(() => validateManualComposition('Мега', 'mega6', [drip])).toThrow('пакетов Мега')
    const subscription = Array.from({ length: 6 }, (_, index) => coffee(String(index), 5))
    expect(() => validateManualComposition('Подписка', 'subscription', subscription)).not.toThrow()
    expect(() => validateManualComposition('Подписка', 'subscription', Array(6).fill(subscription[0]))).toThrow('разных лотов')
    expect(compositionCapacity([mega], [stock(mega, 24, 6)]).maximum).toBe(3)
    expect(compositionCapacity([drip, mega], [stock(drip, 12), stock(mega, 90)]).maximum).toBe(2)
    expect(() => validateManualComposition('СМОЛ', 'limit', [coffee('СМОЛ', 1, 'smol30')])).toThrow('обычные дрипы и Мега')
  })

  it('сохраняет название исходного лота для демонстрационных ×6 и Мега ×6', async () => {
    const source = { ...coffee('Перископ Мармелада', 6), country: 'Бразилия' }
    await addManualComposition('x6', [source], true)
    await addManualComposition('mega6', [{ ...source, formatId: 'mega' }], true)
    const compositions = await db.manualCompositions.toArray()
    expect(compositions.map(({ name }) => name)).toEqual(['Бразилия Перископ Мармелада х6', 'Бразилия Перископ Мармелада х6'])
    await deleteComposition(compositions[0].id, false)
    expect(await db.manualCompositions.count()).toBe(1)
  })

  it('сохраняет ID и состояние при редактировании ручной лимитки', async () => {
    await addManualComposition('limit', [coffee('Лот', 1)], await testCatalogProduct('Лимита', 'sets'))
    const [initial] = await db.manualCompositions.toArray()
    await toggleComposition(initial.id, false)
    await updateManualComposition(initial.id, 'limit', [coffee('Лот', 2)])
    expect(await db.manualCompositions.toArray()).toEqual([{ ...initial, enabled: false, items: [coffee('Лот', 2)] }])
  })
})
