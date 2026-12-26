import { expect, test } from '@playwright/test'
import { DEFAULT_SETTINGS, type AppSettings, type ManualComposition, type MoySkladProduct, type MoySkladSources } from '../src/domain/types'
import { moySkladStockScope } from '../src/domain/moySkladAssemblyStock'

const timestamp = '2026-12-01T10:00:00.000Z'
const productId = (index: number) => '00000000-0000-0000-0000-' + String(index).padStart(12, '0')
const groupId = '00000000-0000-0000-0000-000000000011'
const storeId = '00000000-0000-0000-0000-000000000012'
const products: MoySkladProduct[] = [
  { id: productId(1), name: 'Дрип пакет Гуджи', article: '', group: 'Дрипы', unit: 'шт.', type: 'product', active: true, categories: ['drips'] },
  { id: productId(2), name: 'Дрип пакет Уила', article: '', group: 'Дрипы', unit: 'шт.', type: 'product', active: true, categories: ['drips'] },
]
const sources: MoySkladSources = {
  drips: { groups: [{ id: groupId, includeSubgroups: false }], storeIds: [storeId] },
  sets: { groups: [], storeIds: [] },
  smols: { groups: [], storeIds: [] },
  smolProducts: { groups: [], storeIds: [] },
}
const composition: ManualComposition = {
  id: 'plan-composition', name: 'Контрольный набор', kind: 'x6', enabled: true, createdAt: timestamp,
  items: [
    { id: 'bound-stock', country: 'Эфиопия', coffeeName: 'Гуджи', formatId: 'drip', quantityPerSet: 5, moySkladProductId: products[0].id },
    { id: 'bound-empty', country: 'Колумбия', coffeeName: 'Уила', formatId: 'drip', quantityPerSet: 5, moySkladProductId: products[1].id },
    { id: 'unbound', country: 'Кения', coffeeName: 'Ньери', formatId: 'drip', quantityPerSet: 5 },
  ],
}
const settings = (scope: string): AppSettings => {
  const base: AppSettings = {
    ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: timestamp, products }, moySkladSources: sources,
    moySkladSkuSnapshot: {
      startedAt: timestamp, fetchedAt: timestamp, scope, rows: [
        { id: products[0].id, quantity: 12, unit: 'шт.' },
        { id: products[1].id, quantity: 0, unit: 'шт.' },
      ],
    },
  }
  return base
}

async function openPlan(page: import('@playwright/test').Page, view: AppSettings) {
  const snapshot = {
    role: 'admin', settings: view, lots: [], productionEntries: [], assemblyTasks: [], assemblyReports: [], inventory: [],
    importedCompositions: [], manualCompositions: [{ ...composition, kind: 'limit' }], assemblyPlans: [],
  }
  await page.route(url => url.pathname === '/assembly', async route => {
    const response = await route.fetch()
    const html = (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">')
    await route.fulfill({ response, body: html })
  })
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: snapshot }))
  await page.goto('/assembly')
  await page.getByRole('button', { name: 'План', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Доступные составы' })).toBeVisible()
}

test('план подписывает позиции по товару МС и показывает остаток, отсутствие остатка и отсутствие товара', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00Z'))
  const valid = settings(moySkladStockScope(settings('probe')))
  await openPlan(page, valid)
  await expect(page.getByRole('status').filter({ hasText: 'Последний успешный снимок' })).toContainText('01.12.2026, 13:00')
  await expect(page.locator('.plan-card li').filter({ hasText: 'Эфиопия / Гуджи' }).getByText('5 шт. в наборе · 12 шт. доступно', { exact: true })).toBeVisible()
  await expect(page.locator('.plan-card li').filter({ hasText: 'Колумбия / Уила' }).getByText('5 шт. в наборе · нет остатка по товару Моего склада', { exact: true })).toBeVisible()
  await expect(page.locator('.plan-card li').filter({ hasText: 'Кения / Ньери' }).getByText('5 шт. в наборе · товар Моего склада не выбран', { exact: true })).toBeVisible()
  await expect(page.getByText('лот не сопоставлен', { exact: true })).toHaveCount(0)
  await expect(page.getByText('требуется сопоставление', { exact: true })).toHaveCount(0)
})

test('план поясняет, что снимок остатков МС устарел после смены источников', async ({ page }) => {
  const stale = settings(moySkladStockScope({ ...settings('probe'), moySkladUnitsPerItem: { [products[0].id]: 2 } }))
  await openPlan(page, stale)
  await expect(page.getByRole('status').filter({ hasText: 'Остатки Моего склада не обновлены' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть МойСклад', exact: true })).toHaveAttribute('href', '/admin?section=moysklad')
  await expect(page.locator('.plan-card li').filter({ hasText: 'Эфиопия / Гуджи' }).getByText('5 шт. в наборе · нет остатка по товару Моего склада', { exact: true })).toBeVisible()
  await expect(page.getByText('лот не сопоставлен', { exact: true })).toHaveCount(0)
})

test('общий поиск по группам составов и выравнивание длинной лимитки', async ({ page }) => {
  const snapshot = {
    role: 'admin', settings: DEFAULT_SETTINGS, lots: [], productionEntries: [], assemblyTasks: [], assemblyReports: [], inventory: [],
    importedCompositions: [], assemblyPlans: [], manualCompositions: [composition, {
      ...composition, id: 'limited', kind: 'limit', name: 'Праздничная серия',
      items: composition.items.map(item => ({ ...item, country: 'МойСклад', coffeeName: 'Дрип пакет специальной серии ' + item.coffeeName })),
    }],
  }
  await page.route(url => url.pathname === '/compositions', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">') })
  })
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: snapshot }))
  await page.goto('/compositions')
  const search = page.getByRole('searchbox')
  await expect(search).toHaveCount(1)
  await search.fill('Гуджи')
  const tables = page.locator('.compositions-table')
  await expect(tables).toHaveCount(2)
  await expect(tables.last()).not.toContainText('МойСклад /')
  await expect(tables.last()).toContainText('Обычный дрип')
  for (const selector of ['.stock-status', '.stock-destinations']) {
    const positions = await tables.locator(selector).evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().left))
    expect(positions[0]).toBe(positions[1])
  }
  await search.fill('праздничная')
  await expect(tables).toHaveCount(1)
  await search.fill('нет такого набора')
  await expect(page.getByText('Ничего не найдено. Измените запрос.')).toBeVisible()
  await search.clear()
  await expect(tables).toHaveCount(2)
})
