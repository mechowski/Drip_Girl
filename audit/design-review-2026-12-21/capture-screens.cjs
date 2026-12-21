const { chromium } = require('../../app/node_modules/@playwright/test')
const path = require('node:path')

const base = 'http://127.0.0.1:3000'
const root = path.resolve(__dirname, '../..')
const out = (name) => path.join(__dirname, `${name}.png`)

async function settle(page) {
  await page.waitForLoadState('networkidle')
  await page.locator('main h1').first().waitFor({ state: 'visible' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(350)
}

async function capture(page, route, name, fullPage = true) {
  await page.goto(`${base}${route}`, { waitUntil: 'networkidle' })
  await settle(page)
  const title = await page.locator('main h1').first().innerText()
  const dims = await page.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth }))
  console.log(name, JSON.stringify({ route, title, ...dims }))
  await page.screenshot({ path: out(name), fullPage })
}

async function setTheme(page, theme) {
  const hasDark = await page.locator('html.dark').count()
  if ((theme === 'dark') !== Boolean(hasDark)) {
    const label = theme === 'dark' ? 'Включить тёмную тему' : 'Включить светлую тему'
    await page.getByRole('button', { name: label, exact: true }).click()
    await page.waitForFunction((dark) => document.documentElement.classList.contains('dark') === dark, theme === 'dark')
    await page.waitForTimeout(150)
  }
}

async function seed(page) {
  await page.goto(`${base}/today`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: 'Сегодня', level: 1 }).waitFor()
  await page.getByRole('button', { name: 'Войти как администратор', exact: true }).click()
  await page.getByRole('button', { name: 'Вернуться к оператору', exact: true }).waitFor()
  await page.goto(`${base}/admin`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: 'Админпанель', level: 1 }).waitFor()
  await page.getByRole('button', { name: 'Заполнить тестовыми данными' }).click()
  await page.getByText('Демонстрационные лоты, сток и состав добавлены').waitFor()
  await page.waitForTimeout(400)
}

async function openDialog(page, route, buttonName, name, fullPage = false) {
  await page.goto(`${base}${route}`, { waitUntil: 'networkidle' })
  await settle(page)
  const enter = page.getByRole('button', { name: 'Войти как администратор', exact: true })
  if (await enter.count()) {
    await enter.click()
    await page.getByRole('button', { name: 'Вернуться к оператору', exact: true }).waitFor()
  }
  await page.getByRole('button', { name: buttonName, exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await page.waitForTimeout(250)
  await page.screenshot({ path: out(name), fullPage })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
}

;(async () => {
  const browser = await chromium.launch({ headless: true })
  const errors = []
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Moscow' })
  const page = await desktop.newPage()
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`[console] ${message.text()}`) })
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`))
  page.on('response', (response) => { if (response.status() >= 400) errors.push(`[http ${response.status()}] ${response.url()}`) })

  await page.goto(`${base}/today`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: 'Сегодня', level: 1 }).waitFor()
  await page.screenshot({ path: out('01-today-empty-1440'), fullPage: true })

  await seed(page)
  await page.getByRole('button', { name: 'Заполнить тестовыми данными' }).waitFor()
  await page.getByRole('button', { name: 'Вернуться к оператору', exact: true }).click()
  await page.waitForTimeout(250)
  await page.getByRole('button', { name: 'Войти как администратор', exact: true }).waitFor()

  await setTheme(page, 'light')
  for (const [route, name] of [
    ['/today', '02-today-1440-light'],
    ['/', '03-lots-1440-light'],
    ['/production', '04-production-1440-light'],
    ['/inventory', '05-inventory-1440-light'],
    ['/compositions', '06-compositions-1440-light'],
    ['/assembly', '07-assembly-1440-light'],
    ['/calendar', '08-calendar-1440-light'],
    ['/reports', '09-reports-1440-light'],
  ]) await capture(page, route, name)

  await setTheme(page, 'dark')
  for (const [route, name] of [
    ['/today', '10-today-1440-dark'],
    ['/inventory', '11-inventory-1440-dark'],
  ]) await capture(page, route, name)

  await setTheme(page, 'light')
  await openDialog(page, '/', 'Новый лот', '12-new-lot-dialog-1440')
  await capture(page, '/admin', '23-admin-1440-light')
  await capture(page, '/employees', '24-employees-1440-light')

  const state = '/tmp/drip-design-review-state.json'
  await desktop.storageState({ path: state, indexedDB: true })
  await desktop.close()

  const mobile = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'ru-RU', timezoneId: 'Europe/Moscow', hasTouch: true, isMobile: true, storageState: state })
  const m = await mobile.newPage()
  m.on('console', (message) => { if (message.type() === 'error') errors.push(`[console] ${message.text()}`) })
  m.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`))
  m.on('response', (response) => { if (response.status() >= 400) errors.push(`[http ${response.status()}] ${response.url()}`) })

  await setTheme(m, 'light')
  for (const [route, name] of [
    ['/today', '13-today-375-light'],
    ['/inventory', '14-inventory-375-light'],
    ['/compositions', '15-compositions-375-light'],
    ['/assembly', '16-assembly-375-light'],
    ['/', '17-lots-375-light'],
  ]) {
    await capture(m, route, name)
    await m.screenshot({ path: out(`${name}-viewport`), fullPage: false })
  }

  await m.goto(`${base}/inventory`, { waitUntil: 'networkidle' })
  await settle(m)
  await m.evaluate(() => window.scrollTo(0, 600))
  await m.waitForTimeout(200)
  await m.screenshot({ path: out('14-inventory-375-detail'), fullPage: false })

  await setTheme(m, 'dark')
  await capture(m, '/today', '18-today-375-dark')
  await setTheme(m, 'light')
  await openDialog(m, '/', 'Новый лот', '19-new-lot-dialog-375')

  await m.goto(`${base}/today`, { waitUntil: 'networkidle' })
  await settle(m)
  await m.getByRole('button', { name: 'Ещё', exact: true }).click()
  await m.getByRole('dialog', { name: 'Все разделы' }).waitFor()
  await m.waitForTimeout(250)
  await m.screenshot({ path: out('20-mobile-menu-375'), fullPage: false })
  await m.keyboard.press('Escape')
  await mobile.close()

  const system = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' })
  const s = await system.newPage()
  await s.goto(`file://${root}/concepts/design-system.html`, { waitUntil: 'networkidle' })
  await s.evaluate(() => document.fonts.ready)
  await s.waitForTimeout(350)
  await s.screenshot({ path: out('21-concept-system-1440'), fullPage: true })
  await s.evaluate(() => window.scrollTo(0, 0))
  await s.screenshot({ path: out('21-concept-system-1440-viewport'), fullPage: false })
  await s.setViewportSize({ width: 375, height: 812 })
  await s.waitForTimeout(250)
  await s.screenshot({ path: out('22-concept-system-375'), fullPage: true })
  await system.close()

  await browser.close()
  console.log('errors:', JSON.stringify(errors, null, 2))
})().catch((error) => { console.error(error); process.exit(1) })
