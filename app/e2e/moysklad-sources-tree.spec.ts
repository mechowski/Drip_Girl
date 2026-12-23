import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_SETTINGS, type AppSettings, type MoySkladProduct, type MoySkladSources } from '../src/domain/types'

const stamp = '2026-12-01T10:00:00.000Z'
const groupDrips = '11111111-1111-1111-1111-111111111111'
const groupSets = '22222222-2222-2222-2222-222222222222'
const groupSmols = '33333333-3333-3333-3333-333333333333'
const groupSmol30 = '44444444-4444-4444-4444-444444444444'
const groupSmol60 = '55555555-5555-5555-5555-555555555555'
const storeMain = '66666666-6666-6666-6666-666666666666'
const storeSmols = '77777777-7777-7777-7777-777777777777'
const productSmol30 = '88888888-8888-8888-8888-888888888888'
const productSmol60 = '99999999-9999-9999-9999-999999999999'
const productDrip = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

function emptySnapshot(settings: AppSettings) {
  return {
    role: 'admin' as const,
    settings: { ...settings, adminPassword: '' },
    lots: [], allocations: [], productionTasks: [], productionEntries: [], inventory: [], inventoryTransactions: [],
    reservations: [], expectedReservations: [], aliases: [], sheetConnections: [], importedCompositions: [],
    manualCompositions: [], assemblyPlans: [], assemblyTasks: [], assemblyReports: [], employees: [],
    productionDays: [], dailyReports: [], warnings: [], adjustments: [], auditEvents: [],
  }
}

function emptySources(): MoySkladSources {
  return {
    drips: { groups: [], storeIds: [] },
    sets: { groups: [], storeIds: [] },
    smols: { groups: [], storeIds: [] },
  }
}

async function serveServerShell(page: Page, path: string) {
  await page.route(url => url.pathname === path, async route => {
    const response = await route.fetch()
    const html = (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">')
    await route.fulfill({ response, body: html })
  })
}

function catalogProduct(id: string, name: string, article: string, category: MoySkladProduct['categories'][number], group: string): MoySkladProduct {
  return { id, name, article, group, unit: 'шт.', type: 'product', categories: [category], active: true }
}

test('в админке выбирает склады и группы смолов в выпадающем дереве и сохраняет их', async ({ page }) => {
  const directory = {
    groups: [
      { id: groupDrips, name: 'Дрипы', path: 'Продукция/Дрипы' },
      { id: groupSets, name: 'Наборы дрипов', path: 'Продукция/Наборы дрипов' },
      { id: groupSmols, name: 'Смолы', path: 'Продукция/Смолы' },
      { id: groupSmol30, name: 'СМОЛ 30 г', path: 'Продукция/Смолы/СМОЛ 30 г' },
      { id: groupSmol60, name: 'СМОЛ 60 г', path: 'Продукция/Смолы/СМОЛ 60 г' },
    ],
    stores: [
      { id: storeMain, name: 'Основной склад', path: 'Основной склад' },
      { id: storeSmols, name: 'Склад смолов', path: 'Склад смолов' },
    ],
  }
  let snapshot = emptySnapshot({ ...DEFAULT_SETTINGS, moySkladSources: emptySources() })
  let savedPatch: Partial<AppSettings> | undefined
  let catalogRefreshed = false
  let stockRefreshed = false

  await serveServerShell(page, '/admin')
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: snapshot }))
  await page.route('**/api/repository/command/checkMoySklad', route => route.fulfill({ json: directory }))
  await page.route('**/api/repository/command/updateSettings', async route => {
    const [patch] = route.request().postDataJSON() as [Partial<AppSettings>]
    savedPatch = patch
    snapshot = { ...snapshot, settings: { ...snapshot.settings, ...patch } }
    await route.fulfill({ json: null })
  })
  await page.route('**/api/repository/command/refreshMoySkladCatalog', route => {
    catalogRefreshed = true
    return route.fulfill({ json: 1 })
  })
  await page.route('**/api/repository/command/refreshMoySkladSkuStock', route => {
    stockRefreshed = true
    return route.fulfill({ json: {} })
  })

  await page.goto('/admin?section=moysklad')
  await expect(page.getByRole('heading', { name: 'Группы и склады для остатков' })).toBeVisible()
  const saved = page.getByRole('group', { name: 'Сохранённые склады' })
  await expect(saved).toContainText('Смолы')
  await expect(saved).toContainText('Группы · не выбраны')
  await expect(saved).toContainText('Склады · не выбраны')

  const emptySmolsTrigger = page.getByRole('button', { name: /^Смолы: склады 0, группы 0\./ })
  await expect(emptySmolsTrigger).toBeDisabled()
  await page.getByRole('button', { name: 'Загрузить группы и склады' }).click()
  await expect(emptySmolsTrigger).toBeEnabled()
  await emptySmolsTrigger.click()

  const panel = page.getByRole('group', { name: 'Склады и группы товаров · Смолы' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: /^Склады/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(panel.getByRole('button', { name: /^Группы товаров/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(panel.getByRole('checkbox', { name: 'Склад смолов', exact: true })).toBeVisible()
  await expect(panel.getByRole('checkbox', { name: 'Продукция/Смолы/СМОЛ 30 г', exact: true })).toBeVisible()

  await panel.getByRole('checkbox', { name: 'Склад смолов', exact: true }).check()
  await panel.getByRole('checkbox', { name: 'Продукция/Смолы', exact: true }).check()
  await panel.getByRole('checkbox', { name: 'Включить подгруппы' }).check()
  await expect(panel.getByRole('checkbox', { name: 'Продукция/Смолы', exact: true })).toBeChecked()

  await panel.getByRole('button', { name: 'Свернуть ветку «Смолы» (Продукция/Смолы)' }).click()
  await expect(panel.getByRole('checkbox', { name: 'Продукция/Смолы/СМОЛ 30 г', exact: true })).toBeHidden()
  await panel.getByRole('button', { name: 'Развернуть ветку «Смолы» (Продукция/Смолы)' }).click()
  await expect(panel.getByRole('checkbox', { name: 'Продукция/Смолы/СМОЛ 30 г', exact: true })).toBeVisible()

  const groupsBranch = panel.getByRole('button', { name: /^Группы товаров/ })
  await groupsBranch.click()
  await expect(panel.getByRole('checkbox', { name: 'Продукция/Смолы', exact: true })).toBeHidden()
  await groupsBranch.click()
  await expect(panel.getByRole('checkbox', { name: 'Продукция/Смолы', exact: true })).toBeVisible()

  const selectedSmolsTrigger = page.getByRole('button', { name: /^Смолы: склады 1, группы 1\./ })
  await expect(selectedSmolsTrigger).toHaveText('Склады: 1 · Группы: 1')
  await panel.getByRole('checkbox', { name: 'Склад смолов', exact: true }).focus()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(selectedSmolsTrigger).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(panel).toBeVisible()
  for (let step = 0; step < 40; step++) {
    await page.keyboard.press('Tab')
    if (!(await panel.isVisible())) break
  }
  await expect(panel).toBeHidden()
  await expect(page.getByRole('button', { name: 'Предпросмотр: смолы' })).toBeFocused()

  await page.getByRole('button', { name: 'Сохранить выбор' }).click()
  const dialog = page.getByRole('dialog', { name: 'Сохранить источники МоегоСклада?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Склад смолов')
  await dialog.getByRole('button', { name: 'Подтвердить' }).click()
  await expect.poll(() => Boolean(savedPatch)).toBe(true)
  await expect(page.getByText('Склады сохранены · дрипы 0, готовые наборы 0, смолы 1')).toBeVisible()
  await expect.poll(() => catalogRefreshed).toBe(true)
  await expect.poll(() => stockRefreshed).toBe(true)
  expect(savedPatch?.moySkladSources).toEqual({
    drips: { groups: [], storeIds: [] },
    sets: { groups: [], storeIds: [] },
    smols: { groups: [{ id: groupSmols, includeSubgroups: true }], storeIds: [storeSmols] },
  })
  await expect(saved.getByText('Группы · 1')).toBeVisible()
  await expect(saved.getByText('Склады · 1')).toBeVisible()
})

test('вкладка «Смолы» показывает остатки по выбранным складам без прогноза', async ({ page }) => {
  const smol30 = catalogProduct(productSmol30, 'СМОЛ 30 г', 'S30', 'smols', 'Готовая продукция/Смолы/30 г')
  const smol60 = catalogProduct(productSmol60, 'СМОЛ 60 г', 'S60', 'smols', 'Готовая продукция/Смолы/60 г')
  const drip = catalogProduct(productDrip, 'Дрип для россыпи', 'D16', 'drips', 'Готовая продукция/Дрипы')
  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    moySkladSources: {
      ...emptySources(),
      smols: { groups: [{ id: groupSmols, includeSubgroups: true }], storeIds: [storeSmols, storeMain] },
    },
    moySkladCatalog: { updatedAt: stamp, products: [smol30, smol60, drip] },
  }
  const row = (product: MoySkladProduct, physical: number, stores: Array<{ storeId: string; name: string; quantity: number }>) => ({
    ...product, physical, stores, storesUnit: 'шт.', localPhysical: null, assembled: null, local: 0, reserved: 0,
    total: physical, available: physical,
  })
  const report = {
    snapshotAt: stamp,
    rows: [
      row(smol30, 7, [{ storeId: storeSmols, name: 'Склад смолов', quantity: 7 }, { storeId: storeMain, name: 'Основной склад', quantity: 0 }]),
      row(smol60, 5, [{ storeId: storeSmols, name: 'Склад смолов', quantity: 3 }, { storeId: storeMain, name: 'Основной склад', quantity: 2 }]),
      row(drip, 100, [{ storeId: storeSmols, name: 'Склад смолов', quantity: 100 }]),
    ],
  }

  await serveServerShell(page, '/inventory')
  await page.route('**/api/repository/snapshot', route => route.fulfill({ json: emptySnapshot(settings) }))
  await page.route('**/api/repository/command/readMoySkladSkuStock', route => route.fulfill({ json: report }))

  await page.goto('/inventory')
  await expect(page.getByRole('heading', { name: 'Сток', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Смолы', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Смолы', exact: true })).toHaveAttribute('aria-pressed', 'true')

  const items = page.locator('ul[aria-label^="Остатки по товарам"] > li')
  await expect(items).toHaveCount(2)
  await expect(items.filter({ hasText: 'СМОЛ 30 г' })).toContainText('7 шт.')
  await expect(items.filter({ hasText: 'СМОЛ 60 г' })).toContainText('5 шт.')
  await expect(page.getByText('Дрип для россыпи')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Прогноз по оборотам' })).toHaveCount(0)

  const warehouse = page.getByLabel('Склад МоегоСклада')
  await expect(warehouse.locator('option')).toHaveText(['Все выбранные склады', 'Склад смолов', 'Основной склад'])
  await warehouse.selectOption({ label: 'Основной склад' })
  await expect(items.filter({ hasText: 'СМОЛ 60 г' })).toContainText('2 шт.')
  await expect(items.filter({ hasText: 'СМОЛ 30 г' })).toContainText('0 шт.')
})

test('на ширине 375 px нижние пункты выпадающего дерева нажимаются поверх нижней навигации', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const errors: string[] = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const directory = {
    groups: [
      { id: groupDrips, name: 'Дрипы', path: 'Продукция/Дрипы' },
      { id: groupSmols, name: 'Смолы', path: 'Продукция/Смолы' },
      { id: groupSmol30, name: 'СМОЛ 30 г', path: 'Продукция/Смолы/СМОЛ 30 г' },
      { id: groupSmol60, name: 'СМОЛ 60 г', path: 'Продукция/Смолы/СМОЛ 60 г' },
    ],
    stores: [
      { id: storeMain, name: 'Основной склад', path: 'Основной склад' },
      { id: storeSmols, name: 'Склад смолов', path: 'Склад смолов' },
    ],
  }

  await serveServerShell(page, '/admin')
  await page.route('**/api/repository/snapshot', route =>
    route.fulfill({ json: emptySnapshot({ ...DEFAULT_SETTINGS, moySkladSources: emptySources() }) }))
  await page.route('**/api/repository/command/checkMoySklad', route => route.fulfill({ json: directory }))

  await page.goto('/admin?section=moysklad')
  await expect(page.getByRole('heading', { name: 'Группы и склады для остатков' })).toBeVisible()
  await page.getByRole('button', { name: 'Загрузить группы и склады' }).click()
  const trigger = page.getByRole('button', { name: /^Смолы: склады 0, группы 0\./ })
  await expect(trigger).toBeEnabled()
  await page.locator('fieldset', { has: page.locator('legend', { hasText: 'Смолы' }) }).scrollIntoViewIfNeeded()
  await trigger.click()
  const panel = page.getByRole('group', { name: 'Склады и группы товаров · Смолы' })
  await expect(panel).toBeVisible()

  const child = panel.getByRole('checkbox', { name: 'Продукция/Смолы/СМОЛ 60 г', exact: true })
  await child.scrollIntoViewIfNeeded()
  await child.check()
  await expect(child).toBeChecked()
  await panel.getByRole('checkbox', { name: 'Склад смолов', exact: true }).check()
  await expect(page.getByRole('button', { name: /^Смолы: склады 1, группы 1\./ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  expect(errors).toEqual([])
})
