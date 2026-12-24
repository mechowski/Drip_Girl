import { expect, test, type Locator, type Page } from '@playwright/test'
import { DEFAULT_SETTINGS, type AppSettings, type MoySkladProduct, type MoySkladSources } from '../src/domain/types'
import { moySkladStockScope } from '../src/domain/moySkladAssemblyStock'
import { chooseCatalogProduct, seedCatalog } from './catalog-fixture'
import { closeDialogs, openProduction } from './navigation'
import { seedDemoData } from './seed'

// Регрессионный спек по 13 «кривым блокам» дизайн-аудита 23.12.2026
// (audit/2026-12-23-blocks-review). Проверяет только объективные критерии:
// раскладку, размеры целей, форматы дат, доступные имена/подсказки и скролл.
test.use({ reducedMotion: 'reduce' })

const FIXED_NOW = new Date('2026-12-23T10:00:00.000Z')
const FIXED_REPORTS_NOW = new Date('2026-11-25T10:00:00.000Z')
const STAMP = '2026-12-01T10:00:00.000Z'

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function trackErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  return errors
}

function makeProduct(index: number, name: string, category: MoySkladProduct['categories'][number], group = '', article = ''): MoySkladProduct {
  return { id: '00000000-0000-0000-0000-' + String(index).padStart(12, '0'), name, article, group, unit: 'шт.', type: 'product', active: true, categories: [category] }
}

function emptySources(): MoySkladSources {
  return {
    drips: { groups: [], storeIds: [] },
    sets: { groups: [], storeIds: [] },
    smols: { groups: [], storeIds: [] },
    smolProducts: { groups: [], storeIds: [] },
  }
}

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

async function serveServerShell(page: Page, paths: string[]) {
  for (const path of paths) {
    await page.route((url) => url.pathname === path, async (route) => {
      const response = await route.fetch()
      const html = (await response.text()).replace('<head>', '<head><meta name="drip-girl-storage" content="server">')
      await route.fulfill({ response, body: html })
    })
  }
}

async function unlockAdmin(page: Page) {
  const enter = page.getByRole('button', { name: 'Войти как администратор', exact: true })
  if (await enter.isVisible().catch(() => false)) {
    await enter.click()
    await expect(page.locator('.role-status')).toContainText('Администратор')
  }
}

async function prepareDemo(page: Page, products: string[] = []) {
  await page.clock.setFixedTime(FIXED_NOW)
  await page.goto('/today')
  if (products.length) await seedCatalog(page, products)
  await unlockAdmin(page)
  await seedDemoData(page)
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
}

async function expectNoOverflow(page: Page, width: number, context: string) {
  await expect.poll(async () => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })), { message: `${context}: горизонтальный скролл` }).toEqual({ scroll: width, inner: width })
}

async function expectDialogFits(dialog: Locator, context = 'диалог') {
  await expect.poll(async () => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), { message: `${context}: содержимое шире диалога` }).toBe(true)
}

// Дожидаемся завершения появления модалки (масштаб 0.96 → 1), иначе абсолютные
// размеры кнопок измеряются в уменьшенном виде (44 × 0.96 = 42.24).
async function waitModalSettled(dialog: Locator) {
  // Никаких эвристик по computed transform/opacity framer-motion: модалка
  // видима, а короткая пауза покрывает 180-мс появление до замеров 44 px.
  await expect(dialog).toBeVisible()
  await dialog.page().waitForTimeout(300)
}

async function box(locator: Locator, context: string) {
  const result = await locator.boundingBox()
  expect(result, `${context}: элемент не виден`).not.toBeNull()
  return result!
}

// Строки текста по вертикальным координатам символов: ловит разрыв слова,
// единицы или «Б/у» посреди строки (Range.getClientRects на каждый символ).
async function textLines(locator: Locator): Promise<string[]> {
  return locator.evaluate((element) => {
    const rows: Array<{ center: number; text: string }> = []
    let last: { center: number; text: string } | undefined
    const range = document.createRange()
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      const text = node.textContent ?? ''
      for (let index = 0; index < text.length; index++) {
        const char = text[index]
        if (char === '\n') { last = undefined; continue }
        if (/\s/.test(char)) { if (last) last.text += ' '; continue }
        range.setStart(node, index)
        range.setEnd(node, index + 1)
        const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0)
        if (!rects.length) continue
        const rect = rects[0]
        const center = Math.round((rect.top + rect.bottom) / 2)
        let row = rows.find((item) => Math.abs(item.center - center) <= 2)
        if (row) row.text += char
        else { row = { center, text: char }; rows.push(row) }
        last = row
      }
    }
    return rows.sort((left, right) => left.center - right.center).map((row) => row.text.replace(/\s+/g, ' ').trim()).filter(Boolean)
  })
}

// Текст целиком внутри своего бокса: обрезание/ellipsis/line-clamp не проходят.
async function expectNotClipped(locator: Locator, context: string) {
  const info = await locator.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0)
    const bounds = element.getBoundingClientRect()
    return {
      maxRight: Math.max(...rects.map((rect) => rect.right)), maxBottom: Math.max(...rects.map((rect) => rect.bottom)),
      boxRight: bounds.right, boxBottom: bounds.bottom,
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
    }
  })
  expect(info.maxRight, `${context}: текст вылезает вправо`).toBeLessThanOrEqual(info.boxRight + 1)
  expect(info.maxBottom, `${context}: текст обрезан снизу`).toBeLessThanOrEqual(info.boxBottom + 1)
  expect(info.scrollWidth, `${context}: содержимое шире элемента`).toBeLessThanOrEqual(info.clientWidth + 1)
  expect(info.scrollHeight, `${context}: содержимое выше элемента`).toBeLessThanOrEqual(info.clientHeight + 1)
}

async function measureTabs(tabs: Locator) {
  return tabs.evaluate((element) => {
    const style = getComputedStyle(element)
    const container = element.getBoundingClientRect()
    const buttons = Array.from(element.querySelectorAll<HTMLElement>('button')).map((button) => {
      const rect = button.getBoundingClientRect()
      return {
        text: (button.textContent ?? '').replace(/\s+/g, ' ').trim(), pressed: button.getAttribute('aria-pressed'),
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height,
      }
    })
    return {
      role: element.getAttribute('role'), label: element.getAttribute('aria-label') ?? '',
      flexWrap: style.flexWrap, overflowX: style.overflowX,
      scrollLeft: element.scrollLeft, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      container: { left: container.left, right: container.right, top: container.top, bottom: container.bottom },
      buttons,
    }
  })
}

async function expectTabsOneRow(tabs: Locator, options: { label?: string; minButtons?: number; expectScroll?: boolean } = {}) {
  await expect(tabs).toBeVisible()
  await expect.poll(async () => (await measureTabs(tabs)).buttons.length, { message: 'Количество вкладок' }).toBeGreaterThanOrEqual(options.minButtons ?? 1)
  const data = await measureTabs(tabs)
  expect(data.role, 'У вкладок должен быть role=group').toBe('group')
  expect(data.label, 'У группы вкладок должен быть aria-label').not.toBe('')
  if (options.label) expect(data.label).toBe(options.label)
  expect(data.flexWrap, 'Вкладки не должны переноситься на несколько рядов').toBe('nowrap')
  expect(['auto', 'scroll']).toContain(data.overflowX)
  for (const button of data.buttons) expect(['true', 'false'], `У вкладки «${button.text}» должен быть aria-pressed`).toContain(button.pressed)
  const center = data.buttons[0].top + data.buttons[0].height / 2
  for (const button of data.buttons) expect(Math.abs(button.top + button.height / 2 - center), `Вкладка «${button.text}» уехала на другой ряд`).toBeLessThanOrEqual(2)
  if (options.expectScroll) {
    await expect.poll(async () => { const current = await measureTabs(tabs); return current.scrollWidth > current.clientWidth }, { message: 'Вкладки должны прокручиваться по горизонтали' }).toBe(true)
  }
  await expect.poll(async () => {
    const current = await measureTabs(tabs)
    const active = current.buttons.find((button) => button.pressed === 'true')
    return Boolean(active && active.left >= current.container.left - 1 && active.right <= current.container.right + 1
      && active.top >= current.container.top - 1 && active.bottom <= current.container.bottom + 1)
  }, { message: 'Активная вкладка должна быть в видимой зоне' }).toBe(true)
  return data
}

async function expectDescribedReason(page: Page, button: Locator, expected: RegExp, context: string) {
  await expect(button, `${context}: кнопка должна быть недоступна`).toBeDisabled()
  const ids = ((await button.getAttribute('aria-describedby')) ?? '').split(/\s+/).filter(Boolean)
  expect(ids.length, `${context}: у кнопки нет aria-describedby`).toBeGreaterThan(0)
  const items = await page.evaluate((list) => list.map((id) => {
    const element = document.getElementById(id)
    if (!element) return { id, found: false, text: '', visible: false }
    const rect = element.getBoundingClientRect()
    return { id, found: true, text: (element.textContent ?? '').replace(/\s+/g, ' ').trim(), visible: rect.width > 0 && rect.height > 0 }
  }), ids)
  expect(items.every((item) => item.found), `${context}: aria-describedby ссылается на отсутствующий id: ${JSON.stringify(items)}`).toBe(true)
  const text = items.filter((item) => item.visible).map((item) => item.text).join(' ')
  expect(text, `${context}: причина недоступности не видна`).not.toBe('')
  expect(text, `${context}: текст причины «${text}»`).toMatch(expected)
  return text
}

async function noticeAboveGridInfo(dialog: Locator) {
  return dialog.evaluate((root) => {
    const rectOf = (node: Element) => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } }
    const notice = Array.from(root.querySelectorAll<HTMLElement>('.notice')).find((element) => /словар/i.test(element.textContent ?? ''))
    const grid = root.querySelector<HTMLElement>('.form-grid')
    if (!notice || !grid) return null
    const children = Array.from(grid.children).map((child) => ({
      tag: child.tagName, text: (child.textContent ?? '').replace(/\s+/g, ' ').trim(),
      hasControl: Boolean(child.querySelector('input, select, textarea, [role="combobox"]')), rect: rectOf(child),
    }))
    return {
      notice: { rect: rectOf(notice), inGrid: Boolean(notice.closest('.form-grid')), beforeGrid: Boolean(notice.compareDocumentPosition(grid) & 4), text: (notice.textContent ?? '').replace(/\s+/g, ' ').trim() },
      grid: { rect: rectOf(grid), columns: getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length },
      children,
    }
  })
}

async function expectNoticeAboveGrid(dialog: Locator) {
  const info = await noticeAboveGridInfo(dialog)
  expect(info, 'В форме должно быть .notice про словарь и .form-grid').not.toBeNull()
  if (!info) throw new Error('Нет .notice/.form-grid')
  expect(info.notice.inGrid, '.notice не должен находиться внутри .form-grid').toBe(false)
  expect(info.notice.beforeGrid, '.notice должен идти перед .form-grid').toBe(true)
  expect(info.notice.rect.bottom, '.notice должен быть выше сетки').toBeLessThanOrEqual(info.grid.rect.top + 1)
  expect(Math.abs(info.notice.rect.left - info.grid.rect.left), '.notice должен начинаться по краю сетки').toBeLessThanOrEqual(2)
  expect(Math.abs(info.notice.rect.width - info.grid.rect.width), '.notice должен быть на всю ширину сетки').toBeLessThanOrEqual(2)
  expect(info.children.every((child) => child.hasControl), `В .form-grid остался блок без поля: ${JSON.stringify(info.children.map((child) => ({ tag: child.tag, text: child.text })))}`).toBe(true)
  expect(info.children.some((child) => /словар/i.test(child.text)), 'Текст про словарь не должен быть ячейкой сетки').toBe(false)
  expect(Math.abs(info.children[0].rect.top - info.grid.rect.top), 'Первый ряд сетки должен начинаться с полей').toBeLessThanOrEqual(2)
  if (info.grid.columns >= 2) {
    expect(Math.abs(info.children[0].rect.top - info.children[1].rect.top), 'Поля первого ряда должны быть на одной линии').toBeLessThanOrEqual(2)
    expect(info.children[1].rect.left, 'Второе поле должно быть справа от первого').toBeGreaterThan(info.children[0].rect.right - 1)
  } else {
    expect(info.children[1].rect.top, 'Во втором ряду поле должно быть ниже первого').toBeGreaterThan(info.children[0].rect.bottom - 1)
  }
  return info
}

// Строка назначения в «Новом лоте» / «Редактировать лот»: карточка 2×2,
// «План выпуска» отдельной полноширинной строкой, корзина 44×44 справа, комментарий на всю ширину.
async function assertAllocationCard(row: Locator, context: string, index = 1) {
  await expect(row).toBeVisible()
  const info = await row.evaluate((element, index) => {
    const rectOf = (node: Element) => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } }
    const control = (label: string) => { const node = element.querySelector<HTMLElement>(`[aria-label="${label} ${index}"]`); return node ? rectOf(node) : null }
    const output = element.querySelector<HTMLElement>('.allocation-output')!
    const trash = element.querySelector<HTMLElement>('button.icon-button')!
    return {
      columns: getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length,
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      output: rectOf(output), outputText: (output.textContent ?? '').replace(/\s+/g, ' ').trim(), trash: rectOf(trash),
      controls: { format: control('Формат'), purpose: control('Назначение'), weight: control('Вес'), degassing: control('Дегазация'), comment: control('Комментарий к назначению') },
    }
  }, index)
  expect(info.columns, `${context}: строка назначения должна быть карточкой в 2 колонки`).toBe(2)
  expect(info.scrollWidth, `${context}: строка назначения шире карточки`).toBeLessThanOrEqual(info.clientWidth + 1)
  const controls = info.controls
  for (const [name, rect] of Object.entries(controls)) expect(rect, `${context}: не найдено поле ${name}`).not.toBeNull()
  const format = controls.format!
  const purpose = controls.purpose!
  const weight = controls.weight!
  const degassing = controls.degassing!
  const comment = controls.comment!
  expect(Math.abs(format.top - purpose.top), `${context}: формат и назначение не в одном ряду`).toBeLessThanOrEqual(2)
  expect(purpose.left, `${context}: назначение не во второй колонке`).toBeGreaterThan(format.right - 1)
  expect(Math.abs(weight.top - degassing.top), `${context}: вес и дегазация не в одном ряду`).toBeLessThanOrEqual(2)
  expect(weight.top, `${context}: вес не ниже формата`).toBeGreaterThanOrEqual(format.bottom - 1)
  expect(Math.abs(weight.left - format.left), `${context}: вес не под форматом`).toBeLessThanOrEqual(2)
  expect(Math.abs(degassing.left - purpose.left), `${context}: дегазация не под назначением`).toBeLessThanOrEqual(2)
  expect(info.outputText, `${context}: нет подписи/значения/единицы «Плана выпуска»`).toMatch(/План выпуска/)
  expect(info.outputText, `${context}: нет значения плана выпуска`).toMatch(/≈\s*[\d\s\u00a0]+\s*шт\./)
  expect(info.outputText, `${context}: нет единицы г/шт.`).toMatch(/г\/шт\./)
  expect(info.output.left, `${context}: «План выпуска» не по левому краю полей`).toBeGreaterThanOrEqual(format.left - 2)
  expect(info.output.right, `${context}: «План выпуска» не на всю ширину`).toBeLessThanOrEqual(purpose.right + 2)
  expect(info.output.width, `${context}: «План выпуска» не на всю ширину`).toBeGreaterThanOrEqual(purpose.right - format.left - 4)
  expect(info.output.top, `${context}: «План выпуска» не отдельной строкой`).toBeGreaterThanOrEqual(degassing.bottom - 1)
  expect(info.trash.width, `${context}: корзина меньше 44 px по ширине`).toBeGreaterThanOrEqual(44)
  expect(info.trash.height, `${context}: корзина меньше 44 px по высоте`).toBeGreaterThanOrEqual(44)
  expect(info.trash.top, `${context}: корзина не отдельной строкой`).toBeGreaterThanOrEqual(info.output.bottom - 1)
  expect(Math.abs(info.trash.right - purpose.right), `${context}: корзина не прижата вправо`).toBeLessThanOrEqual(3)
  expect(comment.top, `${context}: комментарий не ниже корзины`).toBeGreaterThanOrEqual(info.trash.bottom - 1)
  expect(Math.abs(comment.left - format.left), `${context}: комментарий не с левого края`).toBeLessThanOrEqual(2)
  expect(comment.width, `${context}: комментарий не на всю ширину`).toBeGreaterThanOrEqual(purpose.right - format.left - 4)
}

function demoErrorText(errors: string[], context: string) {
  expect(errors, `${context}: ошибки консоли/pageerror`).toEqual([])
}

// ── 01 · Вкладки ────────────────────────────────────────────────────────────
test('01 · вкладки: один ряд с прокруткой, короткие подписи смолов и активная вкладка в зоне видимости', async ({ page }) => {
  const errors = trackErrors(page)
  const groupDrips = '11111111-1111-1111-1111-111111111111'
  const groupSets = '22222222-2222-2222-2222-222222222222'
  const groupSmols = '33333333-3333-3333-3333-333333333333'
  const groupSmolProducts = '44444444-4444-4444-4444-444444444444'
  const storeMain = '66666666-6666-6666-6666-666666666666'
  const storeSmols = '77777777-7777-7777-7777-777777777777'
  const sources: MoySkladSources = {
    ...emptySources(),
    drips: { groups: [{ id: groupDrips, includeSubgroups: false }], storeIds: [storeMain] },
    sets: { groups: [{ id: groupSets, includeSubgroups: false }], storeIds: [storeMain] },
    smols: { groups: [{ id: groupSmols, includeSubgroups: true }], storeIds: [storeSmols] },
    smolProducts: { groups: [{ id: groupSmolProducts, includeSubgroups: false }], storeIds: [storeSmols] },
  }
  const products = [
    makeProduct(1, 'Дрип Альфа', 'drips', 'Продукция/Дрипы'),
    makeProduct(2, 'Набор Альфа', 'sets', 'Готовая продукция/Дрип пакеты/Наборы дрипов/х16'),
    makeProduct(3, 'СМОЛ 30 г', 'smols', 'Продукция/Смолы/СМОЛ 30 г'),
    makeProduct(4, 'Смол х6', 'smolProducts', 'Готовая продукция/СМОЛ/Смол х6'),
  ]
  const settings: AppSettings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: STAMP, products }, moySkladSources: sources }
  const snapshot = emptySnapshot(settings)
  await serveServerShell(page, ['/inventory', '/admin', '/compositions'])
  await page.route('**/api/repository/snapshot', (route) => route.fulfill({ json: snapshot }))
  await page.route('**/api/repository/command/readMoySkladSkuStock', (route) => route.fulfill({ json: { snapshotAt: STAMP, rows: [] } }))
  await page.clock.setFixedTime(FIXED_NOW)
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/inventory?tab=fact')
  await expect(page.getByRole('heading', { name: 'Сток', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Факт по товарам', exact: true })).toBeVisible()
  const stockTabs = page.getByRole('group', { name: 'Разделы стока' })
  const stockInfo = await expectTabsOneRow(stockTabs, { label: 'Разделы стока', minButtons: 6, expectScroll: true })
  expect(stockInfo.buttons.map((button) => button.text)).toEqual(['Россыпь дрипов', 'Наборы дрипов', 'Смолы · полуфабрикат', 'Смолы · готовая продукция', 'Факт', 'Задачи'])
  expect(stockInfo.buttons.find((button) => button.pressed === 'true')?.text).toBe('Факт')
  for (const [accessible, visible] of [['Смолы — полуфабрикат для сборки', 'Смолы · полуфабрикат'], ['Смолы — готовая продукция', 'Смолы · готовая продукция']] as const) {
    const tab = stockTabs.getByRole('button', { name: accessible, exact: true })
    await expect(tab).toBeVisible()
    await expect(tab).toHaveText(visible)
    await expect(tab).toHaveAttribute('aria-label', accessible)
    await expect(tab).toHaveAttribute('title', accessible)
  }

  const factTabs = page.getByRole('group', { name: 'Категория товаров' })
  const factInfo = await expectTabsOneRow(factTabs, { label: 'Категория товаров', minButtons: 4 })
  expect(factInfo.buttons.map((button) => button.text)).toEqual(['Дрипы', 'Готовые наборы', 'Смолы · полуфабрикат', 'Смолы · готовая продукция'])
  for (const [accessible, visible] of [['Смолы — полуфабрикат для сборки', 'Смолы · полуфабрикат'], ['Смолы — готовая продукция', 'Смолы · готовая продукция']] as const) {
    const tab = factTabs.getByRole('button', { name: accessible, exact: true })
    await expect(tab).toHaveText(visible)
    await expect(tab).toHaveAttribute('title', accessible)
  }
  await factTabs.getByRole('button', { name: 'Смолы — готовая продукция', exact: true }).click()
  await expect(factTabs.getByRole('button', { name: 'Смолы — готовая продукция', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expectTabsOneRow(factTabs, { label: 'Категория товаров', minButtons: 4, expectScroll: true })
  await expectNoOverflow(page, 375, 'Сток · Факт')

  // Переключение верхней вкладки подкручивает её в видимую зону.
  const smolsTab = stockTabs.getByRole('button', { name: 'Смолы — полуфабрикат для сборки', exact: true })
  await smolsTab.click()
  await expect(smolsTab).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: 'Остатки по товарам', exact: true })).toBeVisible()
  await expectTabsOneRow(stockTabs, { label: 'Разделы стока', minButtons: 6 })
  await expect.poll(async () => stockTabs.evaluate((element) => element.scrollLeft), { message: 'Активная вкладка «Смолы» должна быть подкручена' }).toBeGreaterThan(0)
  await expectNoOverflow(page, 375, 'Сток · Смолы')

  await page.goto('/admin?section=moysklad')
  await expect(page.getByRole('heading', { name: 'Группы и склады для остатков', exact: true })).toBeVisible()
  const adminTabs = page.getByRole('group', { name: 'Раздел админпанели' })
  const adminInfo = await expectTabsOneRow(adminTabs, { label: 'Раздел админпанели', minButtons: 4, expectScroll: true })
  expect(adminInfo.buttons.map((button) => button.text)).toEqual(['Настройки производства', 'Резервные копии', 'Журнал', 'МойСклад'])
  await expect.poll(async () => adminTabs.evaluate((element) => element.scrollLeft), { message: 'Активная вкладка «МойСклад» должна быть подкручена' }).toBeGreaterThan(0)
  await expectNoOverflow(page, 375, 'Админпанель · МойСклад')

  await page.goto('/compositions')
  await expect(page.getByRole('heading', { name: 'Составы наборов', exact: true })).toBeVisible()
  const compositionTabs = page.getByRole('group', { name: 'Разделы составов' })
  const compositionInfo = await expectTabsOneRow(compositionTabs, { label: 'Разделы составов', minButtons: 3 })
  expect(compositionInfo.buttons.map((button) => button.text)).toEqual(['Все составы 0', 'Редактор', 'Google Sheets'])
  await expectNoOverflow(page, 375, 'Составы')
  demoErrorText(errors, '01')
})

// ── 02 · Карточка партии, 03 · Дробление по назначениям ─────────────────────
test('02–03 · на 375: плитки партии 2+1 без разрыва слова; «Дробление по назначениям» карточкой в новом и редактируемом лоте', async ({ page }) => {
  const errors = trackErrors(page)
  await page.clock.setFixedTime(FIXED_NOW)
  await page.setViewportSize({ width: 375, height: 812 })

  // 02. Карточка партии в «Стоке».
  await page.goto('/today')
  await seedDemoData(page)
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  await page.goto('/inventory')
  await expect(page.getByRole('region', { name: 'Партии на стоке' })).toBeVisible()
  await expectNoOverflow(page, 375, 'Сток · карточка партии')
  const pools = page.locator('.stock-pool')
  await expect(pools).toHaveCount(4)
  for (let index = 0; index < 4; index++) {
    const pool = pools.nth(index)
    const numbers = pool.locator('.stock-pool-numbers')
    const geo = await numbers.evaluate((element) => {
      const rectOf = (node: Element) => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } }
      return {
        columns: getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length,
        tiles: Array.from(element.children).map(rectOf), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      }
    })
    expect(geo.columns, 'Плитки показателей на 375 должны стоять в 2 колонки').toBe(2)
    expect(geo.tiles).toHaveLength(3)
    const [first, second, third] = geo.tiles
    expect(Math.abs(first.top - second.top), '«Доступно» и «Физический остаток» должны быть в одном ряду').toBeLessThanOrEqual(2)
    expect(third.top, '«В резерве» должна быть отдельным рядом').toBeGreaterThanOrEqual(first.bottom - 1)
    expect(Math.abs(third.left - first.left), '«В резерве» должна начинаться с левого края').toBeLessThanOrEqual(2)
    expect(Math.abs(third.right - second.right), '«В резерве» должна занимать всю ширину').toBeLessThanOrEqual(2)
    expect(geo.scrollWidth).toBeLessThanOrEqual(geo.clientWidth + 1)
    const dt = pool.locator('.stock-pool-numbers dt').filter({ hasText: 'Физический остаток' })
    await expect(dt).toBeVisible()
    const lines = await textLines(dt)
    expect(lines.join(' '), `«Физический остаток» разорван посреди слова: ${JSON.stringify(lines)}`).toBe('Физический остаток')
    expect(lines.some((line) => line.includes('Физический')), `Слово «Физический» разорвано: ${JSON.stringify(lines)}`).toBe(true)
    expect(lines.some((line) => line.includes('остаток')), `Слово «остаток» разорвано: ${JSON.stringify(lines)}`).toBe(true)
    expect(await dt.evaluate((element) => getComputedStyle(element).overflowWrap), 'Не должно быть overflow-wrap:anywhere').not.toBe('anywhere')
    const dtBox = await dt.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const tile = element.closest('div')!.getBoundingClientRect()
      return { left: rect.left, right: rect.right, tileLeft: tile.left, tileRight: tile.right }
    })
    expect(dtBox.left).toBeGreaterThanOrEqual(dtBox.tileLeft - 1)
    expect(dtBox.right).toBeLessThanOrEqual(dtBox.tileRight + 1)
  }
  await page.getByRole('button', { name: 'Включить тёмную тему', exact: true }).click()
  await expect(page.locator('html')).toHaveClass('dark')
  await expectNoOverflow(page, 375, 'Сток · карточка партии в тёмной теме')
  await expect(page.locator('.stock-pool-numbers').first().locator('dt').filter({ hasText: 'Физический остаток' })).toBeVisible()
  expect((await textLines(page.locator('.stock-pool-numbers').first().locator('dt').filter({ hasText: 'Физический остаток' }))).join(' ')).toBe('Физический остаток')
  await page.getByRole('button', { name: 'Включить светлую тему', exact: true }).click()

  // 03. Новый лот: шапка блока назначений и строка-карточка.
  await page.goto('/today')
  await seedCatalog(page, ['Дрип Альфа'])
  await unlockAdmin(page)
  await page.goto('/today?production=1&new=1')
  let formDialog = page.getByRole('dialog', { name: 'Новый лот' })
  await expect(formDialog).toBeVisible()
  await waitModalSettled(formDialog)
  let form = formDialog.locator('form')
  const head = form.locator('.allocation-head')
  const heading = head.getByRole('heading', { name: 'Дробление по назначениям', exact: true })
  const add = head.getByRole('button', { name: 'Добавить назначение', exact: true })
  await expect(heading).toBeVisible()
  await expect(add).toBeVisible()
  const headGeo = await head.evaluate((element) => {
    const rectOf = (node: Element) => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } }
    return { direction: getComputedStyle(element).flexDirection, head: rectOf(element), heading: rectOf(element.querySelector('h3')!), button: rectOf(element.querySelector('button')!) }
  })
  expect(headGeo.direction, 'На 375 заголовок и кнопка должны быть друг под другом').toBe('column')
  expect(Math.abs(headGeo.heading.left - headGeo.head.left), 'Заголовок должен занимать всю ширину').toBeLessThanOrEqual(2)
  expect(Math.abs(headGeo.heading.right - headGeo.head.right), 'Заголовок должен занимать всю ширину').toBeLessThanOrEqual(2)
  expect(headGeo.button.width, 'Кнопка «Добавить назначение» должна быть на всю ширину').toBeGreaterThanOrEqual(headGeo.head.width - 2)
  expect(headGeo.button.height, 'Кнопка «Добавить назначение» должна быть ≥44 px').toBeGreaterThanOrEqual(44)
  expect(headGeo.button.top, 'Кнопка должна быть под заголовком').toBeGreaterThanOrEqual(headGeo.heading.bottom - 1)
  expect(await textLines(add), 'Кнопка «Добавить назначение» должна быть в одну строку').toEqual(['Добавить назначение'])
  expect(await add.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), 'Текст кнопки не должен вылезать').toBe(true)
  const row = form.locator('.allocation-row').first()
  await expect(row).toContainText('Формат / тара')
  await expect(row).toContainText('Вес, кг')
  await expect(row).toContainText('Дегазация, дней')
  await expect(row).toContainText('План выпуска')
  await expect(row).toContainText('Комментарий к назначению')
  await assertAllocationCard(row, 'Новый лот')
  await expect(formDialog.locator('input[type="date"]')).toHaveCount(0)
  await expectNoOverflow(page, 375, 'Новый лот')
  await expectDialogFits(formDialog, 'Новый лот')
  await add.click()
  await expect(form.locator('.allocation-row')).toHaveCount(2)
  await assertAllocationCard(form.locator('.allocation-row').nth(1), 'Новый лот · второе назначение', 2)
  await expectNoOverflow(page, 375, 'Новый лот · два назначения')
  await closeDialogs(page)

  // 03. Редактирование существующего лота: та же карточка назначения.
  await openProduction(page)
  const production = page.getByRole('dialog', { name: 'Производство дрипов' })
  await expect(production).toBeVisible()
  await production.getByRole('button', { name: 'Все задачи', exact: true }).click()
  const lotPanel = production.locator('.lot-panel').filter({ has: page.getByRole('heading', { name: 'Эфиопия / Гуджи', exact: true }) })
  await expect(lotPanel).toBeVisible()
  await lotPanel.locator('.lot-panel-header a').click()
  const details = page.getByRole('dialog', { name: 'Эфиопия / Гуджи' })
  await expect(details).toBeVisible()
  await details.getByRole('button', { name: 'Редактировать лот', exact: true }).click()
  formDialog = page.getByRole('dialog', { name: 'Редактировать лот' })
  await expect(formDialog).toBeVisible()
  await waitModalSettled(formDialog)
  form = formDialog.locator('form')
  await expect(form.locator('.allocation-row')).toHaveCount(1)
  await assertAllocationCard(form.locator('.allocation-row').first(), 'Редактировать лот')
  await expectNoOverflow(page, 375, 'Редактировать лот')
  await expectDialogFits(formDialog, 'Редактировать лот')
  // Escape закрывает форму редактирования, но возвращает модалку деталей лота:
  // сначала дожидаемся этого перехода, затем закрываем оставшиеся диалоги.
  await page.keyboard.press('Escape')
  await expect(formDialog).toHaveCount(0)
  await expect(details).toBeVisible()
  await closeDialogs(page)
  demoErrorText(errors, '02–03')
})

// ── 04 · Даты: локальные формы, отчёты, календарь, предупреждение ───────────
test('04 · даты локально: дд.мм.гггг, диапазон «· МСК», ISO/клавиатура, предупреждение с датой и ссылка журнала ≥44', async ({ page }) => {
  const errors = trackErrors(page)
  await page.clock.setFixedTime(FIXED_REPORTS_NOW)
  await page.goto('/today')
  await unlockAdmin(page)
  await page.goto('/reports')
  await expect(page.getByRole('heading', { name: 'Отчёты', exact: true })).toBeVisible()
  const productivity = page.locator('section[aria-label="Выработка сотрудников"]')
  await expect(productivity).toBeVisible()
  const reportDate = productivity.getByLabel('Дата', { exact: true })
  await expect(reportDate).toBeVisible()
  await expect(reportDate).toHaveValue('25.11.2026')
  await expect(reportDate).toHaveAttribute('inputmode', 'numeric')
  await expect(reportDate).toHaveAttribute('placeholder', 'дд.мм.гггг')
  expect(await reportDate.getAttribute('type')).not.toBe('date')
  await expect(productivity.locator('input[type="date"]')).toHaveCount(0)
  await expect(productivity).toContainText('25.11.2026 · МСК')
  let reportText = normalize(await productivity.innerText())
  expect(reportText, 'В «Выработке» не должно быть Europe/Moscow').not.toContain('Europe/Moscow')
  expect(reportText, 'В «Выработке» не должно быть ISO-дат').not.toMatch(/\d{4}-\d{2}-\d{2}/)

  await productivity.getByRole('combobox', { name: 'Период', exact: true }).selectOption('week')
  await expect(productivity).toContainText('23–29.11.2026 · МСК')
  reportText = normalize(await productivity.innerText())
  expect(reportText).not.toContain('Europe/Moscow')
  expect(reportText).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  await productivity.getByRole('combobox', { name: 'Период', exact: true }).selectOption('day')
  await expect(productivity).toContainText('25.11.2026 · МСК')

  // Набор с клавиатуры и вставка ISO.
  await reportDate.click()
  await reportDate.fill('')
  await reportDate.pressSequentially('24.11.2026')
  await expect(reportDate).toHaveValue('24.11.2026')
  await expect(productivity).toContainText('24.11.2026 · МСК')
  await reportDate.fill('2026-11-25')
  await expect(reportDate).toHaveValue('25.11.2026')
  await expect(productivity).toContainText('25.11.2026 · МСК')

  // Модалка «Нерабочие и рабочие дни».
  // Без `initialDay`: иначе календарь дополнительно открывает «План на день».
  await page.goto('/today?calendar=')
  const calendar = page.getByRole('dialog', { name: 'Календарь' })
  await expect(calendar).toBeVisible()
  await waitModalSettled(calendar)
  await calendar.getByRole('button', { name: 'Настроить дни', exact: true }).click()
  const dayDialog = page.getByRole('dialog', { name: 'Нерабочие и рабочие дни' })
  await expect(dayDialog).toBeVisible()
  await waitModalSettled(dayDialog)
  const dayDate = dayDialog.getByLabel('Дата', { exact: true })
  await expect(dayDate).toHaveValue('')
  await expect(dayDate).toHaveAttribute('inputmode', 'numeric')
  await expect(dayDate).toHaveAttribute('placeholder', 'дд.мм.гггг')
  expect(await dayDate.getAttribute('type')).not.toBe('date')
  await expect(dayDialog.locator('input[type="date"]')).toHaveCount(0)
  await dayDate.fill('2026-12-31')
  await expect(dayDate).toHaveValue('31.12.2026')
  await dayDate.fill('01.01.2027')
  await expect(dayDate).toHaveValue('01.01.2027')
  await page.keyboard.press('Escape')
  await expect(dayDialog).toHaveCount(0)
  await closeDialogs(page)

  // Форма лота: «Дата обжарки», затем создание лота с переносом → предупреждение в журнале.
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/today')
  await seedCatalog(page, ['Дрип Альфа'])
  await unlockAdmin(page)
  await page.goto('/today?production=1&new=1')
  const formDialog = page.getByRole('dialog', { name: 'Новый лот' })
  await expect(formDialog).toBeVisible()
  await waitModalSettled(formDialog)
  const roastDate = formDialog.getByLabel('Дата обжарки', { exact: true })
  await expect(roastDate).toHaveValue('25.11.2026')
  await expect(roastDate).toHaveAttribute('inputmode', 'numeric')
  await expect(roastDate).toHaveAttribute('placeholder', 'дд.мм.гггг')
  expect(await roastDate.getAttribute('type')).not.toBe('date')
  await expect(formDialog.locator('input[type="date"]')).toHaveCount(0)
  await roastDate.fill('2025-10-06')
  await expect(roastDate).toHaveValue('06.10.2025')
  await roastDate.fill('')
  await roastDate.pressSequentially('07.10.2025')
  await expect(roastDate).toHaveValue('07.10.2025')
  // 18.12.2026 + 1 день дегазации = суббота 19.12 → перенос на понедельник 21.12.2026.
  await roastDate.fill('2026-12-18')
  await expect(roastDate).toHaveValue('18.12.2026')
  await chooseCatalogProduct(formDialog, 'Товар МоегоСклада', 'Дрип Альфа')
  await formDialog.locator('.form-grid').getByLabel('Дегазация, дней', { exact: true }).fill('1')
  await formDialog.getByRole('button', { name: 'Создать лот и задачи', exact: true }).click()
  await expect(formDialog).toHaveCount(0)
  await page.goto('/admin?section=journal')
  await expect(page.getByRole('heading', { name: 'Админпанель', exact: true })).toBeVisible()
  const warning = page.locator('.warning-item').filter({ hasText: 'подтвердите перенос изготовления' }).first()
  await expect(warning).toBeVisible()
  const warningText = normalize(await warning.innerText())
  expect(warningText, `Дата переноса должна быть дд.мм.гггг: ${warningText}`).toContain('21.12.2026')
  expect(warningText, 'В предупреждении не должно быть ISO-даты').not.toMatch(/\d{4}-\d{2}-\d{2}/)
  expect(warningText, 'В предупреждении не должно быть ISO-даты переноса').not.toMatch(/2026-12-21/)
  const action = warning.locator('.warning-action-link')
  await expect(action).toBeVisible()
  await expect(action).toHaveAttribute('href', /\/today\?production=1&task=/)
  const actionBox = await box(action, 'Ссылка действия в журнале')
  expect(actionBox.width, 'Ссылка действия в журнале уже 44 px').toBeGreaterThanOrEqual(44)
  expect(actionBox.height, 'Ссылка действия в журнале ниже 44 px').toBeGreaterThanOrEqual(44)
  await expectNoOverflow(page, 375, 'Журнал предупреждений')
  demoErrorText(errors, '04 · локальные даты')
})

// ── 04 · Даты в серверных экранах: «Факт», история, «Дата задания» ──────────
test('04 · даты в «Факте», «Остатках на дату и обороты» и «Дате задания»: дд.мм.гггг, ISO на входе', async ({ page }) => {
  const errors = trackErrors(page)
  await page.clock.setFixedTime(FIXED_REPORTS_NOW)
  const groupSmols = '33333333-3333-3333-3333-333333333333'
  const groupDrips = '11111111-1111-1111-1111-111111111111'
  const storeFact = '66666666-6666-6666-6666-666666666666'
  const storeDrips = '77777777-7777-7777-7777-777777777777'
  const setsPath = 'Готовая продукция/Дрип пакеты/Наборы дрипов'
  const setsProduct = makeProduct(1, 'Набор дрипов Альфа', 'sets', setsPath + '/х6')
  const dripProduct = makeProduct(2, 'Дрип Альфа', 'drips', 'Продукция/Дрипы')
  const sources: MoySkladSources = {
    ...emptySources(),
    drips: { groups: [{ id: groupDrips, includeSubgroups: false }], storeIds: [storeDrips] },
    sets: { groups: [{ id: groupSmols, includeSubgroups: false }], storeIds: [storeFact] },
  }
  const baseSettings: AppSettings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: STAMP, products: [setsProduct, dripProduct] }, moySkladSources: sources }
  const settings: AppSettings = {
    ...baseSettings,
    moySkladSkuSnapshot: { startedAt: STAMP, fetchedAt: STAMP, scope: moySkladStockScope(baseSettings), rows: [
      { id: setsProduct.id, quantity: 19, unit: 'шт.', stores: [{ storeId: storeFact, name: 'Склад факта', quantity: 19 }] },
      { id: dripProduct.id, quantity: 10, unit: 'шт.', stores: [{ storeId: storeDrips, name: 'Склад дрипов', quantity: 10 }] },
    ] },
  }
  const compositionItems = [{ id: 'item-1', country: 'Бразилия', coffeeName: 'Серрадо', formatId: 'drip' as const, quantityPerSet: 4 }]
  let snapshot = {
    ...emptySnapshot(settings),
    manualCompositions: [{ id: 'comp-1', name: 'Тестовый состав', kind: 'x16' as const, items: compositionItems, enabled: true, createdAt: STAMP }],
    assemblyTasks: [{ id: 'assembly-task-1', planId: 'plan-1', compositionId: 'comp-1', compositionKind: 'x16', compositionSnapshot: compositionItems, name: 'Тестовый состав', plannedQuantity: 2, completedQuantity: 0, status: 'confirmed' as const, productionDate: '2026-11-26', createdAt: STAMP }],
  }
  const stockUpdates: unknown[][] = []
  const historyCalls: unknown[][] = []
  await serveServerShell(page, ['/inventory', '/admin', '/assembly'])
  await page.route('**/api/repository/snapshot', (route) => route.fulfill({ json: snapshot }))
  await page.route('**/api/repository/command/updateStockFact', async (route) => {
    const args = route.request().postDataJSON() as [string, Record<string, unknown>]
    stockUpdates.push(args)
    const facts = { ...(snapshot.settings.stockFacts ?? {}) } as Record<string, Record<string, unknown>>
    if (Object.keys(args[1]).length) facts[args[0]] = args[1]
    else delete facts[args[0]]
    snapshot = { ...snapshot, settings: { ...snapshot.settings, stockFacts: facts as AppSettings['stockFacts'] } }
    await route.fulfill({ json: null })
  })
  await page.route('**/api/repository/command/readMoySkladHistory', async (route) => {
    historyCalls.push(route.request().postDataJSON() as unknown[])
    await route.fulfill({ json: [] })
  })

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/inventory?tab=fact')
  await expect(page.getByRole('heading', { name: 'Факт по товарам', exact: true })).toBeVisible()
  const table = page.getByRole('table', { name: 'Факт по товарам' })
  const row = table.locator('tbody tr').filter({ hasText: 'Набор дрипов Альфа' })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Открыть карточку товара: Набор дрипов Альфа', exact: true }).click()
  let card = page.getByRole('dialog', { name: 'Набор дрипов Альфа' })
  await expect(card).toBeVisible()
  await waitModalSettled(card)
  await expect(card.getByRole('heading', { name: 'Карточка товара', exact: true })).toBeVisible()
  const workshopDate = card.getByLabel('Дата · цех', { exact: true })
  const warehouseDate = card.getByLabel('Дата · дальний склад', { exact: true })
  for (const field of [workshopDate, warehouseDate]) {
    await expect(field).toHaveValue('')
    await expect(field).toHaveAttribute('inputmode', 'numeric')
    await expect(field).toHaveAttribute('placeholder', 'дд.мм.гггг')
    expect(await field.getAttribute('type')).not.toBe('date')
  }
  await expect(card.locator('input[type="date"]')).toHaveCount(0)
  await workshopDate.fill('2026-12-06')
  await expect(workshopDate).toHaveValue('06.12.2026')
  await warehouseDate.fill('07.12.2026')
  await expect(warehouseDate).toHaveValue('07.12.2026')
  await card.getByRole('button', { name: 'Сохранить карточку', exact: true }).click()
  await expect(card).toHaveCount(0)
  await expect.poll(() => stockUpdates.length).toBe(1)
  expect(stockUpdates[0]).toEqual([setsProduct.id, { workshopDate: '2026-12-06', warehouseDate: '2026-12-07' }])
  await expect(row.locator('td[data-label="Дата · цех"]')).toHaveText('06.12.2026')
  await expect(row.locator('td[data-label="Дата · дальний"]')).toHaveText('07.12.2026')

  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoOverflow(page, 375, 'Факт на 375')
  await row.getByRole('button', { name: 'Открыть карточку товара: Набор дрипов Альфа', exact: true }).click()
  card = page.getByRole('dialog', { name: 'Набор дрипов Альфа' })
  await expect(card).toBeVisible()
  await waitModalSettled(card)
  await expect(card.getByLabel('Дата · цех', { exact: true })).toHaveValue('06.12.2026')
  await expect(card.getByLabel('Дата · дальний склад', { exact: true })).toHaveValue('07.12.2026')
  await expect(card.locator('input[type="date"]')).toHaveCount(0)
  await expectDialogFits(card, 'Карточка товара')
  await page.keyboard.press('Escape')
  await expect(card).toHaveCount(0)

  await page.goto('/admin?section=moysklad')
  await expect(page.getByRole('heading', { name: 'Группы и склады для остатков', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Остатки на дату и обороты', exact: true }).click()
  const history = page.getByRole('dialog', { name: 'Остатки на дату и обороты' })
  await expect(history).toBeVisible()
  await waitModalSettled(history)
  const historyDate = history.getByLabel('Дата', { exact: true })
  await expect(historyDate).toHaveValue('25.11.2026')
  await expect(historyDate).toHaveAttribute('inputmode', 'numeric')
  await expect(historyDate).toHaveAttribute('placeholder', 'дд.мм.гггг')
  await history.getByRole('combobox', { name: 'Отчёт', exact: true }).selectOption('turnover')
  const start = history.getByLabel('Начало периода', { exact: true })
  const end = history.getByLabel('Конец периода', { exact: true })
  await expect(start).toHaveValue('25.11.2026')
  await expect(end).toHaveValue('25.11.2026')
  for (const field of [start, end]) {
    await expect(field).toHaveAttribute('inputmode', 'numeric')
    await expect(field).toHaveAttribute('placeholder', 'дд.мм.гггг')
    expect(await field.getAttribute('type')).not.toBe('date')
  }
  await expect(history.locator('input[type="date"]')).toHaveCount(0)
  await start.fill('2026-11-01')
  await expect(start).toHaveValue('01.11.2026')
  await end.fill('30.11.2026')
  await expect(end).toHaveValue('30.11.2026')
  await history.getByRole('button', { name: 'Показать', exact: true }).click()
  await expect.poll(() => historyCalls.length).toBe(1)
  expect(historyCalls[0]).toEqual([{ kind: 'turnover', category: 'drips', from: '2026-11-01', to: '2026-11-30' }])
  await expect(history.getByText('За выбранный период строк отчёта нет.', { exact: true })).toBeVisible()
  await expectNoOverflow(page, 375, 'История остатков на 375')
  await expectDialogFits(history, 'Остатки на дату и обороты')
  await page.keyboard.press('Escape')
  await expect(history).toHaveCount(0)

  await page.goto('/assembly')
  await expect(page.getByRole('heading', { name: 'Сборка', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Задания участка', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Редактировать задание', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Редактировать задание' })
  await expect(edit).toBeVisible()
  await waitModalSettled(edit)
  const taskDate = edit.getByLabel('Дата задания', { exact: true })
  await expect(taskDate).toHaveValue('26.11.2026')
  await expect(taskDate).toHaveAttribute('inputmode', 'numeric')
  await expect(taskDate).toHaveAttribute('placeholder', 'дд.мм.гггг')
  expect(await taskDate.getAttribute('type')).not.toBe('date')
  await expect(edit.locator('input[type="date"]')).toHaveCount(0)
  await taskDate.fill('2026-12-01')
  await expect(taskDate).toHaveValue('01.12.2026')
  await expectDialogFits(edit, 'Редактировать задание')
  await page.keyboard.press('Escape')
  await expect(edit).toHaveCount(0)
  demoErrorText(errors, '04 · серверные даты')
})

// ── 05 · Карточка задачи, 12 · Бейдж лота ───────────────────────────────────
test('05+12 · карточка задачи на 375 без одиноких единиц; бейдж и комментарий лота — в серой шапке, без белой полосы', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await prepareDemo(page, ['Дрип Альфа'])
  await openProduction(page)
  const production = page.getByRole('dialog', { name: 'Производство дрипов' })
  await expect(production).toBeVisible()
  await waitModalSettled(production)

  // Вкладки окна производства — один ряд.
  const productionTabs = production.getByRole('group', { name: 'Показать задачи' })
  const tabInfo = await expectTabsOneRow(productionTabs, { label: 'Показать задачи', minButtons: 3 })
  expect(tabInfo.buttons.map((button) => button.text)).toEqual(['Открытые', 'Завершённые', 'Все задачи'])
  await productionTabs.getByRole('button', { name: 'Все задачи', exact: true }).click()
  await expect(productionTabs.getByRole('button', { name: 'Все задачи', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(production.getByRole('heading', { name: 'Все лоты', exact: true })).toBeVisible()

  // 05. Карточка задачи производства на 375 (демо-лоты, 4 завершённые задачи).
  const tasks = production.locator('.production-task')
  await expect(tasks).toHaveCount(4)
  for (let index = 0; index < 4; index++) {
    const task = tasks.nth(index)
    const identity = task.locator('.production-identity')
    const date = task.locator('.production-date')
    const balance = task.locator('.production-balance')
    const heading = identity.locator('h4')
    await expect(heading, 'Заголовок задачи при одном назначении должен быть подписан').toHaveText('Назначение: ×16')
    await expect(identity.locator('p')).toHaveText('Обычный дрип · 2,5 кг')
    const geo = await task.evaluate((element) => {
      const rectOf = (node: Element | null) => { if (!node) return null; const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } }
      return { task: rectOf(element)!, identity: rectOf(element.querySelector('.production-identity'))!, state: rectOf(element.querySelector('.production-state'))!, date: rectOf(element.querySelector('.production-date'))!, balance: rectOf(element.querySelector('.production-balance'))!, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }
    })
    expect(geo.scrollWidth, 'Карточка задачи шире своей области').toBeLessThanOrEqual(geo.clientWidth + 1)
    expect(geo.identity.width, 'Блок названия задачи должен быть на всю ширину').toBeGreaterThanOrEqual(geo.task.width - 34)
    expect(Math.abs(geo.identity.left - (geo.task.left + 16)), 'Блок названия должен начинаться с отступа карточки').toBeLessThanOrEqual(2)
    expect(geo.state.top, 'Статус не должен сжимать название — он идёт отдельной строкой').toBeGreaterThanOrEqual(geo.identity.bottom - 1)
    expect(geo.state.width, 'Статус должен занимать всю ширину').toBeGreaterThanOrEqual(geo.task.width - 34)
    expect(Math.abs(geo.date.top - geo.balance.top), '«Изготовление» и «Осталось» должны быть в одном ряду').toBeLessThanOrEqual(2)
    expect(geo.date.right, '«Осталось» должно быть во второй колонке').toBeLessThanOrEqual(geo.balance.left + 1)
    expect(geo.date.width, 'Колонка «Изготовление» слишком узкая').toBeGreaterThan(80)
    expect(geo.balance.width, 'Колонка «Осталось» слишком узкая').toBeGreaterThan(80)
    expect(Math.abs(geo.date.width - geo.balance.width), 'Колонки должны быть примерно равны').toBeLessThanOrEqual(4)
    expect(await textLines(heading), 'Заголовок задачи должен быть одной строкой').toEqual(['Назначение: ×16'])
    const metaLines = await textLines(identity.locator('p'))
    expect(metaLines.length, `«Обычный дрип · 2,5 кг» не должно быть больше двух строк: ${JSON.stringify(metaLines)}`).toBeLessThanOrEqual(2)
    expect(metaLines.some((line) => /2,5\s*кг/.test(line)), `«кг» не должно оставаться на отдельной строке: ${JSON.stringify(metaLines)}`).toBe(true)
    expect(metaLines, `«кг» не должно оставаться на отдельной строке: ${JSON.stringify(metaLines)}`).not.toContain('кг')
    expect(await textLines(date.locator('time')), 'Дата изготовления должна быть одной строкой').toHaveLength(1)
    expect((await textLines(date.locator('time')))[0]).toMatch(/^\d{2}\.\d{2}\.\d{4}$/)
    const balanceLines = await textLines(balance.locator('strong'))
    expect(balanceLines, `Значение с единицей не должно рваться: ${JSON.stringify(balanceLines)}`).toHaveLength(1)
    expect(balanceLines[0]).toMatch(/^\d+\s*шт\.$/)
  }
  await expectDialogFits(production, 'Производство дрипов')
  await expectNoOverflow(page, 375, 'Производство дрипов на 375')

  // 12. Бейдж и комментарий — в серой шапке; отдельной белой полосы нет.
  const assertLotCard = async (panel: Locator, label: string, metaTexts: string[]) => {
    await expect(panel.locator('.lot-card-meta'), `${label}: отдельная белая полоса .lot-card-meta не должна рендериться`).toHaveCount(0)
    const structure = await panel.evaluate((element) => {
      const header = element.querySelector<HTMLElement>('.lot-panel-header')
      const meta = element.querySelector<HTMLElement>('.lot-panel-meta')
      if (!header || !meta) return null
      const rectOf = (node: Element) => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } }
      return { header: rectOf(header), meta: rectOf(meta), metaInHeader: Boolean(meta.closest('.lot-panel-header')), directChildren: Array.from(element.children).map((child) => child.className) }
    })
    expect(structure, `${label}: в карточке лота нет .lot-panel-header/.lot-panel-meta`).not.toBeNull()
    if (!structure) return
    expect(structure.metaInHeader, `${label}: назначения и комментарий должны быть внутри .lot-panel-header`).toBe(true)
    expect(structure.directChildren[0], `${label}: первым ребёнком карточки должна быть шапка`).toContain('lot-panel-header')
    expect(structure.directChildren.slice(1).every((name) => name.includes('production-task')), `${label}: между шапкой и задачами не должно быть полосы: ${JSON.stringify(structure.directChildren)}`).toBe(true)
    expect(structure.directChildren.some((name) => name.includes('lot-card-meta')), `${label}: .lot-card-meta не должен быть ребёнком карточки`).toBe(false)
    expect(structure.meta.left, `${label}: мета вылезает влево за шапку`).toBeGreaterThanOrEqual(structure.header.left - 1)
    expect(structure.meta.right, `${label}: мета вылезает вправо за шапку`).toBeLessThanOrEqual(structure.header.right + 1)
    expect(structure.meta.top, `${label}: мета выше шапки`).toBeGreaterThanOrEqual(structure.header.top - 1)
    expect(structure.meta.bottom, `${label}: мета ниже шапки`).toBeLessThanOrEqual(structure.header.bottom + 1)
    const headerText = normalize(await panel.locator('.lot-panel-header').innerText())
    const metaText = normalize(await panel.locator('.lot-panel-meta').innerText())
    for (const text of metaTexts) {
      expect(headerText, `${label}: в шапке нет «${text}»`).toContain(text)
      expect(metaText, `${label}: в мета шапки нет «${text}»`).toContain(text)
    }
    await expect(panel.locator('.production-task h4'), `${label}: заголовок задачи при одном назначении`).toHaveText('Назначение: ×16')
    await expect(panel.getByRole('heading', { name: '×16', exact: true }), `${label}: одинокий «×16» отдельным заголовком не нужен`).toHaveCount(0)
  }

  const panels = production.locator('.lot-panel')
  await expect(panels).toHaveCount(4)
  for (let index = 0; index < 4; index++) await assertLotCard(panels.nth(index), `Демо-лот ${index + 1}`, ['×16'])

  // Новый лот с комментарием: комментарий и бейдж оказываются в шапке.
  await production.getByRole('button', { name: 'Новый лот', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Новый лот' })
  await expect(form).toBeVisible()
  await chooseCatalogProduct(form, 'Товар МоегоСклада', 'Дрип Альфа')
  await form.getByLabel('Дата обжарки', { exact: true }).fill('2026-12-18')
  await form.getByLabel('Комментарий', { exact: true }).fill('Комментарий к лоту в шапке')
  await form.getByRole('button', { name: 'Создать лот и задачи', exact: true }).click()
  await expect(form).toHaveCount(0)
  await expect(production).toBeVisible()
  await expect(production.getByRole('heading', { name: 'Все лоты', exact: true })).toBeVisible()
  await expect(panels).toHaveCount(5)
  const alpha = panels.filter({ has: page.getByRole('heading', { name: 'МойСклад / Дрип Альфа', exact: true }) })
  await expect(alpha).toBeVisible()
  await assertLotCard(alpha, 'Новый лот', ['×16', 'Комментарий к лоту в шапке'])
  await expect(alpha.locator('.lot-panel-header').getByText('Комментарий к лоту в шапке', { exact: true })).toBeVisible()

  // «Открыть лот» в шапке — цель ≥44×44 на 375; проверяем все карточки.
  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoOverflow(page, 375, 'Производство дрипов · 5 лотов')
  await expect(panels).toHaveCount(5)
  for (let index = 0; index < 5; index++) {
    const panel = panels.nth(index)
    const title = normalize(await panel.locator('.lot-panel-header h3').innerText())
    const metaTexts = title === 'МойСклад / Дрип Альфа' ? ['×16', 'Комментарий к лоту в шапке'] : ['×16']
    await assertLotCard(panel, `Карточка ${index + 1} на 375`, metaTexts)
    const open = panel.locator('.lot-panel-header a')
    await expect(open).toBeVisible()
    await expect(open).toContainText('Открыть лот')
    const openBox = await box(open, 'Ссылка «Открыть лот» в шапке')
    expect(openBox.width, '«Открыть лот» в шапке уже 44 px').toBeGreaterThanOrEqual(44)
    expect(openBox.height, '«Открыть лот» в шапке ниже 44 px').toBeGreaterThanOrEqual(44)
    const headerText = normalize(await panel.locator('.lot-panel-header').innerText())
    expect(headerText).toContain('×16')
  }
  await expectDialogFits(production, 'Производство дрипов · 5 лотов')
  await closeDialogs(page)
  demoErrorText(errors, '05+12')
})

// ── 06 · Календарь 1440, 07 · Календарь 375 ─────────────────────────────────
test('06+07 · календарь: на 1440 события не обрезаны и полный текст в подсказках/имени дня; на 375 «Б/у» не рвётся, дни ≥44×44', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await prepareDemo(page)
  // Без `initialDay`: открыт только полный календарь, декабрь 2026 (сегодня 23.12).
  await page.goto('/today?calendar=')
  const dialog = page.getByRole('dialog', { name: 'Календарь' })
  await expect(dialog).toBeVisible()
  await waitModalSettled(dialog)
  const day = dialog.locator('.shift-calendar-full .shift-calendar-day:has(time[datetime="2026-12-21"])')
  await expect(day).toBeVisible()
  const names = ['Эфиопия / Гуджи', 'Колумбия / Уила', 'Бразилия / Серрадо', 'Кения / Ньери']
  const descriptions = names.map((name) => `${name} · ×16 · Обычный дрип · 206 шт. · Завершено`)
  await expect(day).toHaveAccessibleName(/событий: 4/)
  for (const description of descriptions) await expect(day, `Доступное имя дня должно содержать «${description}»`).toHaveAccessibleName(new RegExp(escapeRegExp(description)))
  const chips = day.locator('.calendar-cell-event')
  await expect(chips).toHaveCount(2)
  const shownNames: string[] = []
  for (const chip of [chips.nth(0), chips.nth(1)]) {
    const strong = chip.locator('strong')
    const caption = chip.locator('span')
    await expect(strong).toBeVisible()
    await expect(caption).toBeVisible()
    const name = normalize(await strong.innerText())
    shownNames.push(name)
    expect(names, `Неожиданное событие «${name}»`).toContain(name)
    const strongLines = await textLines(strong)
    const captionLines = await textLines(caption)
    expect(strongLines.join(' '), `Название сорта обрезано/разорвано: ${JSON.stringify(strongLines)}`).toBe(name)
    expect(strongLines.length, `Название сорта должно занимать до 2 строк: ${JSON.stringify(strongLines)}`).toBeLessThanOrEqual(2)
    expect(captionLines.join(' '), `Формат и количество обрезаны/разорваны: ${JSON.stringify(captionLines)}`).toBe('×16 · Обычный дрип · 206 шт.')
    expect(captionLines.length, `Формат и количество должны занимать до 2 строк: ${JSON.stringify(captionLines)}`).toBeLessThanOrEqual(2)
    await expectNotClipped(strong, `Название события «${name}»`)
    await expectNotClipped(caption, `Описание события «${name}»`)
    const title = (await chip.getAttribute('title')) ?? ''
    expect(title, `У чипа события «${name}» должна быть подсказка с полным описанием`).toContain(name)
    expect(title).toContain('×16 · Обычный дрип · 206 шт.')
    expect(title).toContain('Завершено')
  }
  expect(new Set(shownNames).size).toBe(2)
  const more = day.locator('.calendar-cell-more')
  await expect(more).toHaveText('Ещё 2')
  const moreTitle = (await more.getAttribute('title')) ?? ''
  expect(moreTitle, 'У «Ещё 2» должна быть подсказка со списком скрытых событий').not.toBe('')
  for (const hidden of descriptions.filter((description) => !shownNames.some((name) => description.startsWith(name)))) expect(moreTitle, `В подсказке «Ещё 2» нет «${hidden}»`).toContain(hidden)
  const dayBox = await box(day, 'Ячейка дня 21.12.2026')
  const moreBox = await box(more, 'Подпись «Ещё 2»')
  expect(moreBox.x + moreBox.width).toBeLessThanOrEqual(dayBox.x + dayBox.width + 1)
  await expectNoOverflow(page, 1440, 'Календарь на 1440')

  // 375: подпись «…в Б/у» и дни ≥44×44.
  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoOverflow(page, 375, 'Календарь на 375')
  const caption = dialog.locator('.calendar-toolbar p')
  await expect(caption).toBeVisible()
  const captionText = 'Изготовление, сборка, дегазация и упаковка в Б/у'
  const captionLines = await textLines(caption)
  expect(captionLines.join(' '), `Подпись календаря разорвана, в т.ч. «Б/у»: ${JSON.stringify(captionLines)}`).toBe(captionText)
  expect(captionLines.some((line) => line.includes('Б/у')), `«Б/у» должно оставаться цельным фрагментом: ${JSON.stringify(captionLines)}`).toBe(true)
  expect(captionLines.some((line) => line === 'у' || line.endsWith('Б/')), `«Б/у» разорвано переносом: ${JSON.stringify(captionLines)}`).toBe(false)
  await expectDialogFits(dialog, 'Календарь')
  const fullCalendar = dialog.locator('.shift-calendar-full')
  await expect.poll(async () => fullCalendar.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), { message: 'Полный календарь шире модалки' }).toBe(true)
  const days = dialog.locator('.shift-calendar-full .shift-calendar-day')
  await expect(days.first()).toBeVisible()
  const dayRects = await days.evaluateAll((nodes) => nodes.map((node) => { const rect = node.getBoundingClientRect(); return { width: rect.width, height: rect.height, left: rect.left, right: rect.right } }))
  expect(dayRects.length, 'В декабре 2026 должно быть 31 день').toBe(31)
  for (const [index, rect] of dayRects.entries()) {
    expect(rect.width, `День ${index + 1} уже 44 px: ${rect.width.toFixed(1)}`).toBeGreaterThanOrEqual(44)
    expect(rect.height, `День ${index + 1} ниже 44 px: ${rect.height.toFixed(1)}`).toBeGreaterThanOrEqual(44)
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(375)
  }
  await closeDialogs(page)
  demoErrorText(errors, '06+07')
})

// ── 08 · Доска наборов, 13 · Админпанель → МойСклад (сервер) ────────────────
test('08+13 · сервер: доска наборов 4 колонки на 1440/1280 и 1 на 375; сводка МойСклада, короткие легенды, предпросмотр, дерево и сохранение', async ({ page }) => {
  const errors = trackErrors(page)
  await page.clock.setFixedTime(FIXED_NOW)
  const groupSets = '22222222-2222-2222-2222-222222222222'
  const groupDrips = '11111111-1111-1111-1111-111111111111'
  const groupSmols = '33333333-3333-3333-3333-333333333333'
  const groupSmolProducts = '44444444-4444-4444-4444-444444444444'
  const storeSets = '66666666-6666-6666-6666-666666666666'
  const storeMain = '77777777-7777-7777-7777-777777777777'
  const storeSmols = '88888888-8888-8888-8888-888888888888'
  const storeSmolProducts = '99999999-9999-9999-9999-999999999999'
  const setsPath = 'Готовая продукция/Дрип пакеты/Наборы дрипов'
  const setProducts = [
    makeProduct(1, 'Набор Альфа', 'sets', setsPath + '/x16'),
    makeProduct(2, 'Набор Бета', 'sets', setsPath + '/x16'),
    makeProduct(3, 'Набор Гамма', 'sets', setsPath + '/x6'),
    makeProduct(4, 'Набор Дельта', 'sets', setsPath + '/x6'),
    makeProduct(5, 'Набор Эпсилон', 'sets', setsPath + '/x6 МЕГА'),
    makeProduct(6, 'Набор Дзета', 'sets', setsPath + '/x6 МЕГА'),
    makeProduct(7, 'Набор Эта', 'sets', setsPath + '/Другое'),
    makeProduct(8, 'Набор Тета', 'sets', setsPath + '/Другое'),
  ]
  const boardSources: MoySkladSources = { ...emptySources(), sets: { groups: [{ id: groupSets, includeSubgroups: false }], storeIds: [storeSets] } }
  const boardBase: AppSettings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: STAMP, products: setProducts }, moySkladSources: boardSources }
  const boardSettings: AppSettings = { ...boardBase, moySkladSkuSnapshot: { startedAt: STAMP, fetchedAt: STAMP, scope: moySkladStockScope(boardBase), rows: setProducts.map((item) => ({ id: item.id, quantity: 20, unit: 'шт.', stores: [{ storeId: storeSets, name: 'Склад наборов', quantity: 20 }] })) } }
  const boardReport = { snapshotAt: STAMP, rows: setProducts.map((item) => ({ ...item, physical: 20, stores: [{ storeId: storeSets, name: 'Склад наборов', quantity: 20 }], storesUnit: 'шт.', localPhysical: null, assembled: null, local: 0, reserved: 0, total: 20, available: 20 })) }
  let snapshot = emptySnapshot(boardSettings)
  await serveServerShell(page, ['/inventory', '/admin'])
  await page.route('**/api/repository/snapshot', (route) => route.fulfill({ json: snapshot }))
  await page.route('**/api/repository/command/readMoySkladSkuStock', (route) => route.fulfill({ json: boardReport }))
  await page.route((url) => url.pathname === '/api/repository/set-forecast', (route) => route.fulfill({ json: { report: { asOf: STAMP, historyThrough: '2026-11-24', rows: [] } } }))

  // 08. Доска наборов.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/inventory?tab=sets')
  await expect(page.getByRole('heading', { name: 'Сток', exact: true })).toBeVisible()
  const board = page.getByRole('group', { name: 'Подгруппы наборов' })
  await expect(board).toBeVisible()
  await expect(board.getByRole('heading', { level: 3 })).toHaveText(['Другое', 'x16', 'x6', 'x6 МЕГА'])
  await expect(board.getByRole('region')).toHaveCount(4)
  await expect(board.getByRole('region', { name: 'x30', exact: true })).toHaveCount(0)
  const emptyGroups = page.locator('.sku-stock-empty-groups')
  await expect(emptyGroups).toBeVisible()
  await expect(emptyGroups).toHaveText('Нет позиций: x30')
  const columnCount = () => board.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length)
  await expect.poll(columnCount, { message: 'На 1440 доска наборов должна быть в 4 колонки' }).toBe(4)
  // На каждую строку два мобильных лейбла: «Дриповщица» и «МойСклад»; проверяем первый.
  const labels = board.locator('.sku-stock-mobile-label').filter({ hasText: 'Дриповщица' })
  await expect(labels).toHaveCount(8)
  const labelInfo = await board.evaluate((element) => Array.from(element.querySelectorAll<HTMLElement>('.sku-stock-mobile-label')).filter((label) => (label.textContent ?? '').trim() === 'Дриповщица').map((label) => {
    const summary = label.closest<HTMLElement>('.sku-stock-summary')!
    const labelRect = label.getBoundingClientRect()
    const summaryRect = summary.getBoundingClientRect()
    return { text: (label.textContent ?? '').trim(), left: labelRect.left, right: labelRect.right, top: labelRect.top, bottom: labelRect.bottom, summaryLeft: summaryRect.left, summaryRight: summaryRect.right, summaryTop: summaryRect.top, summaryBottom: summaryRect.bottom, labelOverflow: label.scrollWidth > label.clientWidth + 1, summaryOverflow: summary.scrollWidth > summary.clientWidth + 1 }
  }))
  for (const item of labelInfo) {
    expect(item.text, 'Подпись должна быть «Дриповщица»').toBe('Дриповщица')
    expect(item.left, 'Подпись «Дриповщица» вылезает влево').toBeGreaterThanOrEqual(item.summaryLeft - 1)
    expect(item.right, 'Подпись «Дриповщица» вылезает вправо').toBeLessThanOrEqual(item.summaryRight + 1)
    expect(item.top).toBeGreaterThanOrEqual(item.summaryTop - 1)
    expect(item.bottom).toBeLessThanOrEqual(item.summaryBottom + 1)
    expect(item.labelOverflow, 'Подпись «Дриповщица» не помещается в строку').toBe(false)
    expect(item.summaryOverflow, 'Карточка товара переполнена по ширине').toBe(false)
  }
  for (let index = 0; index < 8; index++) {
    const lines = await textLines(labels.nth(index))
    expect(lines, `«Дриповщица» не должна рваться: ${JSON.stringify(lines)}`).toEqual(['Дриповщица'])
  }
  await expectNoOverflow(page, 1440, 'Доска наборов на 1440')
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(columnCount, { message: 'На 1280 доска наборов должна быть в 4 колонки' }).toBe(4)
  await expectNoOverflow(page, 1280, 'Доска наборов на 1280')
  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(columnCount, { message: 'На 375 доска наборов должна быть в 1 колонку' }).toBe(1)
  await expectNoOverflow(page, 375, 'Доска наборов на 375')
  await expect.poll(async () => board.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), { message: 'Доска наборов шире экрана на 375' }).toBe(true)
  await expect(emptyGroups).toBeVisible()
  await expect(board.getByRole('heading', { level: 3 })).toHaveText(['Другое', 'x16', 'x6', 'x6 МЕГА'])

  // 13. Админпанель → МойСклад: 4 категории источников и сохранённые группы/склады.
  const directory = {
    groups: [
      { id: groupDrips, name: 'Дрипы', path: 'Продукция/Дрипы' },
      { id: groupSets, name: 'Наборы дрипов', path: 'Продукция/Наборы дрипов' },
      { id: groupSmols, name: 'Смолы', path: 'Продукция/Смолы' },
      { id: groupSmolProducts, name: 'Смол х6', path: 'Готовая продукция/СМОЛ/Смол х6' },
    ],
    stores: [
      { id: storeMain, name: 'Основной склад', path: 'Основной склад' },
      { id: storeSets, name: 'Склад наборов', path: 'Склад наборов' },
      { id: storeSmols, name: 'Склад смолов', path: 'Склад смолов' },
      { id: storeSmolProducts, name: 'Склад готовой продукции', path: 'Склад готовой продукции' },
    ],
  }
  const adminSources: MoySkladSources = {
    drips: { groups: [{ id: groupDrips, includeSubgroups: false }], storeIds: [storeMain] },
    sets: { groups: [{ id: groupSets, includeSubgroups: false }], storeIds: [storeSets] },
    smols: { groups: [{ id: groupSmols, includeSubgroups: true }], storeIds: [storeSmols] },
    smolProducts: { groups: [{ id: groupSmolProducts, includeSubgroups: false }], storeIds: [storeSmolProducts] },
  }
  const adminProducts = [
    makeProduct(11, 'Дрип Альфа', 'drips', 'Продукция/Дрипы'),
    makeProduct(12, 'Набор Альфа', 'sets', 'Продукция/Наборы дрипов'),
    makeProduct(13, 'СМОЛ 30 г', 'smols', 'Продукция/Смолы/СМОЛ 30 г'),
    makeProduct(14, 'Смол х6', 'smolProducts', 'Готовая продукция/СМОЛ/Смол х6'),
  ]
  const adminSettings: AppSettings = { ...DEFAULT_SETTINGS, moySkladCatalog: { updatedAt: STAMP, products: adminProducts }, moySkladSources: adminSources }
  snapshot = emptySnapshot(adminSettings)
  let savedPatch: Partial<AppSettings> | undefined
  let previewArgs: unknown[] | undefined
  let catalogRefreshed = false
  let stockRefreshed = false
  await page.route('**/api/repository/command/checkMoySklad', (route) => route.fulfill({ json: directory }))
  await page.route('**/api/repository/command/updateSettings', async (route) => {
    const [patch] = route.request().postDataJSON() as [Partial<AppSettings>]
    savedPatch = patch
    snapshot = { ...snapshot, settings: { ...snapshot.settings, ...patch } }
    await route.fulfill({ json: null })
  })
  await page.route('**/api/repository/command/refreshMoySkladCatalog', (route) => { catalogRefreshed = true; return route.fulfill({ json: 1 }) })
  await page.route('**/api/repository/command/refreshMoySkladSkuStock', (route) => { stockRefreshed = true; return route.fulfill({ json: {} }) })
  await page.route('**/api/repository/command/previewMoySklad', async (route) => {
    previewArgs = route.request().postDataJSON() as unknown[]
    await route.fulfill({ json: [{ id: adminProducts[2].id, name: 'СМОЛ 30 г', article: 'S30', unit: 'шт.', quantity: 7, complete: true }] })
  })
  const kinds = [
    { full: 'Дрипы', short: 'Дрипы', visiblePreview: 'Предпросмотр: дрипы', accessiblePreview: 'Предпросмотр: дрипы' },
    { full: 'Готовые наборы', short: 'Готовые наборы', visiblePreview: 'Предпросмотр: готовые наборы', accessiblePreview: 'Предпросмотр: готовые наборы' },
    { full: 'Смолы — полуфабрикат для сборки', short: 'Смолы · полуфабрикат', visiblePreview: 'Предпросмотр: смолы · полуфабрикат', accessiblePreview: 'Предпросмотр: смолы — полуфабрикат для сборки' },
    { full: 'Смолы — готовая продукция', short: 'Смолы · готовая продукция', visiblePreview: 'Предпросмотр: смолы · готовая продукция', accessiblePreview: 'Предпросмотр: смолы — готовая продукция' },
  ]
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/admin?section=moysklad')
  await expect(page.getByRole('heading', { name: 'Группы и склады для остатков', exact: true })).toBeVisible()
  const saved = page.getByRole('group', { name: 'Сохранённые склады' })
  const cards = saved.locator('.moysklad-summary-card')
  await expect(cards).toHaveCount(4)
  await expect(saved).toContainText('Смолы — полуфабрикат для сборки')
  await expect(saved).toContainText('Смолы — готовая продукция')
  const summaryLayout = await saved.evaluate((element) => {
    const rectOf = (node: Element) => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } }
    return Array.from(element.querySelectorAll<HTMLElement>('.moysklad-summary-card')).map((card) => {
      const strong = card.querySelector<HTMLElement>('strong')!
      const paragraphs = Array.from(card.querySelectorAll<HTMLElement>('p'))
      const groups = paragraphs.find((item) => (item.textContent ?? '').startsWith('Группы · '))!
      const stores = paragraphs.find((item) => (item.textContent ?? '').startsWith('Склады · '))!
      return { card: rectOf(card), heading: rectOf(strong), groups: rectOf(groups), stores: rectOf(stores), headingText: (strong.textContent ?? '').trim() }
    })
  })
  expect(summaryLayout.map((item) => item.headingText)).toEqual(kinds.map((kind) => kind.full))
  for (const item of summaryLayout) {
    expect(normalize(await cards.filter({ hasText: item.headingText }).innerText())).toContain('Группы · 1')
    expect(normalize(await cards.filter({ hasText: item.headingText }).innerText())).toContain('Склады · 1')
  }
  for (const key of ['card', 'heading', 'groups', 'stores'] as const) {
    const tops = summaryLayout.map((item) => item[key].top)
    for (const top of tops) expect(Math.abs(top - tops[0]), `Сводка МойСклада: «${key}» не на одной горизонтали: ${tops.map((value) => value.toFixed(1)).join(', ')}`).toBeLessThanOrEqual(2)
  }
  for (let index = 1; index < summaryLayout.length; index++) expect(summaryLayout[index].card.left, '4 карточки сводки должны идти в ряд').toBeGreaterThan(summaryLayout[index - 1].card.right - 1)
  for (const item of summaryLayout) expect(Math.abs(item.card.width - summaryLayout[0].card.width), 'Карточки сводки должны быть одной ширины').toBeLessThanOrEqual(3)
  const legends = page.locator('fieldset legend')
  await expect(legends).toHaveCount(4)
  expect((await legends.allInnerTexts()).map(normalize)).toEqual(kinds.map((kind) => kind.short))
  for (let index = 0; index < 4; index++) await expect(legends.nth(index), `Полное имя должно быть в title легенды`).toHaveAttribute('title', kinds[index].full)
  const triggers = kinds.map((kind) => page.getByRole('button', { name: new RegExp('^' + escapeRegExp(kind.full) + ': склады 1, группы 1\\.') }))
  const previews = kinds.map((kind) => page.getByRole('button', { name: kind.accessiblePreview, exact: true }))
  for (let index = 0; index < 4; index++) {
    await expect(triggers[index], `Дерево «${kinds[index].full}» должно иметь полное доступное имя`).toHaveCount(1)
    await expect(triggers[index]).toBeDisabled()
    await expect(previews[index]).toBeDisabled()
    await expect(previews[index]).toHaveText(kinds[index].visiblePreview)
    await expect(previews[index]).toHaveAttribute('title', kinds[index].full)
  }
  await page.getByRole('button', { name: 'Загрузить группы и склады', exact: true }).click()
  for (let index = 0; index < 4; index++) {
    await expect(triggers[index]).toBeEnabled()
    await expect(previews[index]).toBeEnabled()
  }
  // Дерево: открытие, отмеченные склад и группа, E-mail… переключатель подгрупп.
  await triggers[2].click()
  const panel = page.getByRole('group', { name: 'Склады и группы товаров · Смолы — полуфабрикат для сборки', exact: true })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('checkbox', { name: 'Склад смолов', exact: true })).toBeChecked()
  await expect(panel.getByRole('checkbox', { name: 'Продукция/Смолы', exact: true })).toBeChecked()
  const includeSubgroups = panel.getByRole('checkbox', { name: 'Включить подгруппы' })
  await expect(includeSubgroups).toBeChecked()
  await includeSubgroups.uncheck()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(triggers[2]).toBeFocused()
  // Предпросмотр: кнопка открывает модалку и передаёт выбранный источник.
  await previews[2].click()
  const previewDialog = page.getByRole('dialog', { name: 'Предпросмотр · Смолы — полуфабрикат для сборки', exact: true })
  await expect(previewDialog).toBeVisible()
  await expect(previewDialog).toContainText('СМОЛ 30 г')
  await expect.poll(() => previewArgs).toEqual([{ groups: [{ id: groupSmols, includeSubgroups: false }], storeIds: [storeSmols] }])
  await page.keyboard.press('Escape')
  await expect(previewDialog).toHaveCount(0)
  // Сохранение выбора.
  await page.getByRole('button', { name: 'Сохранить выбор', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: 'Сохранить источники МоегоСклада?', exact: true })
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('Склад смолов')
  await confirm.getByRole('button', { name: 'Подтвердить', exact: true }).click()
  await expect.poll(() => Boolean(savedPatch)).toBe(true)
  expect(savedPatch?.moySkladSources).toEqual({
    drips: adminSources.drips,
    sets: adminSources.sets,
    smols: { groups: [{ id: groupSmols, includeSubgroups: false }], storeIds: [storeSmols] },
    smolProducts: adminSources.smolProducts,
  })
  await expect.poll(() => catalogRefreshed, { message: 'После сохранения выбора должен обновиться словарь' }).toBe(true)
  await expect.poll(() => stockRefreshed, { message: 'После сохранения выбора должны обновиться остатки' }).toBe(true)
  await expect(page.getByText(/Склады сохранены/).first()).toBeVisible()
  await expect(cards).toHaveCount(4)

  // 375: короткие легенды/подписи, предпросмотр в одну строку, без скролла.
  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoOverflow(page, 375, 'Админпанель → МойСклад на 375')
  await expect(legends).toHaveCount(4)
  expect((await legends.allInnerTexts()).map(normalize)).toEqual(kinds.map((kind) => kind.short))
  for (let index = 0; index < 4; index++) {
    const preview = previews[index]
    await expect(preview).toBeVisible()
    await expect(preview).toBeEnabled()
    const visibleText = normalize(await preview.innerText())
    expect(visibleText, `Кнопка предпросмотра должна показывать короткое имя: «${visibleText}»`).toBe(kinds[index].visiblePreview)
    expect(visibleText, 'На кнопке предпросмотра не должно быть полного имени с тире').not.toContain('—')
    await expect(preview).toHaveAttribute('title', kinds[index].full)
    const lines = await textLines(preview)
    expect(lines.join(' '), `Текст кнопки предпросмотра «${kinds[index].full}» должен быть в одну строку: ${JSON.stringify(lines)}`).toBe(kinds[index].visiblePreview)
    expect(lines).toHaveLength(1)
    const previewInfo = await preview.evaluate((element) => { const rect = element.getBoundingClientRect(); return { left: rect.left, right: rect.right, height: rect.height, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth } })
    expect(previewInfo.scrollWidth, `Текст кнопки предпросмотра «${kinds[index].full}» не помещается`).toBeLessThanOrEqual(previewInfo.clientWidth + 1)
    expect(previewInfo.left).toBeGreaterThanOrEqual(0)
    expect(previewInfo.right).toBeLessThanOrEqual(375)
  }
  for (const preview of previews) await expect(preview).toHaveCount(1)
  // Общие ширины: на 320/768/1024/1440 скролла нет.
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expectNoOverflow(page, width, `Админпанель → МойСклад на ${width}`)
    await expect(page.getByRole('heading', { name: 'Группы и склады для остатков', exact: true })).toBeVisible()
  }
  demoErrorText(errors, '08+13')
})

// ── 09 · Составы, 10 · Сенсорные цели ───────────────────────────────────────
test('09+10 · на 375 состав подписан и статус после формата/источника; цели ≥44×44; мини-календарь на 320 без скролла', async ({ page }) => {
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await prepareDemo(page, ['Дрип Альфа'])
  await page.goto('/compositions')
  await expect(page.getByRole('heading', { name: 'Составы наборов', exact: true })).toBeVisible()
  const table = page.locator('.compositions-table')
  await expect(table).toBeVisible()
  await expect(table).toHaveAttribute('aria-label', 'Составы наборов')
  const row = table.locator('tbody tr').filter({ hasText: 'Восточная коллекция ×16' })
  await expect(row).toBeVisible()
  const labelVisibleCount = () => table.locator('.lot-cell-label').evaluateAll((nodes) => nodes.filter((node) => { const rect = node.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 }).length)
  // 1440: подписи скрыты, таблица как раньше.
  await expect.poll(labelVisibleCount, { message: 'На 1440 подписи .lot-cell-label должны быть скрыты' }).toBe(0)
  await expect(table.locator('thead')).toBeVisible()
  await expect(table.getByRole('columnheader', { name: 'Формат', exact: true })).toBeVisible()
  const row1440 = normalize(await row.innerText())
  expect(row1440, 'На 1440 таблица должна остаться таблицей без мобильных подписей').not.toMatch(/Формат|Источник|Состояние/)
  const cellTops1440 = await row.locator('th, td').evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top))
  for (const top of cellTops1440) expect(Math.abs(top - cellTops1440[0]), 'На 1440 ячейки строки должны быть на одной линии').toBeLessThanOrEqual(2)

  // 375: карточка состава с подписями в порядке DOM.
  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoOverflow(page, 375, 'Составы на 375')
  await expect.poll(labelVisibleCount, { message: 'На 375 подписи .lot-cell-label должны быть видимы' }).toBeGreaterThanOrEqual(3)
  const cells = await row.evaluate((element) => Array.from(element.children).map((child) => {
    const rect = child.getBoundingClientRect()
    const labels = Array.from(child.querySelectorAll<HTMLElement>('.lot-cell-label')).map((label) => {
      const labelRect = label.getBoundingClientRect()
      return { text: (label.textContent ?? '').trim(), visible: labelRect.width > 0 && labelRect.height > 0, top: labelRect.top }
    })
    return { tag: child.tagName, className: child.className, text: (child as HTMLElement).innerText.replace(/\s+/g, ' ').trim(), labels, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, scrollWidth: child.scrollWidth, clientWidth: child.clientWidth }
  }))
  expect(cells.map((cell) => cell.tag)).toEqual(['TH', 'TD', 'TD', 'TD', 'TD'])
  expect(cells.map((cell) => cell.className)).toEqual(['', 'stock-date', 'stock-destinations', 'stock-status', 'stock-action'])
  expect(cells[0].text).toBe('Восточная коллекция ×16')
  expect(cells[1].text, 'После названия идёт «Формат · ×16»').toMatch(/^Формат\s*(?:·\s*)?×16$/)
  expect(cells[2].text, 'Затем «Источник · Демо»').toMatch(/^Источник\s*(?:·\s*)?Демо$/)
  expect(cells[3].text, 'Затем «Состояние · Активен»').toMatch(/^Состояние\s*(?:·\s*)?Активен$/)
  expect(cells[4].text).toBe('Открыть')
  for (const [index, expected] of [[1, 'Формат'], [2, 'Источник'], [3, 'Состояние']] as const) {
    expect(cells[index].labels, `В ячейке ${expected} должна быть видимая подпись`).toEqual([expect.objectContaining({ text: expected, visible: true })])
    expect(cells[index].text, `Подпись «${expected}» должна идти перед значением`).toMatch(new RegExp(`^${expected}(?:\\s|$)`))
    expect(cells[index].scrollWidth, `Ячейка «${expected}» переполнена`).toBeLessThanOrEqual(cells[index].clientWidth + 1)
  }
  expect(cells[3].top, 'Статус должен быть ниже формата').toBeGreaterThanOrEqual(cells[1].bottom - 1)
  expect(cells[3].top, 'Статус должен быть ниже источника').toBeGreaterThanOrEqual(cells[2].bottom - 1)
  expect(cells[3].top, 'Статус не может быть выше формата/источника').toBeGreaterThan(cells[1].top)
  await expect(row.locator('.compositions-table, .stock-status').first()).toBeVisible()
  await expect.poll(async () => table.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), { message: 'Таблица составов шире карточки на 375' }).toBe(true)
  await row.getByRole('button', { name: 'Открыть состав Восточная коллекция ×16', exact: true }).click()
  const compositionDialog = page.getByRole('dialog', { name: 'Восточная коллекция ×16', exact: true })
  await expect(compositionDialog).toBeVisible()
  await expect(compositionDialog.getByRole('heading', { name: 'Ингредиенты и сток', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(compositionDialog).toHaveCount(0)

  // 10. Сенсорные цели на 375.
  await page.goto('/today')
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  await expectNoOverflow(page, 375, 'Сегодня на 375')
  const panelLinks = page.locator('.shift-panel-link')
  await expect(panelLinks).toHaveCount(3)
  const linkInfo = await panelLinks.evaluateAll((nodes) => nodes.map((node) => { const rect = node.getBoundingClientRect(); return { text: (node.textContent ?? '').replace(/\s+/g, ' ').trim(), width: rect.width, height: rect.height, left: rect.left, right: rect.right } }))
  expect(new Set(linkInfo.map((item) => item.text))).toEqual(new Set(['Производство дрипов', 'Сборка наборов', 'Календарь']))
  for (const item of linkInfo) {
    expect(item.width, `Заголовок панели «${item.text}» уже 44 px`).toBeGreaterThanOrEqual(44)
    expect(item.height, `Заголовок панели «${item.text}» ниже 44 px`).toBeGreaterThanOrEqual(44)
    expect(item.left).toBeGreaterThanOrEqual(0)
    expect(item.right).toBeLessThanOrEqual(375)
  }
  const miniDays = page.locator('.shift-overview-panel .shift-calendar-day')
  const miniInfo = await miniDays.evaluateAll((nodes) => nodes.map((node) => { const rect = node.getBoundingClientRect(); return { width: rect.width, height: rect.height, left: rect.left, right: rect.right } }))
  expect(miniInfo.length, 'В мини-календаре декабря 2026 должно быть 31 день').toBe(31)
  for (const [index, rect] of miniInfo.entries()) {
    expect(rect.width, `День мини-календаря ${index + 1} уже 44 px: ${rect.width.toFixed(1)}`).toBeGreaterThanOrEqual(44)
    expect(rect.height, `День мини-календаря ${index + 1} ниже 44 px: ${rect.height.toFixed(1)}`).toBeGreaterThanOrEqual(44)
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(375)
  }
  await page.goto('/inventory')
  await expect(page.getByRole('region', { name: 'Партии на стоке' })).toBeVisible()
  const stockLotLinks = page.locator('.lot-panel-header a')
  await expect(stockLotLinks).toHaveCount(4)
  for (let index = 0; index < 4; index++) {
    const open = stockLotLinks.nth(index)
    await expect(open).toBeVisible()
    await expect(open).toContainText('Открыть лот')
    const openBox = await box(open, `«Открыть лот» в карточке партии ${index + 1}`)
    expect(openBox.width, '«Открыть лот» в карточке партии уже 44 px').toBeGreaterThanOrEqual(44)
    expect(openBox.height, '«Открыть лот» в карточке партии ниже 44 px').toBeGreaterThanOrEqual(44)
  }
  await openProduction(page)
  const production = page.getByRole('dialog', { name: 'Производство дрипов' })
  await expect(production).toBeVisible()
  await production.getByRole('button', { name: 'Все задачи', exact: true }).click()
  const productionLotLinks = production.locator('.lot-panel-header a')
  await expect(productionLotLinks).toHaveCount(4)
  for (let index = 0; index < 4; index++) {
    const open = productionLotLinks.nth(index)
    await expect(open).toBeVisible()
    const openBox = await box(open, `«Открыть лот» в окне производства ${index + 1}`)
    expect(openBox.width, '«Открыть лот» в окне производства уже 44 px').toBeGreaterThanOrEqual(44)
    expect(openBox.height, '«Открыть лот» в окне производства ниже 44 px').toBeGreaterThanOrEqual(44)
  }
  await closeDialogs(page)
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Админпанель', exact: true })).toBeVisible()
  const purposeChips = page.locator('.purpose-edit-button')
  await expect(purposeChips).toHaveCount(9)
  const chipInfo = await purposeChips.evaluateAll((nodes) => nodes.map((node) => { const rect = node.getBoundingClientRect(); return { text: (node.textContent ?? '').trim(), width: rect.width, height: rect.height } }))
  for (const item of chipInfo) {
    expect(item.width, `Чип назначения «${item.text}» уже 44 px`).toBeGreaterThanOrEqual(44)
    expect(item.height, `Чип назначения «${item.text}» ниже 44 px`).toBeGreaterThanOrEqual(44)
  }
  // Мини-календарь на 320 не даёт горизонтального скролла.
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/today')
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  await expectNoOverflow(page, 320, 'Мини-календарь на 320')
  const mini320 = await page.locator('.shift-overview-panel:has(.shift-calendar-grid)').evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const grid = element.querySelector<HTMLElement>('.shift-calendar-grid')!.getBoundingClientRect()
    const days = Array.from(element.querySelectorAll('.shift-calendar-day')).map((day) => { const dayRect = day.getBoundingClientRect(); return { left: dayRect.left, right: dayRect.right } })
    return { panelLeft: rect.left, panelRight: rect.right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, gridLeft: grid.left, gridRight: grid.right, days }
  })
  expect(mini320.scrollWidth, 'Панель мини-календаря шире себя на 320').toBeLessThanOrEqual(mini320.clientWidth + 1)
  expect(mini320.gridLeft).toBeGreaterThanOrEqual(mini320.panelLeft - 1)
  expect(mini320.gridRight).toBeLessThanOrEqual(mini320.panelRight + 1)
  for (const day of mini320.days) {
    expect(day.left).toBeGreaterThanOrEqual(0)
    expect(day.right).toBeLessThanOrEqual(320)
  }
  demoErrorText(errors, '09+10')
})

// ── 11 · «Новый лот» без словаря: локальный и серверный режим ────────────────
test('11 · без словаря: локально «Новый лот» скрыт и объяснён, серверный режим ведёт в «Админпанель → МойСклад»; с товаром просит выбрать товар', async ({ page }) => {
  const errors = trackErrors(page)
  await page.clock.setFixedTime(FIXED_NOW)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/today')
  await unlockAdmin(page)
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Новый лот', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Новый лот', exact: true })).toHaveCount(0)
  const headerNotice = page.locator('main .notice').filter({ hasText: /словар/i }).first()
  await expect(headerNotice).toBeVisible()
  const headerText = normalize(await headerNotice.innerText())
  expect(headerText).toMatch(/локальн/i)
  expect(headerText).toMatch(/словар/i)
  expect(headerText).toMatch(/не загруж/i)
  expect(headerText).toMatch(/нельзя|не создать/i)
  expect(headerText).toMatch(/серверн/i)
  await page.getByRole('button', { name: 'Производство дрипов', exact: true }).click()
  const production = page.getByRole('dialog', { name: 'Производство дрипов' })
  await expect(production).toBeVisible()
  await expect(production.getByRole('heading', { name: 'Лотов с задачами пока нет', exact: true })).toBeVisible()
  await expect(production.getByRole('button', { name: 'Новый лот', exact: true })).toHaveCount(0)
  const emptyText = normalize(await production.locator('.empty-state').innerText())
  expect(emptyText).toMatch(/локальн/i)
  expect(emptyText).toMatch(/словар/i)
  expect(emptyText).toMatch(/не загруж/i)
  expect(emptyText).toMatch(/не создать|нельзя/i)
  expect(emptyText).toMatch(/серверн/i)
  await page.keyboard.press('Escape')
  await expect(production).toHaveCount(0)
  await page.goto('/today?production=1&new=1')
  let dialog = page.getByRole('dialog', { name: 'Новый лот' })
  await expect(dialog).toBeVisible()
  let noticeInfo = await expectNoticeAboveGrid(dialog)
  expect(noticeInfo.notice.text).toMatch(/словар/i)
  expect(noticeInfo.notice.text).toMatch(/локальн/i)
  expect(noticeInfo.notice.text).toMatch(/не загруж/i)
  expect(noticeInfo.notice.text).toMatch(/нельзя/i)
  expect(noticeInfo.notice.text).toMatch(/серверн/i)
  expect(noticeInfo.grid.columns, 'На 1440 сетка формы должна быть в 2 колонки').toBe(2)
  const dialogText = normalize(await dialog.innerText())
  expect(dialogText, 'В локальном режиме нельзя советовать несуществующую «Админпанель → МойСклад»').not.toMatch(/админпанел/i)
  await expect(dialog.locator('a[href*="/admin"]')).toHaveCount(0)
  let create = dialog.getByRole('button', { name: 'Создать лот и задачи', exact: true })
  const reason = await expectDescribedReason(page, create, /словар|локальн/i, 'Локальный режим без словаря')
  expect(reason).toMatch(/локальн|серверн/i)
  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoOverflow(page, 375, 'Новый лот без словаря на 375')
  await expectNoticeAboveGrid(dialog)
  await closeDialogs(page)

  // Серверный режим: пустой словарь → сообщение и ссылка в «Админпанель → МойСклад».
  const drip = makeProduct(1, 'Дрип Альфа', 'drips', 'Продукция/Дрипы')
  let snapshot = emptySnapshot({ ...DEFAULT_SETTINGS })
  await serveServerShell(page, ['/today', '/admin'])
  await page.route('**/api/repository/snapshot', (route) => route.fulfill({ json: snapshot }))
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/today?production=1&new=1')
  dialog = page.getByRole('dialog', { name: 'Новый лот' })
  await expect(dialog).toBeVisible()
  noticeInfo = await expectNoticeAboveGrid(dialog)
  expect(noticeInfo.notice.text).toMatch(/словар/i)
  const adminLink = dialog.getByRole('link', { name: 'Открыть МойСклад', exact: true }).first()
  await expect(adminLink).toBeVisible()
  await expect(adminLink).toHaveAttribute('href', '/admin?section=moysklad')
  create = dialog.getByRole('button', { name: 'Создать лот и задачи', exact: true })
  await expectDescribedReason(page, create, /словар|мойсклад|загрузите/i, 'Серверный режим без словаря')
  await page.setViewportSize({ width: 375, height: 812 })
  await expectNoOverflow(page, 375, 'Серверный «Новый лот» без словаря на 375')
  await expectNoticeAboveGrid(dialog)
  await adminLink.click()
  await expect(page).toHaveURL(/\/admin\?section=moysklad$/)
  await expect(page.getByRole('heading', { name: 'Админпанель', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Группы и склады для остатков', exact: true })).toBeVisible()

  // Серверный режим: словарь загружен, товар не выбран → кнопка disabled с причиной «Выберите товар…».
  snapshot = { ...snapshot, settings: { ...snapshot.settings, moySkladCatalog: { updatedAt: STAMP, products: [drip] } } }
  await page.goto('/today?production=1&new=1')
  dialog = page.getByRole('dialog', { name: 'Новый лот' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.notice')).toHaveCount(0)
  await expect(dialog.getByRole('combobox', { name: 'Товар МоегоСклада, поиск', exact: true })).toBeVisible()
  create = dialog.getByRole('button', { name: 'Создать лот и задачи', exact: true })
  await expect(create).toBeDisabled()
  await expect(create).toHaveAccessibleDescription('Выберите товар МоегоСклада, чтобы создать лот.')
  await expectDescribedReason(page, create, /Выберите товар/i, 'Словарь загружен, товар не выбран')
  await expectNoOverflow(page, 375, 'Серверный «Новый лот» с загруженным словарём на 375')
  await chooseCatalogProduct(dialog, 'Товар МоегоСклада', 'Дрип Альфа')
  await expect(create).toBeEnabled()
  await closeDialogs(page)
  demoErrorText(errors, '11')
})

// ── Общие критерии: скролл на 320–1440 и обе темы ───────────────────────────
test('общее · на 320/375/768/1024/1440 нет горизонтального скролла на затронутых маршрутах; обе темы без ошибок', async ({ page }) => {
  // 5 ширин × 7 маршрутов + обе темы на 7 маршрутах и диалогах: щедрый лимит,
  // чтобы на загруженной машине не ловить таймаут теста на последнем шаге.
  test.setTimeout(240_000)
  const errors = trackErrors(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await prepareDemo(page, ['Дрип Альфа'])
  const routes: Array<[string, string]> = [
    ['/today', 'Сегодня'], ['/inventory', 'Сток'], ['/compositions', 'Составы наборов'],
    ['/assembly', 'Сборка'], ['/reports', 'Отчёты'], ['/admin', 'Админпанель'], ['/admin?section=journal', 'Админпанель'],
  ]
  for (const width of [320, 375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width <= 375 ? 812 : 900 })
    for (const [path, heading] of routes) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible()
      await expectNoOverflow(page, width, `${path} на ${width}`)
    }
  }

  // Обе темы на 375: ключевые экраны и диалоги, переключение кнопкой.
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/today')
  for (const theme of ['light', 'dark'] as const) {
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Включить тёмную тему', exact: true }).click()
      await expect(page.locator('html')).toHaveClass('dark')
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
    }
    for (const [path, heading] of routes) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible()
      await expectNoOverflow(page, 375, `${path} в теме ${theme}`)
    }
    await page.goto('/today?production=1&new=1')
    const lotDialog = page.getByRole('dialog', { name: 'Новый лот' })
    await expect(lotDialog).toBeVisible()
    await expect(lotDialog.getByRole('heading', { name: 'Дробление по назначениям', exact: true })).toBeVisible()
    await expectNoOverflow(page, 375, `Новый лот в теме ${theme}`)
    await closeDialogs(page)
    await page.goto('/today?calendar=2026-12-21')
    const calendar = page.getByRole('dialog', { name: 'Календарь' })
    await expect(calendar).toBeVisible()
    await expect(calendar.locator('.shift-calendar-full .shift-calendar-day').first()).toBeVisible()
    await expectNoOverflow(page, 375, `Календарь в теме ${theme}`)
    await closeDialogs(page)
  }
  await page.getByRole('button', { name: 'Включить светлую тему', exact: true }).click()
  await expect(page.locator('html')).not.toHaveClass('dark')
  demoErrorText(errors, 'общее')
})

test('Очередь и журнал · роль, форматы и доступ к скрытым разделам на телефоне', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 850 })
  await prepareDemo(page)
  await expect(page.getByText('На сегодня заданий нет', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Ещё', exact: true }).click()
  await page.getByRole('button', { name: 'Админпанель', exact: true }).click()
  const names = page.getByLabel('Название формата', { exact: true })
  await expect(names).toHaveCount(4)
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 850 })
    await page.evaluate(() => document.fonts.ready)
    expect(await page.locator('.role-status').evaluate(node => node.clientHeight)).toBeLessThanOrEqual(32)
    expect(await names.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1))).toBe(true)
    await expectNoOverflow(page, width, 'Настройки')
  }
  const picker = page.getByRole('combobox', { name: 'Все вкладки · Раздел админпанели' })
  await picker.selectOption({ label: 'Журнал' })
  await expect(page.getByRole('button', { name: 'Журнал', exact: true })).toBeFocused()
  await page.getByRole('button', { name: 'К поиску по журналу' }).click()
  await expect(page.getByRole('searchbox', { name: 'Поиск по журналу' })).toBeFocused()
  await page.getByRole('link', { name: 'Сток', exact: true }).click()
  await expect(page.locator('.stock-pool-numbers dd').first()).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: 'Фильтры', exact: true }).click()
  await page.getByLabel('С резервом', { exact: true }).check()
  await expect(page.getByRole('button', { name: 'Фильтры · 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click()
  await expect(page.locator('.stock-pool')).toHaveCount(4)
})
