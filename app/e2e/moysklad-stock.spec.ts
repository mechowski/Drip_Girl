import { expect, test } from '@playwright/test'
import { DEFAULT_SETTINGS, type MoySkladProduct } from '../src/domain/types'
import { moySkladStockScope } from '../src/domain/moySkladAssemblyStock'

test('показывает остатки по складу и позволяет выбрать складской дрип для состава', async ({ page }) => {
  const product = (index: number, name: string, category: 'drips' | 'sets' = 'drips'): MoySkladProduct => ({
    id: '00000000-0000-0000-0000-00000000000' + index,
    name, article: 'A-' + index, group: '', unit: 'шт.', type: 'product', active: true, categories: [category],
  })
  const products = [product(1, 'Бразилия'), product(2, 'Кения'), product(3, 'Перу'), product(4, 'Набор', 'sets')]
  const storeId = '00000000-0000-0000-0000-000000000005'
  const source = { groups: [{ id: storeId, includeSubgroups: false }], storeIds: [storeId] }
  const timestamp = '2026-12-01T10:00:00.000Z'
  const settings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: timestamp, products },
    moySkladSources: { drips: source, sets: source } }
  const stock = products.map(({ id }, index) => {
    const quantity = [12, 4, 0, 0][index]
    return { id, quantity, unit: 'шт.', stores: [{ storeId, name: 'Основной', quantity }] }
  })
  const report = { snapshotAt: timestamp, rows: products.map((row, index) => ({
    ...row, physical: stock[index].quantity, stores: stock[index].stores, storesUnit: 'шт.',
    localPhysical: index === 1 ? 7 : null, assembled: null, local: 0, reserved: 0,
    total: stock[index].quantity, available: stock[index].quantity,
  })) }
  const snapshot = {
    settings: { ...settings, moySkladSkuSnapshot: {
      startedAt: timestamp, fetchedAt: timestamp, scope: moySkladStockScope(settings), rows: stock,
    } },
    lots: [{ id: 'mega-lot', country: 'Эфиопия', name: 'Мега Гуджи', roastDate: '2026-12-01',
      weightKg: 12.5, degassingDays: 3, createdAt: timestamp }],
    inventory: [{ id: 'mega-batch', sourceLotId: 'mega-lot', productionTaskId: 'mega-task',
      country: 'Эфиопия', coffeeName: 'Мега Гуджи', formatId: 'mega', purpose: 'Мега ×6',
      quantity: 24, reserved: 0, manufacturedAt: timestamp, createdAt: timestamp, inBU: false }],
    importedCompositions: [],
  }
  await page.route('**/inventory', async route => {
    const response = await route.fetch()
    const html = (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">')
    await route.fulfill({ response, body: html })
  })
  await page.route('**/api/repository/session', route => route.fulfill({ json: { role: 'admin' } }))
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: snapshot }))
  await page.route('**/api/repository/command/readMoySkladSkuStock', route => route.fulfill({ json: report }))
  await page.goto('/inventory')

  const list = page.getByRole('list', { name: 'Остатки по товарам' })
  const items = list.getByRole('listitem')
  await expect(items).toHaveCount(2)
  await expect(items.first()).toContainText('Бразилия')
  await expect(items.first()).toContainText('12 шт.')
  await expect(items.last()).toContainText('7 шт.')
  await page.getByLabel('Склад МоегоСклада').selectOption({ label: 'Основной' })
  await page.getByLabel('Сортировка товаров').selectOption('externalAsc')
  await expect(items.first()).toContainText('Кения')
  await page.getByLabel('Скрыть нулевые остатки').uncheck()
  await expect(items).toHaveCount(4)
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('link', { name: 'Составы', exact: true }).click()
  await page.getByRole('button', { name: 'Ручной состав' }).click()
  const ingredients = page.getByLabel('Лот состава 1')
  await ingredients.selectOption('moysklad-sku:' + products[0].id)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeDisabled()
  await page.getByRole('combobox', { name: 'Готовый набор в МоёмСкладе, поиск' }).fill('A-4')
  await page.getByRole('option', { name: /Набор/ }).click()
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue(products[3].name)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeEnabled()
  await page.getByRole('combobox', { name: 'Тип', exact: true }).selectOption('mega6')
  await page.getByRole('button', { name: /Снять выбор: Набор/ }).click()
  await ingredients.selectOption('mega-lot')
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeDisabled()
  await page.getByRole('combobox', { name: 'Готовый набор в МоёмСкладе, поиск' }).fill('A-4')
  await page.getByRole('option', { name: /Набор/ }).click()
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue(products[3].name)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeEnabled()
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})
