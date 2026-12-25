import { expect, test } from '@playwright/test'
import { DEFAULT_SETTINGS, type ManualComposition, type MoySkladProduct } from '../src/domain/types'

test('х6 и МЕГА, поиск, восстановление корзины и стабильная карточка', async ({ page }) => {
  const product = (id: string, name: string, group: string): MoySkladProduct => ({
    id, name, group, active: true, categories: [group ? 'sets' : 'drips'], unit: 'шт.', article: id, type: 'product',
  })
  const products = [
    product('a', 'Набор дрипов Кения', 'Наборы дрипов/х6'),
    product('b', 'Набор дрипов Колумбия', 'Наборы дрипов/x6 МЕГА'),
    product('c', 'Дрип пакет Кения', ''),
    product('d', 'Дрип пакет Колумбия', ''),
    product('e', 'Мега дрип пакет Колумбия', ''),
  ]
  const manualCompositions: ManualComposition[] = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', response => { if (response.status() >= 400) errors.push(response.url()) })
  await page.route(url => ['/compositions', '/assembly'].includes(url.pathname), async route => {
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">') })
  })
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: {
    role: 'admin', settings: { ...DEFAULT_SETTINGS, moySkladCatalog: { products } },
    lots: [], productionEntries: [], inventory: [], assemblyTasks: [], assemblyReports: [], assemblyPlans: [], importedCompositions: [], manualCompositions,
  } }))
  await page.route('**/api/repository/command/addManualComposition', route => {
    const [kind, items, id] = route.request().postDataJSON()
    manualCompositions.push({ kind, items, id, name: products.find(p => p.id === id)!.name, enabled: true, moySkladProductId: id, createdAt: new Date().toISOString() })
    return route.fulfill({ json: null })
  })
  await page.route('**/api/repository/command/deleteComposition', route => {
    expect(route.request().postDataJSON()).toEqual(['b', false])
    manualCompositions.splice(manualCompositions.findIndex(item => item.id === 'b'), 1)
    return route.fulfill({ json: null })
  })
  await page.goto('/compositions?tab=six')
  await page.getByRole('checkbox', { name: /Кения/ }).check()
  await page.getByRole('checkbox', { name: /Колумбия/ }).check()
  await expect(page.getByText(/Не хватает дрипов для сборки. Доступно 0 из 6/)).toHaveCount(2)
  await page.getByRole('button', { name: 'Добавить в составы (2)' }).click()
  await expect(page.getByText('Нет новых наборов х6')).toBeVisible()
  expect(manualCompositions.map(c => c.items[0].moySkladProductId)).toEqual(['c', 'e'])
  await page.goto('/assembly')
  const open = () => page.getByRole('button', { name: 'План', exact: true }).click()
  await open()
  await expect(page.locator('.six-grid .plan-card')).toHaveCount(2)
  await expect(page.locator('.six-grid li, .six-grid strong:text("Ограничивает")')).toHaveCount(0)
  const search = page.getByRole('searchbox')
  await search.fill('Колумбия')
  const quantity = page.getByRole('spinbutton')
  await quantity.fill('12')
  await expect(page.locator('.plan-card')).toContainText('Не хватает дрипов для сборки')
  const before = await quantity.boundingBox()
  await page.getByRole('button', { name: 'В план', exact: true }).click()
  expect(await quantity.boundingBox()).toEqual(before)
  await page.reload()
  await open()
  await search.fill('Кения')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.locator('html').evaluate(node => node.classList.add('dark'))
  const cart = page.getByRole('button', { name: 'Корзина (1)' })
  await cart.click()
  await expect(page.getByRole('dialog')).toContainText('Колумбия · 12 наб.')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.keyboard.press('Escape')
  await expect(cart).toBeFocused()
  await search.fill('Колумбия')
  const remove = page.getByRole('button', { name: /Удалить состав .*Колумбия/ })
  await remove.click()
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(cart).toBeVisible()
  await remove.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить состав' }).click()
  await expect(remove).toHaveCount(0)
  await expect(cart).toHaveCount(0)
  expect(manualCompositions.map(item => item.id)).toEqual(['a'])
  expect(errors).toEqual([])
})
