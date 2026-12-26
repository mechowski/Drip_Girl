import Dexie from 'dexie'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SCHEMA_VERSION, type AppSettings, type MoySkladSources } from '@/domain/types'
import { MOYSKLAD_SOURCE_KINDS, MOYSKLAD_SOURCE_LABELS, MOYSKLAD_SOURCE_SHORT_LABELS, buildMoySkladDirectoryTree, completeMoySkladSources, hasLotCatalog, moySkladSourceGroupConflicts } from '@/domain/moySkladSources'
import { isMoySkladSnapshotOverdue, moySkladStockScope, moySkladStockSnapshotState } from '@/domain/moySkladAssemblyStock'
import { db } from '@/persistence/db'
import { migrateStoredData } from '@/persistence/migrations'
import { moySkladSkuReport } from '@/persistence/moySkladSku'
import { readAppSnapshot } from '@/persistence/snapshot'

const group = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const storeId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

it('помечает задержку снимка после двух часов', () => {
  const fetchedAt = '2026-12-26T10:00:00Z'
  expect(isMoySkladSnapshotOverdue(fetchedAt, Date.parse('2026-12-26T11:59:59Z'))).toBe(false)
  expect(isMoySkladSnapshotOverdue(fetchedAt, Date.parse('2026-12-26T12:00:00Z'))).toBe(true)
})

const oldMoySkladSources = {
  drips: { groups: [{ id: group, includeSubgroups: true }], storeIds: [storeId] },
  sets: { groups: [], storeIds: [] },
}

afterEach(async () => {
  db.close()
  await Dexie.delete(db.name)
})

describe('источники МоегоСклада', () => {
  it('собирает дерево групп товаров по путям справочника', () => {
    const tree = buildMoySkladDirectoryTree([
      { id: 'drips', name: 'Дрипы', path: 'Продукция/Дрипы' },
      { id: 'smols', name: 'Смолы', path: 'Продукция/Смолы' },
      { id: 'smol30', name: 'СМОЛ 30 г', path: 'Продукция/Смолы/СМОЛ 30 г' },
    ])

    expect(tree).toEqual([{
      key: 'Продукция', label: 'Продукция', path: 'Продукция', children: [
        { key: 'Продукция/Дрипы', label: 'Дрипы', path: 'Продукция/Дрипы', id: 'drips', children: [] },
        { key: 'Продукция/Смолы', label: 'Смолы', path: 'Продукция/Смолы', id: 'smols', children: [
          { key: 'Продукция/Смолы/СМОЛ 30 г', label: 'СМОЛ 30 г', path: 'Продукция/Смолы/СМОЛ 30 г', id: 'smol30', children: [] },
        ] },
      ],
    }])
  })

  it('не теряет две группы с одинаковым путём', () => {
    const tree = buildMoySkladDirectoryTree([
      { id: 'first', name: 'Склад', path: 'Склад' },
      { id: 'second', name: 'Склад', path: 'Склад' },
    ])
    expect(tree.map(node => [node.id, node.label])).toEqual([['first', 'Склад'], ['second', 'Склад']])
  })

  it('дополняет старые источники пустыми категориями смолов', () => {
    const sources = completeMoySkladSources(oldMoySkladSources as unknown as Partial<MoySkladSources>)
    expect(sources).toEqual({
      ...oldMoySkladSources, smols: { groups: [], storeIds: [] }, smolProducts: { groups: [], storeIds: [] },
    })
    expect(MOYSKLAD_SOURCE_KINDS).toEqual(['drips', 'sets', 'smols', 'smolProducts'])
    expect(MOYSKLAD_SOURCE_LABELS.smols).toBe('Смолы — полуфабрикат для сборки')
    expect(MOYSKLAD_SOURCE_LABELS.smolProducts).toBe('Смолы — готовая продукция')
  })

  it('даёт короткие подписи для плотных мест, сохраняя полные имена', () => {
    expect(MOYSKLAD_SOURCE_SHORT_LABELS).toEqual({
      drips: 'Дрипы',
      sets: 'Готовые наборы',
      smols: 'Смолы · полуфабрикат',
      smolProducts: 'Смолы · готовая продукция',
    })
    for (const kind of MOYSKLAD_SOURCE_KINDS) {
      expect(MOYSKLAD_SOURCE_SHORT_LABELS[kind].length).toBeLessThanOrEqual(MOYSKLAD_SOURCE_LABELS[kind].length)
    }
    expect(MOYSKLAD_SOURCE_LABELS.smols).not.toBe(MOYSKLAD_SOURCE_SHORT_LABELS.smols)
    expect(MOYSKLAD_SOURCE_LABELS.smolProducts).not.toBe(MOYSKLAD_SOURCE_SHORT_LABELS.smolProducts)
  })

  it('считает словарь лотов доступным только при наличии товаров', () => {
    const timestamp = '2026-12-01T10:00:00.000Z'
    const drip = {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', name: 'Дрип', article: 'D-1', group: 'Дрипы',
      unit: 'шт.', type: 'product' as const, categories: ['drips' as const], active: true,
    }
    expect(hasLotCatalog()).toBe(false)
    expect(hasLotCatalog({ updatedAt: timestamp, products: [] })).toBe(false)
    expect(hasLotCatalog({ updatedAt: timestamp, products: [drip] })).toBe(true)
  })

  it('включает выбранные для смолов группы и склады в область снимка остатков', () => {
    const empty = { ...DEFAULT_SETTINGS, moySkladSources: completeMoySkladSources() }
    const withSmolStore = {
      ...empty,
      moySkladSources: { ...empty.moySkladSources, smols: { groups: [], storeIds: [storeId] } },
    }
    const withSmolGroup = {
      ...empty,
      moySkladSources: { ...empty.moySkladSources, smols: { groups: [{ id: group, includeSubgroups: true }], storeIds: [] } },
    }
    const withSmolProducts = {
      ...empty,
      moySkladSources: { ...empty.moySkladSources, smolProducts: { groups: [], storeIds: [storeId] } },
    }
    const legacy = { ...empty, moySkladSources: {
      drips: { groups: [], storeIds: [] }, sets: { groups: [], storeIds: [] },
    } as unknown as MoySkladSources }
    expect(moySkladStockScope(legacy)).toBe(moySkladStockScope(empty))
    expect(moySkladStockScope(withSmolStore)).not.toBe(moySkladStockScope(empty))
    expect(moySkladStockScope(withSmolGroup)).not.toBe(moySkladStockScope(empty))
    expect(moySkladStockScope(withSmolProducts)).not.toBe(moySkladStockScope(empty))
  })

  it('различает отсутствующий, актуальный и устаревший снимок остатков', () => {
    const timestamp = '2026-12-01T10:00:00.000Z'
    const sources: MoySkladSources = {
      drips: { groups: [{ id: group, includeSubgroups: false }], storeIds: [storeId] },
      sets: { groups: [], storeIds: [] },
      smols: { groups: [], storeIds: [] },
      smolProducts: { groups: [], storeIds: [] },
    }
    const base: AppSettings = { ...DEFAULT_SETTINGS, moySkladSources: sources }
    expect(moySkladStockSnapshotState(base)).toBe('missing')
    const snapshot = { startedAt: timestamp, fetchedAt: timestamp, scope: moySkladStockScope(base), rows: [] }
    expect(moySkladStockSnapshotState({ ...base, moySkladSkuSnapshot: snapshot })).toBe('ok')
    expect(moySkladStockSnapshotState({ ...base, moySkladUnitsPerItem: { [group]: 2 }, moySkladSkuSnapshot: snapshot })).toBe('stale')
  })

  it('находит группу, выбранную сразу в нескольких категориях источников', () => {
    const duplicated: MoySkladSources = {
      drips: { groups: [], storeIds: [] },
      sets: { groups: [{ id: group, includeSubgroups: false }], storeIds: [storeId] },
      smols: { groups: [], storeIds: [] },
      smolProducts: { groups: [{ id: group, includeSubgroups: false }], storeIds: [storeId] },
    }
    expect(moySkladSourceGroupConflicts(duplicated)).toEqual([{ groupId: group, kinds: ['sets', 'smolProducts'] }])
    expect(moySkladSourceGroupConflicts({ ...duplicated, sets: { groups: [], storeIds: [storeId] } })).toEqual([])
  })

  it('считает прежний снимок устаревшим после появления склада у смолов', async () => {
    const timestamp = '2026-12-01T10:00:00.000Z'
    const productId = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
    const legacy = { ...DEFAULT_SETTINGS, moySkladSources: oldMoySkladSources } as unknown as AppSettings
    const legacyScope = moySkladStockScope(legacy)
    await db.open()
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      moySkladSources: {
        ...completeMoySkladSources(oldMoySkladSources),
        smols: { groups: [], storeIds: [storeId] },
      },
      moySkladCatalog: { updatedAt: timestamp, products: [{
        id: productId, name: 'СМОЛ 30 г', article: '', group: 'Смолы', unit: 'шт.', type: 'product', categories: ['smols'], active: true,
      }] },
      moySkladSkuSnapshot: { startedAt: timestamp, fetchedAt: timestamp, scope: legacyScope, rows: [] },
    })
    const report = moySkladSkuReport(await readAppSnapshot())
    expect(report.staleSnapshot).toBe(true)
    expect(report.rows.find(row => row.id === productId)).toMatchObject({ categories: ['smols'], physical: null, available: null })
  })

  it('обновление Dexie со схемы 9 добавляет обе категории смолов в сохранённые источники', async () => {
    const previous = new Dexie(db.name)
    previous.version(9).stores({ settings: 'id' })
    await previous.open()
    try {
      await previous.table('settings').add({
        ...DEFAULT_SETTINGS, schemaVersion: 9, moySkladSources: oldMoySkladSources,
      } as unknown as AppSettings)
    } finally { previous.close() }

    await db.open()
    expect(db.verno).toBe(SCHEMA_VERSION)
    const settings = (await db.settings.get('settings'))!
    expect(settings.schemaVersion).toBe(SCHEMA_VERSION)
    expect(settings.moySkladSources).toEqual({
      ...oldMoySkladSources, smols: { groups: [], storeIds: [] }, smolProducts: { groups: [], storeIds: [] },
    })
  })

  it('обновление Dexie со схемы 10 сохраняет полуфабрикаты и добавляет готовую продукцию', async () => {
    const smols = { groups: [{ id: group, includeSubgroups: false }], storeIds: [storeId] }
    const previous = new Dexie(db.name)
    previous.version(10).stores({ settings: 'id' })
    await previous.open()
    try {
      await previous.table('settings').add({
        ...DEFAULT_SETTINGS, schemaVersion: 10,
        moySkladSources: { ...completeMoySkladSources(oldMoySkladSources), smols },
      } as unknown as AppSettings)
    } finally { previous.close() }

    await db.open()
    const settings = (await db.settings.get('settings'))!
    expect(settings.schemaVersion).toBe(SCHEMA_VERSION)
    expect(settings.moySkladSources?.smols).toEqual(smols)
    expect(settings.moySkladSources?.smolProducts).toEqual({ groups: [], storeIds: [] })
  })

  it('серверная миграция со схемы 10 сохраняет полуфабрикаты и добавляет готовую продукцию', async () => {
    const smols = { groups: [{ id: group, includeSubgroups: false }], storeIds: [storeId] }
    await db.open()
    await db.settings.put({
      ...DEFAULT_SETTINGS, schemaVersion: 10, moySkladSources: { ...oldMoySkladSources, smols },
    } as unknown as AppSettings)
    expect(await migrateStoredData()).toBe(true)
    expect(await migrateStoredData()).toBe(false)
    const settings = (await db.settings.get('settings'))!
    expect(settings.schemaVersion).toBe(SCHEMA_VERSION)
    expect(settings.moySkladSources).toEqual({ ...oldMoySkladSources, smols, smolProducts: { groups: [], storeIds: [] } })
    expect(settings.purposes).toEqual(DEFAULT_SETTINGS.purposes)
  })
})
