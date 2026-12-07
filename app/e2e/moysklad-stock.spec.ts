import { expect, test } from '@playwright/test'
import { DEFAULT_SETTINGS, type MoySkladProduct } from '../src/domain/types'
import { moySkladStockScope } from '../src/domain/moySkladAssemblyStock'

test('разделяет сток по складам россыпи и наборов и позволяет выбрать складской дрип для состава', async ({ page }) => {
  const product = (index: number, name: string, category: 'drips' | 'sets' = 'drips'): MoySkladProduct => ({
    id: '00000000-0000-0000-0000-00000000000' + index,
    name, article: 'A-' + index, group: '', unit: 'шт.', type: 'product', active: true, categories: [category],
  })
  const products = [product(1, 'Бразилия'), product(2, 'Кения'), product(3, 'Перу'), product(4, 'Набор', 'sets'),
    product(8, 'Руанда'), product(9, 'Колумбия'), product(0, 'Закончившийся набор', 'sets')]
  const storeId = '00000000-0000-0000-0000-000000000005'
  const setsStoreId = '00000000-0000-0000-0000-000000000006'
  const commonStoreId = '00000000-0000-0000-0000-000000000007'
  const source = (id: string) => ({ groups: [{ id, includeSubgroups: false }], storeIds: [id, commonStoreId] })
  const timestamp = '2026-12-01T10:00:00.000Z'
  const settings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: timestamp, products },
    moySkladSources: { drips: source(storeId), sets: source(setsStoreId) } }
  const stock = products.map(({ id, categories }, index) => {
    const quantity = [12, 0, 0, 24, 0, null, 0][index]
    return { id, quantity, unit: 'шт.', stores: [
      categories.includes('sets') ? { storeId: setsStoreId, name: 'Склад наборов', quantity }
        : { storeId, name: 'Основной', quantity: index === 4 ? -5 : index === 5 ? 0 : quantity },
      { storeId: commonStoreId, name: 'Общий склад', quantity: index === 4 ? 5 : index === 5 ? null : 0 },
    ] }
  })
  const report = { snapshotAt: timestamp, rows: products.map((row, index) => ({
    ...row, physical: stock[index].quantity, stores: stock[index].stores, storesUnit: 'шт.',
    localPhysical: index === 1 ? 7 : null, assembled: null, local: 0, reserved: 0,
    total: stock[index].quantity, available: stock[index].quantity,
  })) }
  const snapshot = {
    role: 'admin',
    settings: { ...settings, moySkladSkuSnapshot: {
      startedAt: timestamp, fetchedAt: timestamp, scope: moySkladStockScope(settings), rows: stock,
    } },
    lots: [{ id: 'mega-lot', country: 'Эфиопия', name: 'Мега Гуджи', roastDate: '2026-12-01',
      weightKg: 12.5, degassingDays: 3, createdAt: timestamp },
    { id: 'release-lot', country: 'Перу', name: 'Тестовый выпуск', roastDate: '2026-12-01',
      weightKg: 12.5, degassingDays: 3, createdAt: timestamp, moySkladProductId: products[2].id }],
    productionEntries: [{ id: 'release', taskId: 'release-task', lotId: 'release-lot', quantity: 24,
      responsibleId: '', coefficientSnapshot: 100, createdAt: timestamp }],
    assemblyTasks: [{ id: 'assembly', planId: 'plan', compositionId: 'composition', compositionKind: 'x6',
      name: 'Тестовый набор', plannedQuantity: 4, completedQuantity: 4, status: 'completed',
      productionDate: '2026-12-01', createdAt: timestamp, moySkladProductId: products[3].id,
      compositionSnapshot: [{ id: 'item', formatId: 'drip', country: 'Перу', coffeeName: 'Тестовый выпуск',
        quantityPerSet: 6, moySkladProductId: products[2].id }] }],
    assemblyReports: [{ id: 'report', taskId: 'assembly', quantity: 4, deductions: [],
      productionDate: '2026-12-01', createdAt: timestamp }],
    inventory: [{ id: 'mega-batch', sourceLotId: 'mega-lot', productionTaskId: 'mega-task',
      country: 'Эфиопия', coffeeName: 'Мега Гуджи', formatId: 'mega', purpose: 'Мега ×6',
      quantity: 24, reserved: 0, manufacturedAt: timestamp, createdAt: timestamp, inBU: false }],
    importedCompositions: [],
  }
  await page.route(url => url.pathname === '/inventory', async route => {
    const response = await route.fetch()
    const html = (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">')
    await route.fulfill({ response, body: html })
  })
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: snapshot }))
  await page.route('**/api/repository/command/readMoySkladSkuStock', route => route.fulfill({ json: report }))
  const forecast = { asOf: timestamp, salesThrough: '2026-11-30', rows: [
    { id: products[3].id, from: '2026-11-25', to: '2026-11-30', historyDays: 6, sold: 18, rate: 3,
      available: 24, days: 8, unknownDays: 0, lastSale: '2026-11-29', stockoutDays: 0, startsAtFirstSale: false, preliminary: true },
    { id: products[6].id, from: '2026-11-03', to: '2026-11-30', historyDays: 28, sold: 56, rate: 2,
      available: 0, days: 0, unknownDays: 0, lastSale: '2026-11-30', stockoutDays: 0, startsAtFirstSale: false, preliminary: false },
  ] }
  let forecastRequests = 0
  let forecastFailed = false
  await page.route(url => url.pathname === '/api/repository/set-forecast', route => {
    forecastRequests++
    expect(route.request().method()).toBe('GET')
    if (forecastRequests === 1) return route.fulfill({ json: { stage: 'sales' } })
    return route.fulfill({ json: forecastFailed ? { error: { stage: 'sales', message: 'Ошибка истории продаж' } } : { report: forecast } })
  })
  await page.goto('/inventory')

  const list = page.getByRole('list', { name: 'Остатки по товарам' })
  const items = list.getByRole('listitem')
  await expect(items).toHaveCount(4)
  expect(forecastRequests).toBe(0)
  await expect(items.first()).toContainText('Бразилия')
  await expect(items.first()).toContainText('12 шт.')
  await expect(items.filter({ hasText: 'Кения' })).toContainText('7 шт.')
  await expect(items.filter({ hasText: 'Колумбия' })).toContainText('Нет данных')
  await expect(items.filter({ hasText: 'Руанда' })).toBeVisible()
  await expect(items.filter({ hasText: 'Перу' })).toHaveCount(0)
  const warehouse = page.getByLabel('Склад МоегоСклада')
  await warehouse.selectOption({ label: 'Общий склад' })
  await expect(items.filter({ hasText: 'Бразилия' })).toContainText('0 шт.')
  await expect(items).toHaveCount(4)
  await warehouse.selectOption({ label: 'Основной' })
  await page.getByLabel('Сортировка товаров').selectOption('externalAsc')
  await expect(items.first()).toContainText('Руанда')
  await page.getByLabel('Скрыть нулевые остатки').uncheck()
  await expect(items).toHaveCount(5)
  await expect(warehouse.locator('option')).toHaveText(['Все выбранные склады', 'Основной', 'Общий склад'])
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)

  const setsTab = page.getByRole('button', { name: 'Наборы дрипов', exact: true })
  await setsTab.click()
  await expect(page.getByRole('status').filter({ hasText: 'Загружаем продажи' })).toBeVisible()
  await expect(setsTab).toHaveAttribute('aria-pressed', 'true')
  await expect(warehouse.locator('option')).toHaveText(['Все выбранные склады', 'Склад наборов', 'Общий склад'])
  await expect(warehouse).toHaveValue('')
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText('24 наб.')
  await expect(items.first()).toContainText('Прогноз · ≈ 8 дн. · предварительно')
  const summary = items.first().locator('summary')
  await summary.focus()
  await summary.press('Enter')
  await expect(items.first().getByRole('heading', { name: 'МойСклад · принятые остатки' })).toBeVisible()
  await expect(items.first().getByRole('heading', { name: 'Остатки в учёте' })).toBeVisible()
  await expect(items.first().getByRole('heading', { name: 'На сколько хватит запаса' })).toBeVisible()
  await expect(items.first()).toContainText('Период 25.11.2026–30.11.2026')
  await expect(items.first()).toContainText('3 наб. в день')
  await expect(items.first()).toContainText('Продано за период')
  await expect(items.first()).toContainText('18 наб.')
  await expect(items.first()).toContainText('29.11.2026')
  await expect(items.first().getByText('Доступно', { exact: true })).toBeVisible()
  await expect(items.first().getByText('Склад наборов', { exact: true })).toBeVisible()
  await expect(items.first().getByText('Основной', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Партии на стоке' })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.getByLabel('Сортировка товаров').selectOption({ label: 'По сроку запаса' })
  await expect(items).toHaveCount(2)
  await expect(items.first()).toContainText('Прогноз · Закончился')
  forecastFailed = true
  await page.getByRole('button', { name: 'Обновить прогноз' }).click()
  const failed = page.getByRole('status').filter({ hasText: 'Не удалось обновить прогноз' })
  await expect(failed).toContainText('Ошибка истории продаж')
  await expect(failed).toContainText('Последний успешный расчёт')
  await expect(items).toHaveCount(2)
  forecastFailed = false
  await page.getByRole('button', { name: 'Повторить загрузку прогноза' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Рассчитано' })).toContainText('оценка для 2 из 2 наборов')
  await page.reload()
  await expect(setsTab).toHaveAttribute('aria-pressed', 'true')
  await expect(items).toHaveCount(1)
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Россыпь дрипов', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(warehouse.locator('option')).toHaveText(['Все выбранные склады', 'Основной', 'Общий склад'])

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route('**/api/repository/command/updateMoySkladEntry', route => route.fulfill({ json: false }))
  await page.route('**/api/repository/command/markMoySkladAssembly', route => route.fulfill({ json: null }))
  await page.getByRole('button', { name: 'Задачи', exact: true }).click()
  const release = page.getByRole('listitem').filter({ hasText: 'Тестовый выпуск' })
  const assembly = page.getByRole('listitem').filter({ hasText: 'Тестовый набор' })
  await release.getByRole('button', { name: 'Указать проведённое количество' }).click()
  await release.getByRole('spinbutton', { name: 'Проведено, шт.' }).fill('3')
  const releaseSave = page.waitForRequest('**/api/repository/command/updateMoySkladEntry')
  await release.getByRole('button', { name: 'Сохранить количество' }).click()
  expect((await releaseSave).postDataJSON()).toEqual(['release', 3, ''])
  await expect(release.getByRole('spinbutton')).toHaveCount(0)

  const href = 'https://online.moysklad.ru/app/#operation'
  await assembly.getByRole('button', { name: 'Добавить ссылку на техоперацию' }).click()
  await assembly.getByLabel('Ссылка на техоперацию').fill(href)
  const assemblySave = page.waitForRequest('**/api/repository/command/markMoySkladAssembly')
  await assembly.getByRole('button', { name: 'Сохранить', exact: true }).click()
  expect((await assemblySave).postDataJSON()).toEqual(['report', 0, href])
  await expect(assembly.getByLabel('Ссылка на техоперацию')).toHaveCount(0)

  await page.getByRole('link', { name: 'Составы', exact: true }).click()
  await page.getByRole('button', { name: 'Ручной состав' }).click()
  const ingredients = page.getByLabel('Лот состава 1')
  const lotSearch = page.getByRole('searchbox', { name: 'Поиск дрипа 1 по стоку' })
  await lotSearch.fill('проба без совпадений')
  await expect(page.getByText('Дрипы с таким названием или страной не найдены.')).toBeVisible()
  await lotSearch.fill('бразилия')
  await expect(ingredients.getByRole('option', { name: /Кения/ })).toHaveCount(0)
  await ingredients.selectOption('moysklad-sku:' + products[0].id)
  await lotSearch.fill('кения')
  await expect(ingredients).toHaveValue('moysklad-sku:' + products[0].id)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeDisabled()
  const productSearch = page.getByRole('combobox', { name: 'Готовый набор в МоёмСкладе, поиск' })
  await productSearch.fill('A-4')
  await expect(page.getByRole('option', { name: /Набор/ })).toBeVisible()
  await productSearch.press('Enter')
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue(products[3].name)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeEnabled()
  await page.getByRole('combobox', { name: 'Тип', exact: true }).selectOption('mega6')
  await page.getByRole('button', { name: /Снять выбор: Набор/ }).click()
  await ingredients.selectOption('mega-lot')
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeDisabled()
  await productSearch.fill('A-4')
  await expect(page.getByRole('option', { name: /Набор/ })).toBeVisible()
  await productSearch.press('Enter')
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue(products[3].name)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeEnabled()
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})
