// Общие помощники для скриншотов «Было — стало» (Playwright, Node 24 ESM).
// Один persistent-профиль Chromium вне репозитория: /tmp/drip-shots-profile.
// Origin фиксирован: http://127.0.0.1:4174 (preview копии исходной сборки).
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../app/package.json'))
export const { chromium } = require('playwright')

export const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = path.resolve(SCRIPTS_DIR, '..')
export const BASE_URL = process.env.DRIP_BASE_URL ?? 'http://127.0.0.1:4174'
export const PROFILE_DIR = process.env.DRIP_PROFILE_DIR ?? '/tmp/drip-shots-profile'
export const BEFORE_DIR = path.join(ROOT_DIR, 'before')
export const AFTER_DIR = path.join(ROOT_DIR, 'after')
export const DATA_DIR = path.join(ROOT_DIR, 'data')

export const VIEWPORTS = {
  desktop: { width: 1440, height: 1000 },
  mobile: { width: 375, height: 812 },
}

export const PROFILE_VIEWPORT = { width: 1440, height: 1000 }

/** Открывает один persistent-профиль Chromium. Порт и origin не менять. */
export async function launchProfile() {
  await fs.mkdir(PROFILE_DIR, { recursive: true })
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: true,
    viewport: PROFILE_VIEWPORT,
    deviceScaleFactor: 1,
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    acceptDownloads: true,
  })
  context.setDefaultTimeout(20000)
  // Закрываем стартовую about:blank: каждый сценарий откроет свою вкладку.
  for (const page of context.pages()) await page.close().catch(() => {})
  return context
}

/** Новая вкладка под сценарий. sessionStorage (локальный админ) у вкладки свой. */
export async function openScenarioPage(context, viewport = 'desktop') {
  const page = await context.newPage()
  await page.setViewportSize(VIEWPORTS[viewport] ?? viewport)
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`)
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return { page, errors }
}

/** Переход по адресу приложения и ожидание загрузки страницы (h1 + шрифты). */
export async function gotoApp(page, pathname = '/') {
  await page.goto(new URL(pathname, BASE_URL).toString(), { waitUntil: 'domcontentloaded' })
  await page.locator('#main-content h1').first().waitFor()
  await waitForFonts(page)
}

export async function waitForFonts(page) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  await page.waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 10000 }).catch(() => {})
}

export async function waitForAnimations(page, timeout = 3000) {
  await page
    .waitForFunction(
      () => document.getAnimations().every((animation) => ['finished', 'idle', 'paused'].includes(animation.playState)),
      null,
      { timeout },
    )
    .catch(() => {})
}

/** Закрывает тосты (или дожидается их исчезновения). */
export async function dismissToasts(page, timeout = 9000) {
  const selector = '[data-sonner-toast]'
  if ((await page.locator(selector).count()) === 0) return
  const closeButtons = page.locator(`${selector} [data-close-button]`)
  const count = await closeButtons.count()
  for (let index = count - 1; index >= 0; index -= 1) {
    await closeButtons.nth(index).click({ timeout: 1000 }).catch(() => {})
  }
  await page
    .waitForFunction((sel) => document.querySelectorAll(sel).length === 0, selector, { timeout })
    .catch(() => {})
}

/**
 * Дожидается шрифтов, завершения анимаций и исчезновения тостов.
 * После этого кадр стабилен.
 */
export async function settle(page, { toasts = true, delay = 300 } = {}) {
  await waitForFonts(page)
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))),
  )
  await waitForAnimations(page)
  if (toasts) await dismissToasts(page)
  await page.waitForTimeout(delay)
}

/** В локальном режиме вход администратора беспарольный. */
export async function ensureAdmin(page) {
  const toggle = page.locator('.topbar-role .role-toggle')
  await toggle.waitFor()
  if ((await toggle.innerText()).includes('Войти как администратор')) {
    await toggle.click()
    await page
      .waitForFunction(() => document.querySelector('.topbar-role .role-toggle')?.textContent?.includes('Вернуться к оператору'))
      .catch(() => {})
    await page.locator('.role-status').filter({ hasText: 'Администратор' }).waitFor().catch(() => {})
  }
}

export async function currentTheme(page) {
  return page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'))
}

/** Переключает тему кнопкой в шапке и ждёт сохранения настройки в состоянии приложения. */
export async function ensureTheme(page, theme) {
  if ((await currentTheme(page)) === theme) return
  const label = theme === 'dark' ? 'Включить тёмную тему' : 'Включить светлую тему'
  const button = page.getByRole('button', { name: label })
  await button.waitFor()
  await button.click()
  await page.waitForFunction(
    (next) => document.documentElement.classList.contains('dark') === (next === 'dark'),
    theme,
  )
  // После сохранения настройки aria-label меняется на противоположную тему.
  await page
    .getByRole('button', { name: theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему' })
    .waitFor()
  await page.waitForTimeout(350)
}

/** Снимок вьюпорта ровно 1440×1000 или 375×812 (не fullPage). */
export async function screenshot(page, filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await page.screenshot({ path: filePath, fullPage: false, animations: 'disabled', caret: 'hide' })
  return filePath
}

/** Прокручивает так, чтобы элемент был виден целиком (с учётом липкой шапки/нижнего меню). */
export async function scrollIntoView(page, locator, { block = 'center', offset = 0 } = {}) {
  await locator.evaluate((element, args) => {
    element.scrollIntoView({ block: args.block, inline: 'nearest' })
    if (args.offset) window.scrollBy(0, args.offset)
  }, { block, offset })
  await page.waitForTimeout(350)
}

/** Прокрутка к абсолютной позиции по вертикали. */
export async function scrollToY(page, y) {
  await page.evaluate((top) => window.scrollTo(0, top), y)
  await page.waitForTimeout(300)
}

/** Прокручивает страницу так, чтобы верх элемента оказался на высоте top от верха окна. */
export async function scrollElementToTop(page, locator, top = 120) {
  const y = await locator.evaluate((element, targetTop) => element.getBoundingClientRect().top + window.scrollY - targetTop, top)
  await page.evaluate((value) => window.scrollTo(0, value), Math.max(0, y))
  await page.waitForTimeout(300)
}

/** Прокручивает страницу так, чтобы нижний край элемента оказался на высоте bottomY. */
export async function scrollElementBottomToY(page, locator, bottomY = 990) {
  const y = await locator.evaluate((element, targetBottom) => element.getBoundingClientRect().bottom + window.scrollY - targetBottom, bottomY)
  await page.evaluate((value) => window.scrollTo(0, Math.max(0, value)), Math.max(0, y))
  await page.waitForTimeout(300)
}

export async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'))
}

export async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

/**
 * Чтение IndexedDB приложения (только чтение) — для проверок состояния тестовых
 * данных. Ничего не создаёт и не меняет: если базы ещё нет, возвращает null.
 */
export async function readState(page) {
  return page.evaluate(async () => {
    if (!indexedDB.databases) return null
    const databases = await indexedDB.databases()
    if (!databases.some((item) => item.name === 'drip-girl-production')) return null
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('drip-girl-production')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tables = [
      'lots', 'allocations', 'productionTasks', 'productionEntries', 'inventory',
      'inventoryTransactions', 'reservations', 'expectedReservations', 'aliases',
      'importedCompositions', 'manualCompositions', 'assemblyPlans', 'assemblyTasks',
      'assemblyReports', 'employees', 'productionDays', 'warnings', 'auditEvents', 'settings',
    ]
    const result = {}
    for (const name of tables) {
      if (!db.objectStoreNames.contains(name)) continue
      result[name] = await new Promise((resolve, reject) => {
        const request = db.transaction(name).objectStore(name).getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    db.close()
    return result
  })
}

export function stateCounts(state) {
  return {
    lots: state.lots.length,
    demoLots: state.lots.filter((item) => item.isDemo).length,
    employees: state.employees.length,
    importedCompositions: state.importedCompositions.length,
    inventory: state.inventory.length,
    assemblyPlans: state.assemblyPlans.length,
    assemblyTasks: state.assemblyTasks.length,
    assemblyReports: state.assemblyReports.length,
    reservations: state.reservations.filter((item) => item.status === 'active').length,
  }
}

/**
 * Проверяет, что в профиле лежит подготовленный набор данных (после подготовки
 * он не должен пересеиваться). Используется в режиме after и при съёмке before.
 */
export function assertPreparedData(state) {
  if (!state) {
    throw new Error(
      `В профиле ${PROFILE_DIR} нет IndexedDB приложения. Сначала подготовьте данные: node scripts/prepare-data.mjs`,
    )
  }
  const demoLots = state.lots.filter((item) => item.isDemo).length
  const confirmed = state.assemblyTasks.filter((item) => item.status === 'confirmed').length
  const drafts = state.assemblyPlans.filter((item) => item.status === 'draft').length
  const problems = []
  if (demoLots < 4) problems.push(`демо-лотов ${demoLots}, ожидалось 4`)
  if (state.employees.length < 2) problems.push(`сотрудников ${state.employees.length}, ожидалось 2`)
  if (confirmed < 1) problems.push('нет подтверждённого задания сборки')
  if (drafts < 1) problems.push('нет черновика плана сборки')
  if (problems.length) {
    throw new Error(
      `Тестовые данные в профиле ${PROFILE_DIR} неполные: ${problems.join('; ')}. ` +
        'Сначала выполните node scripts/prepare-data.mjs (только этап «Было»).',
    )
  }
  return { demoLots, confirmed, drafts }
}
