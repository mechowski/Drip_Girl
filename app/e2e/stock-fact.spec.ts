import { expect, test } from '@playwright/test'
import { DEFAULT_SETTINGS, type MoySkladProduct } from '../src/domain/types'
import { moySkladStockScope } from '../src/domain/moySkladAssemblyStock'

test('вводит факт в цеху, считает дальний склад и сохраняет карточку товара', async ({ page }) => {
  const timestamp = '2026-12-17T10:00:00.000Z'
  const product = (index: number, name: string, group: string, category: 'sets' | 'drips'): MoySkladProduct => ({
    id: '00000000-0000-0000-0000-' + String(index).padStart(12, '0'),
    name, article: 'A-' + index, group, unit: 'шт.', type: 'product', active: true, categories: [category],
  })
  const setsPath = 'Готовая продукция/Дрип пакеты/Наборы дрипов'
  const products = [
    product(1, 'Набор дрипов Кения Кайнамуи', setsPath + '/х6', 'sets'),
    product(2, 'Ассорти Мега дрипов 6 шт. "Страшилки на ночь"', setsPath + '/х6 МЕГА', 'sets'),
    product(3, 'Дрип пакет Кения Кайнамуи', 'Полуфабрикаты/Дриппакеты Россыпь', 'drips'),
  ]
  const storeId = '00000000-0000-0000-0000-000000000010'
  const source = (id: string) => ({ groups: [{ id, includeSubgroups: false }], storeIds: [storeId] })
  const settings = {
    ...DEFAULT_SETTINGS, updatedAt: timestamp,
    moySkladCatalog: { updatedAt: timestamp, products },
    moySkladSources: { drips: source('00000000-0000-0000-0000-000000000011'), sets: source('00000000-0000-0000-0000-000000000012') },
    moySkladSkuSnapshot: {
      startedAt: timestamp, fetchedAt: timestamp, scope: moySkladStockScope({
        ...DEFAULT_SETTINGS,
        moySkladCatalog: { updatedAt: timestamp, products },
        moySkladSources: { drips: source('00000000-0000-0000-0000-000000000011'), sets: source('00000000-0000-0000-0000-000000000012') },
      }),
      rows: [
        { id: products[0].id, quantity: 19, unit: 'шт.', stores: [{ storeId, name: 'Склад', quantity: 19 }] },
        { id: products[1].id, quantity: 265, unit: 'шт.', stores: [{ storeId, name: 'Склад', quantity: 265 }] },
        { id: products[2].id, quantity: 10, unit: 'шт.', stores: [{ storeId, name: 'Склад', quantity: 10 }] },
      ],
    },
  }
  let snapshot = {
    role: 'admin',
    settings,
    lots: [],
    productionEntries: [],
    assemblyTasks: [],
    assemblyReports: [],
    inventory: [],
    importedCompositions: [],
  }
  await page.route(url => url.pathname === '/inventory', async route => {
    const response = await route.fetch()
    const html = (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">')
    await route.fulfill({ response, body: html })
  })
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: snapshot }))
  const updates: unknown[][] = []
  await page.route('**/api/repository/command/updateStockFact', async route => {
    const args = route.request().postDataJSON() as [string, Record<string, unknown>]
    updates.push(args)
    const facts = { ...(snapshot.settings.stockFacts ?? {}) }
    if (Object.keys(args[1]).length) facts[args[0]] = args[1]
    else delete facts[args[0]]
    snapshot = { ...snapshot, settings: { ...snapshot.settings, stockFacts: facts } }
    await route.fulfill({ json: null })
  })

  await page.goto('/inventory?tab=fact')
  const factTab = page.getByRole('button', { name: 'Факт', exact: true })
  await expect(factTab).toHaveAttribute('aria-pressed', 'true')
  const table = page.getByRole('table', { name: 'Факт по товарам' })
  await expect(table).toBeVisible()
  const row = table.locator('tbody tr').filter({ hasText: 'Набор дрипов Кения Кайнамуи' })
  await expect(row.getByRole('cell', { name: 'Х6' })).toBeVisible()
  await expect(row.locator('td[data-label="Кол-во по МС"]')).toHaveText('19 шт.')
  await expect(row.locator('td[data-label="Кол-во дальний"]')).toHaveText('19 шт.')
  await expect(row.locator('td[data-label="Итого на утро"]')).toHaveText('19 шт.')

  const quantity = page.getByLabel('Факт в цеху: Набор дрипов Кения Кайнамуи')
  await quantity.fill('14')
  await quantity.press('Enter')
  await expect(page.getByText('Факт в цеху сохранён')).toBeVisible()
  await expect(row.locator('td[data-label="Кол-во дальний"]')).toHaveText('5 шт.')
  await expect(row.locator('td[data-label="Итого на утро"]')).toHaveText('19 шт.')
  expect(updates[0]).toEqual([products[0].id, { workshopQuantity: 14 }, {}])

  await page.getByRole('button', { name: 'Открыть карточку товара: Набор дрипов Кения Кайнамуи' }).click()
  const dialog = page.getByRole('dialog', { name: 'Набор дрипов Кения Кайнамуи' })
  await expect(dialog.getByRole('heading', { name: 'Карточка товара' })).toBeVisible()
  await expect(dialog).toContainText('Кол-во по МС')
  await dialog.getByLabel('Дата · цех').fill('2026-12-06')
  await dialog.getByLabel('Адрес · цех').fill('A2')
  await dialog.getByLabel('Дата · дальний склад').fill('2026-12-07')
  await dialog.getByLabel('Адрес · дальний склад').fill('EA4')
  const saved = page.waitForRequest('**/api/repository/command/updateStockFact')
  await dialog.getByRole('button', { name: 'Сохранить карточку' }).click()
  expect((await saved).postDataJSON()).toEqual([products[0].id, {
    workshopQuantity: 14, workshopDate: '2026-12-06', workshopAddress: 'A2',
    warehouseDate: '2026-12-07', warehouseAddress: 'EA4',
  }, { workshopQuantity: 14 }])
  await expect(dialog).toHaveCount(0)
  await expect(row.locator('td[data-label="Дата · цех"]')).toHaveText('06.12.2026')
  await expect(row.locator('td[data-label="Адрес · цех"]')).toHaveText('A2')
  await expect(row.locator('td[data-label="Дата · дальний"]')).toHaveText('07.12.2026')
  await expect(row.locator('td[data-label="Адрес · дальний"]')).toHaveText('EA4')

  await page.reload()
  await expect(row.locator('td[data-label="Дата · цех"]')).toHaveText('06.12.2026')
  await expect(row.locator('td[data-label="Кол-во дальний"]')).toHaveText('5 шт.')

  await page.getByRole('button', { name: 'Полуфабрикаты', exact: true }).click()
  const semiTable = page.getByRole('table', { name: 'Полуфабрикаты по товарам' })
  await expect(semiTable).toBeVisible()
  await expect(semiTable.locator('tbody tr').filter({ hasText: 'Дрип пакет Кения Кайнамуи' })).toBeVisible()
  await expect(semiTable.locator('tbody tr')).toHaveCount(1)
  await expect(table).toHaveCount(0)

  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await expect(semiTable).toBeVisible()
  await semiTable.getByRole('button', { name: 'Подробнее' }).click()
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 812 })
    expect(await semiTable.evaluate(node => node.scrollWidth <= node.parentElement!.clientWidth)).toBe(true)
    await expect(semiTable.locator('td[colspan]')).toBeVisible()
  }
})
