import { expect, test } from '@playwright/test'
import { DEFAULT_SETTINGS, type MoySkladProduct } from '../src/domain/types'
import { moySkladStockScope } from '../src/domain/moySkladAssemblyStock'

test('разделяет сток по складам россыпи и наборов и позволяет выбрать складской дрип для состава', async ({ page }) => {
  const product = (index: number, name: string, category: 'drips' | 'sets' = 'drips', group = ''): MoySkladProduct => ({
    id: '00000000-0000-0000-0000-' + String(index).padStart(12, '0'),
    name, article: 'A-' + index, group, unit: 'шт.', type: 'product', active: true, categories: [category],
  })
  const setsPath = 'Готовая продукция/Дрип пакеты/Наборы дрипов'
  const products = [product(1, 'Бразилия'), product(2, 'Кения'), product(3, 'Перу'), product(4, 'Набор', 'sets', setsPath + '/х16/Новые'),
    product(8, 'Руанда'), product(9, 'Колумбия'), product(0, 'Закончившийся набор', 'sets', setsPath + '/х6'),
    product(10, 'Срочный набор', 'sets', setsPath + '/x6'),
    // Подгруппу «×30» намеренно оставляем пустой: она не должна занимать колонку,
    // а должна попадать в строку «Нет позиций» под доской.
    ...Array.from({ length: 49 }, (_, index) => product(11 + index, `Набор без оценки ${index + 1}`, 'sets',
      [setsPath, setsPath + '/Другое', setsPath + '/Другое', setsPath + '/х6 МЕГА'][index % 4])),
    product(60, 'Набор без оценки 50', 'sets', 'Готовая продукция/Дрип пакеты/Дрип пакеты Сорт 1')]
  const storeId = '00000000-0000-0000-0000-000000000005'
  const setsStoreId = '00000000-0000-0000-0000-000000000006'
  const commonStoreId = '00000000-0000-0000-0000-000000000007'
  const source = (id: string) => ({ groups: [{ id, includeSubgroups: false }], storeIds: [id, commonStoreId] })
  const timestamp = '2026-12-01T10:00:00.000Z'
  const settings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: timestamp, products },
    moySkladSources: { drips: source(storeId), sets: source(setsStoreId) } }
  const stock = products.map(({ id, categories }, index) => {
    const quantity = index < 8 ? [12, 0, 0, 60, 0, null, 0, 14][index] : 20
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
      country: 'Эфиопия', coffeeName: 'Мега Гуджи', formatId: 'mega', purpose: 'mega',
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
  const forecast = { asOf: timestamp, historyThrough: '2026-11-30', rows: [
    { id: products[3].id, storeId: setsStoreId, from: '2026-11-25', to: '2026-11-30', historyDays: 6, outcome: 30, rate: 5,
      available: 60, days: 12, unknownDays: 0, lastOutcome: '2026-11-29', stockoutDays: 0,
      startsAtFirstMovement: false, unassignedReserve: 0, preliminary: true, weeklyOutcomes: [
        { from: '2026-11-24', to: '2026-11-30', daysWithData: 6, outcome: 30 },
        { from: '2026-11-17', to: '2026-11-23', daysWithData: 7, outcome: 0 },
        { from: '2026-11-10', to: '2026-11-16', daysWithData: 0, outcome: null },
        { from: '2026-11-03', to: '2026-11-09', daysWithData: 0, outcome: null },
      ] },
    { id: products[3].id, storeId: commonStoreId, from: '2026-11-25', to: '2026-11-30', historyDays: 6, outcome: 0, rate: 0,
      available: 0, days: null, unknownDays: 0, lastOutcome: null, stockoutDays: 0,
      startsAtFirstMovement: false, unassignedReserve: 0, preliminary: true,
      weeklyOutcomes: [{ from: '2026-11-24', to: '2026-11-30', daysWithData: 7, outcome: 0 }] },
    { id: products[6].id, storeId: setsStoreId, from: '2026-11-03', to: '2026-11-30', historyDays: 28, outcome: 56, rate: 2,
      available: 0, days: 0, unknownDays: 0, lastOutcome: '2026-11-30', stockoutDays: 0,
      startsAtFirstMovement: false, unassignedReserve: 0, preliminary: false,
      weeklyOutcomes: [{ from: '2026-11-24', to: '2026-11-30', daysWithData: 7, outcome: 14 }] },
    { id: products[7].id, storeId: setsStoreId, from: '2026-11-03', to: '2026-11-30', historyDays: 28, outcome: 196, rate: 7,
      available: 14, days: 2, unknownDays: 0, lastOutcome: '2026-11-30', stockoutDays: 0,
      startsAtFirstMovement: false, unassignedReserve: 0, preliminary: false,
      weeklyOutcomes: [{ from: '2026-11-24', to: '2026-11-30', daysWithData: 7, outcome: 49 }] },
  ] }
  let forecastRequests = 0
  let forecastFailed = false
  await page.route(url => url.pathname === '/api/repository/set-forecast', route => {
    forecastRequests++
    expect(route.request().method()).toBe('GET')
    if (forecastRequests === 1) return route.fulfill({ json: { stage: 'history' } })
    return route.fulfill({ json: forecastFailed ? { error: { stage: 'history', message: 'Ошибка истории оборотов' } } : { report: forecast } })
  })
  await page.goto('/inventory')

  const table = page.getByRole('table', { name: 'Полуфабрикаты по товарам' })
  const parts = table.locator('tbody tr').filter({ has: page.getByRole('button', { name: 'Подробнее' }) })
  await expect(parts).toHaveCount(5)
  expect(forecastRequests).toBe(0)
  await expect(parts.first()).toContainText('Бразилия')
  await expect(parts.first()).toContainText('12 шт.')
  await expect(parts.filter({ hasText: 'Кения' })).toContainText('0 шт.')
  await expect(parts.filter({ hasText: 'Колумбия' })).toContainText('Нет данных')
  await expect(parts.filter({ hasText: 'Перу' })).toContainText('0 шт.')
  await parts.filter({ hasText: 'Руанда' }).getByRole('button').click()
  await expect(table.locator('dt').filter({ hasText: 'Основной' }).locator('..')).toContainText('5 шт.')
  await expect(table.locator('dt').filter({ hasText: 'Общий склад' }).locator('..')).toContainText('5 шт.')
  const sort = table.getByRole('button', { name: 'МойСклад', exact: true })
  await sort.click()
  await expect(parts.last()).toContainText('Колумбия')
  await sort.click()
  await expect(parts.first()).toContainText('Бразилия')
  await expect(parts.last()).toContainText('Колумбия')
  const warehouse = page.getByLabel('Склад МоегоСклада')
  const items = page.locator('ul[aria-label^="Остатки по товарам"] > li')
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)

  const setsTab = page.getByRole('button', { name: 'Наборы дрипов', exact: true })
  await setsTab.click()
  await expect(page.getByRole('status').filter({ hasText: 'Загружаем обороты по складам' })).toBeVisible()
  await expect(setsTab).toHaveAttribute('aria-pressed', 'true')
  const stockTabs = page.getByRole('group', { name: 'Разделы стока' })
  await expect(stockTabs).toBeVisible()
  await expect.poll(() => stockTabs.evaluate(element => getComputedStyle(element).flexWrap)).toBe('nowrap')
  await expect.poll(() => stockTabs.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await expect(warehouse.locator('option')).toHaveText(['Все выбранные склады', 'Склад наборов', 'Общий склад'])
  await expect(warehouse).toHaveValue('')
  const filters = page.getByRole('group', { name: 'Фильтр по сроку запаса' })
  const board = page.getByRole('group', { name: 'Подгруппы наборов' })
  const x6 = board.getByRole('region', { name: 'x6', exact: true })
  const x6Items = x6.getByRole('listitem')
  await expect(filters.getByRole('button', { name: 'Все товары · 53' })).toBeVisible()
  await expect(board.getByRole('heading', { level: 3 })).toHaveText(['Другое', 'x16', 'x6', 'x6 МЕГА'])
  await expect(board.getByRole('region')).toHaveCount(4)
  await expect(board.getByRole('region', { name: 'x30', exact: true })).toHaveCount(0)
  await expect(page.locator('.sku-stock-empty-groups')).toHaveText('Нет позиций: x30')
  await expect(board.getByRole('region', { name: 'x16', exact: true })).toContainText('A-4')
  await expect(page.getByRole('region', { name: 'Вне группы «Наборы дрипов»' })).toContainText('A-60')
  const columnCount = () => board.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)
  await expect.poll(columnCount).toBe(1)
  const detailsButton = x6Items.first().getByRole('button', { name: 'Подробнее' })
  for (const width of [1440, 1280, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(columnCount).toBe(1)
    await expect(detailsButton).toBeVisible()
    const lines = await detailsButton.evaluate(button => {
      const range = document.createRange()
      range.selectNodeContents(button.firstChild!)
      return range.getClientRects().length
    })
    expect(lines, `Подробнее при ширине ${width}`).toBe(1)
    expect(await detailsButton.evaluate(button => button.scrollWidth <= button.clientWidth)).toBe(true)
  }
  await detailsButton.click()
  await expect(detailsButton).toHaveAttribute('aria-expanded', 'true')
  await detailsButton.click()
  await expect(detailsButton).toHaveAttribute('aria-expanded', 'false')
  const productFilters = page.getByRole('group', { name: 'Фильтры товаров' })
  await expect(productFilters.getByLabel('Сортировка товаров')).toBeHidden()
  await productFilters.getByRole('button', { name: /Фильтры/ }).click()
  await expect(page.getByLabel('Сортировка товаров')).toHaveValue('forecast')
  await expect(x6Items.first()).toContainText('Склад наборов · Закончился')
  await expect(x6Items.nth(1)).toContainText('Склад наборов · ≈ 2 дн.')
  await filters.getByRole('button', { name: 'До 7 дней · 1', exact: true }).click()
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText('Срочный набор')
  await filters.getByRole('button', { name: 'Закончились · 1' }).click()
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText('Закончившийся набор')
  await filters.getByRole('button', { name: 'Без оценки · 50' }).click()
  await expect(items).toHaveCount(50)
  await expect(board.getByRole('heading', { level: 3 })).toHaveText(['Другое', 'x6 МЕГА'])
  await expect(page.locator('.sku-stock-empty-groups')).toHaveText('Нет позиций: x16, x30, x6')
  await page.getByLabel('Поиск товара').fill('A-60')
  await expect(filters.getByRole('button', { name: 'Без оценки · 1' })).toBeVisible()
  await expect(items).toHaveCount(1)
  await page.getByLabel('Поиск товара').clear()
  await filters.getByRole('button', { name: 'Все товары · 53' }).click()
  await page.getByLabel('Сортировка товаров').selectOption({ label: 'По расходу за 7 дней' })
  await expect(x6Items.first()).toContainText('49 наб. за 7 дней')
  await page.getByLabel('Сортировка товаров').selectOption({ label: 'По сроку запаса' })
  const stockedItem = items.filter({ has: page.locator('strong', { hasText: /^Набор$/ }) })
  const summary = stockedItem.getByRole('button')
  await expect(stockedItem).toContainText('60 наб.')
  await expect(stockedItem).toContainText('Склад наборов · ≈ 12 дн. · предварительно')
  await expect(stockedItem).toContainText('30 наб. за 6 из 7 дней')
  await warehouse.selectOption({ label: 'Общий склад' })
  await expect(stockedItem).toContainText('Общий склад · За период расхода нет')
  await expect(stockedItem).not.toContainText('≈ 12 дн.')
  await warehouse.selectOption('')
  await summary.focus()
  await summary.scrollIntoViewIfNeeded()
  const rowBounds = await summary.boundingBox()
  await summary.press('Enter')
  const details = stockedItem.locator('[id^="sku-stock-details-"]')
  await expect(details).toBeVisible()
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  expect(await summary.boundingBox()).toEqual(rowBounds)
  await expect(details.getByRole('heading', { name: 'Выбранные склады МойСклад' })).toBeVisible()
  await expect(details.getByText('Принятый снимок', { exact: true })).toBeVisible()
  await expect(details.getByRole('heading', { name: 'На сколько хватит запаса' })).toBeVisible()
  await expect(details).toContainText('Период 25.11.2026–30.11.2026')
  await expect(details).toContainText('5 наб. в день')
  await expect(details).toContainText('Выбыло за период')
  await expect(details).toContainText('30 наб.')
  await expect(details).toContainText('29.11.2026')
  await expect(details.getByText('Резерв сборки', { exact: true })).toBeVisible()
  await expect(details.getByRole('heading', { name: 'Склад наборов', exact: true })).toBeVisible()
  const weeks = details.getByRole('list', { name: 'Расход по неделям · Склад наборов' }).getByRole('listitem')
  await expect(weeks).toHaveCount(4)
  await expect(weeks.nth(0)).toContainText('24.11–30.11')
  await expect(weeks.nth(0)).toContainText('30 наб.')
  await expect(weeks.nth(0)).toContainText('6 из 7 дней с данными')
  await expect(weeks.nth(1)).toContainText('0 наб.')
  await expect(weeks.nth(2)).toContainText('Нет данных')
  await expect(details.getByRole('list', { name: 'Расход по неделям · Общий склад' })).toBeVisible()
  await summary.press('Enter')
  await expect(details).toHaveCount(0)
  await expect(summary).toBeFocused()
  await warehouse.selectOption({ label: 'Общий склад' })
  await summary.click()
  await expect(weeks).toHaveCount(0)
  await expect(details.getByRole('list', { name: 'Расход по неделям · Общий склад' })).toBeVisible()
  await expect(details.getByText('Основной', { exact: true })).toHaveCount(0)
  await summary.click()
  await expect(details).toHaveCount(0)
  await warehouse.selectOption('')
  await expect(page.getByRole('region', { name: 'Партии на стоке' })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(() => board.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByLabel('Сортировка товаров').selectOption({ label: 'По сроку запаса' })
  await expect(items).toHaveCount(53)
  await expect(x6Items.first()).toContainText('Склад наборов · Закончился')
  forecastFailed = true
  await page.getByRole('button', { name: 'Обновить прогноз' }).click()
  const failed = page.getByRole('status').filter({ hasText: 'Не удалось обновить прогноз' })
  await expect(failed).toContainText('Ошибка истории оборотов')
  await expect(failed).toContainText('Последний успешный расчёт')
  await expect(items).toHaveCount(53)
  forecastFailed = false
  await page.getByRole('button', { name: 'Повторить загрузку прогноза' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Рассчитано' })).toContainText('оценка для 3 из 53 наборов')
  await page.reload()
  await expect(setsTab).toHaveAttribute('aria-pressed', 'true')
  await expect(items).toHaveCount(53)
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Полуфабрикаты', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(parts).toHaveCount(5)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route('**/api/repository/command/updateMoySkladEntry', route => route.fulfill({ json: false }))
  await page.route('**/api/repository/command/markMoySkladAssembly', route => route.fulfill({ json: null }))
  await page.goto('/inventory?tab=tasks')
  await expect(page).toHaveURL(/admin[?]section=posting$/)
  await expect(page.getByRole('group', { name: 'Состояние задач' })).toBeVisible()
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
  await page.getByRole('button', { name: 'Новый состав' }).click()
  const ingredients = page.getByRole('combobox', { name: 'Товар Моего склада для позиции 1, поиск', exact: true })
  const ingredientList = page.getByRole('listbox', { name: 'Товар Моего склада для позиции 1', exact: true })
  await expect(page.getByRole('combobox', { name: 'Лот состава 1', exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Название', { exact: true })).toHaveCount(0)
  await ingredients.click()
  await ingredients.fill('проба без совпадений')
  await expect(ingredientList.getByRole('status')).toContainText('Ничего не найдено')
  await ingredients.fill('бразилия')
  await expect(ingredientList.getByRole('option', { name: /Кения/ })).toHaveCount(0)
  await ingredientList.getByRole('option', { name: 'Бразилия · A-1', exact: true }).click()
  await expect(ingredients).toHaveValue('Бразилия · A-1')
  await ingredients.fill('кения')
  await ingredients.press('Escape')
  await expect(ingredients).toHaveValue('Бразилия · A-1')
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeDisabled()
  const productSearch = page.getByRole('combobox', { name: 'Готовый набор в МоёмСкладе, поиск' })
  await productSearch.fill('A-4')
  await page.getByRole('option', { name: 'Набор · A-4', exact: true }).click()
  await expect(productSearch).toHaveValue(products[3].name + ' · ' + products[3].article)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeEnabled()
  await page.getByRole('combobox', { name: 'Тип', exact: true }).selectOption('mega6')
  await expect(ingredients).toHaveValue('')
  await ingredients.click()
  await ingredients.fill('кения')
  await expect(ingredientList.getByRole('option', { name: 'Кения · A-2', exact: true })).toHaveCount(1)
  await ingredientList.getByRole('option', { name: 'Кения · A-2', exact: true }).click()
  await expect(ingredients).toHaveValue('Кения · A-2')
  await expect(productSearch).toHaveValue(products[3].name + ' · ' + products[3].article)
  await expect(page.getByRole('button', { name: 'Сохранить состав' })).toBeEnabled()
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})
