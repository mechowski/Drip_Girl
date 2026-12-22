#!/usr/bin/env node
// Подготовка единственного набора тестовых данных для «Было — стало».
//
// Всё делается через интерфейс локального режима в persistent-профиле
// /tmp/drip-shots-profile (origin http://127.0.0.1:4174):
//   1. Вход администратора (в локальном режиме — беспарольный).
//   2. Админпанель → «Заполнить тестовыми данными» (4 демо-лота со стоком,
//      2 сотрудника, состав «Восточная коллекция ×16»).
//   3. Сборка → План: «Восточная коллекция ×16», 2 набора → «Сформировать план»
//      → «Подтвердить резерв». Остаётся одно подтверждённое задание без отчётов.
//   4. Сборка → План: ещё 1 набор → «Сформировать план» — остаётся черновик
//      для кадра «Сборка → План» (подтверждённое задание не трогаем).
//   5. Админпанель → Резервные копии → «Экспорт JSON» → data/backup-before.json.
//
// Скрипт идемпотентен: уже подготовленные шаги пропускаются, дубли не создаются.
// Запуск: node audit/2026-12-22-bylo-stalo/scripts/prepare-data.mjs
import path from 'node:path'
import fs from 'node:fs/promises'
import {
  launchProfile,
  openScenarioPage,
  gotoApp,
  ensureAdmin,
  dismissToasts,
  settle,
  DATA_DIR,
  BASE_URL,
  PROFILE_DIR,
  readJson,
  writeJson,
  readState,
  stateCounts,
} from './lib.mjs'

const log = (...args) => console.log('[prepare]', ...args)
const DEMO_COMPOSITION = 'Восточная коллекция ×16'

async function waitForState(page, predicate, timeout = 20000) {
  const started = Date.now()
  let state = null
  while (Date.now() - started < timeout) {
    state = await readState(page)
    if (state && predicate(state)) return state
    await page.waitForTimeout(250)
  }
  throw new Error('Состояние IndexedDB не достигнуто за отведённое время')
}

function planSummary(state) {
  return {
    plans: state.assemblyPlans.map((item) => ({ id: item.id, status: item.status, date: item.date })),
    tasks: state.assemblyTasks.map((item) => ({
      id: item.id, planId: item.planId, name: item.name, status: item.status,
      plannedQuantity: item.plannedQuantity, completedQuantity: item.completedQuantity,
      productionDate: item.productionDate, comment: item.comment ?? null,
    })),
    reports: state.assemblyReports.length,
  }
}

async function clickSidebarLink(page, name) {
  await page.getByRole('navigation', { name: 'Производственная навигация' }).getByRole('link', { name, exact: true }).click()
  await page.getByRole('heading', { level: 1, name }).waitFor()
  await settle(page, { toasts: false, delay: 150 })
}

async function confirmReserveFlow(page) {
  const confirm = page.getByRole('button', { name: /^(Подтвердить резерв|Согласовать резерв под выпуск)$/ }).first()
  await confirm.waitFor()
  await confirm.click()
  await page.waitForTimeout(700)
  const dialog = page.locator('[role="dialog"]')
  if (await dialog.count()) {
    log('открылось окно подтверждения:', (await dialog.innerText()).replace(/\s+/g, ' ').slice(0, 220))
    const dialogConfirm = dialog.getByRole('button', { name: /^(Подтвердить|Согласовать)/ }).last()
    await dialogConfirm.click()
  }
  await page.locator('[data-sonner-toast]').filter({ hasText: 'Резерв подтверждён' }).waitFor({ timeout: 15000 })
  log('резерв подтверждён')
}

const context = await launchProfile()
const { page, errors } = await openScenarioPage(context, 'desktop')
try {
  await gotoApp(page, '/today')
  await ensureAdmin(page)
  log('администратор в локальном режиме активен')

  // --- Шаг 1. Демонстрационные данные через админпанель --------------------
  await page.getByRole('link', { name: 'Админпанель' }).click()
  await page.getByRole('heading', { level: 1, name: 'Админпанель' }).waitFor()
  await settle(page, { toasts: false, delay: 150 })

  let state = await readState(page)
  if (!state) throw new Error('IndexedDB приложения не найдена')
  log('до заполнения:', JSON.stringify(stateCounts(state)))

  let demoLots = state.lots.filter((item) => item.isDemo)
  if (demoLots.length === 0) {
    await page.getByRole('button', { name: 'Заполнить тестовыми данными' }).click()
    await page.locator('[data-sonner-toast]').filter({ hasText: 'Демонстрационные лоты, сток и состав добавлены' }).waitFor({ timeout: 20000 })
    state = await waitForState(page, (current) => current.lots.filter((item) => item.isDemo).length === 4)
    log('демо-данные добавлены:', JSON.stringify(stateCounts(state)))
    await dismissToasts(page)
  } else if (demoLots.length === 4) {
    log('демо-данные уже есть — пропускаю заполнение')
  } else {
    throw new Error(`Неожиданное число демо-лотов: ${demoLots.length}. Нужен чистый профиль или ручная проверка.`)
  }

  const demoComposition = state.importedCompositions.find((item) => item.name === DEMO_COMPOSITION)
  if (!demoComposition) throw new Error(`Не найден состав «${DEMO_COMPOSITION}»`)
  log('состав:', demoComposition.name, '| kind:', demoComposition.kind, '| позиций:', demoComposition.items.length)

  // --- Шаг 2. Сборка → План → подтверждение (2 набора) --------------------
  await clickSidebarLink(page, 'Сборка')
  await page.getByRole('button', { name: 'План', exact: true }).click()
  await page.getByRole('heading', { name: 'Доступные составы' }).waitFor()
  await settle(page, { toasts: false, delay: 150 })

  state = await readState(page)
  let confirmedTasks = state.assemblyTasks.filter((item) => item.status === 'confirmed')
  log('сборка до плана:', JSON.stringify(planSummary(state)))

  if (confirmedTasks.length === 0) {
    // Если остался черновик с 2 наборами (прерванный запуск) — подтверждаем его.
    const draftPlan = state.assemblyPlans.find((item) => item.status === 'draft')
    const draftTasks = draftPlan ? state.assemblyTasks.filter((item) => item.planId === draftPlan.id && item.status === 'pending') : []
    if (draftPlan && draftTasks.length === 1 && draftTasks[0].plannedQuantity === 2) {
      log('найден черновик на 2 набора — подтверждаю его')
      await confirmReserveFlow(page)
    } else {
      if (draftPlan) throw new Error('Найден неожиданный черновик плана — нужна ручная проверка перед продолжением')
      const quantity = page.locator(`input[aria-label="Количество ${DEMO_COMPOSITION}"]`)
      await quantity.waitFor()
      await quantity.fill('2')
      await page.getByRole('button', { name: 'В план', exact: true }).click()
      await page.getByRole('heading', { name: 'Дневной план' }).waitFor()
      await page.getByRole('button', { name: 'Сформировать план', exact: true }).click()
      await page.getByRole('heading', { name: /^План на / }).waitFor()
      log('план на 2 набора сформирован (черновик)')
      await confirmReserveFlow(page)
    }
    state = await waitForState(page, (current) => current.assemblyTasks.some((item) => item.status === 'confirmed'))
    confirmedTasks = state.assemblyTasks.filter((item) => item.status === 'confirmed')
    await dismissToasts(page)
  } else {
    log('подтверждённое задание уже есть — пропускаю подтверждение плана')
  }
  if (confirmedTasks.length !== 1) throw new Error(`Ожидалось ровно одно подтверждённое задание, а их ${confirmedTasks.length}`)
  log('подтверждённое задание:', JSON.stringify(confirmedTasks[0].name), '|', confirmedTasks[0].plannedQuantity, 'наб.')

  // --- Шаг 3. Черновик плана на 1 набор (для кадра «Сборка → План») -------
  state = await readState(page)
  const draftBefore = state.assemblyPlans.filter((item) => item.status === 'draft')
  if (draftBefore.length === 0) {
    await page.getByRole('button', { name: 'План', exact: true }).click()
    await page.getByRole('heading', { name: 'Доступные составы' }).waitFor()
    await settle(page, { toasts: false, delay: 150 })
    const quantity = page.locator(`input[aria-label="Количество ${DEMO_COMPOSITION}"]`)
    await quantity.waitFor()
    await quantity.fill('1')
    await page.getByRole('button', { name: 'В план', exact: true }).click()
    await page.getByRole('heading', { name: 'Дневной план' }).waitFor()
    await page.getByRole('button', { name: 'Сформировать план', exact: true }).click()
    await page.getByRole('heading', { name: /^План на / }).waitFor()
    await page.locator('[data-sonner-toast]').filter({ hasText: 'Черновик дневного плана сохранён' }).waitFor({ timeout: 15000 }).catch(() => {})
    state = await waitForState(page, (current) => current.assemblyPlans.some((item) => item.status === 'draft'))
    log('черновик плана на 1 набор создан')
    await dismissToasts(page)
  } else {
    log('черновик плана уже есть — пропускаю создание')
  }

  state = await readState(page)
  log('сборка после подготовки:', JSON.stringify(planSummary(state), null, 2))

  // --- Шаг 4. Экспорт JSON через админпанель ------------------------------
  await page.getByRole('link', { name: 'Админпанель' }).click()
  await page.getByRole('heading', { level: 1, name: 'Админпанель' }).waitFor()
  await page.getByRole('button', { name: 'Резервные копии', exact: true }).click()
  await page.getByRole('heading', { name: 'Резервная копия' }).waitFor()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByRole('button', { name: 'Экспорт JSON', exact: true }).click(),
  ])
  const backupPath = path.join(DATA_DIR, 'backup-before.json')
  await fs.mkdir(DATA_DIR, { recursive: true })
  await download.saveAs(backupPath)
  log('резервная копия сохранена:', backupPath)
  await dismissToasts(page)

  const backup = await readJson(backupPath)
  const data = backup.data
  const confirmed = data.assemblyTasks.filter((item) => item.status === 'confirmed')
  const pending = data.assemblyTasks.filter((item) => item.status === 'pending')
  const draftPlans = data.assemblyPlans.filter((item) => item.status === 'draft')
  const activeReservations = data.reservations.filter((item) => item.status === 'active')

  const summary = {
    preparedAt: new Date().toISOString(),
    origin: BASE_URL,
    profile: PROFILE_DIR,
    sourceBuild: '/tmp/drip-baseline-dist',
    backupFile: 'data/backup-before.json',
    backupExportedAt: backup.exportedAt,
    schemaVersion: backup.schemaVersion,
    counts: Object.fromEntries(Object.entries(data).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, value.length])),
    demo: {
      lots: data.lots.filter((item) => item.isDemo).map((item) => ({ id: item.id, name: `${item.country} / ${item.name}`, roastDate: item.roastDate, weightKg: item.weightKg })),
      employees: data.employees.map((item) => ({ id: item.id, name: `${item.lastName} ${item.firstName}`, active: item.active })),
      composition: data.importedCompositions.filter((item) => item.isDemo).map((item) => ({
        id: item.id, name: item.name, kind: item.kind, enabled: item.enabled, isDemo: item.isDemo,
        items: item.items.map((row) => `${row.country} / ${row.coffeeName} ×${row.quantityPerSet}`),
      })),
      inventory: data.inventory.map((item) => ({ id: item.id, country: item.country, coffeeName: item.coffeeName, purpose: item.purpose, quantity: item.quantity, reserved: item.reserved })),
    },
    assembly: {
      confirmedTasks: confirmed.map((item) => ({ id: item.id, planId: item.planId, name: item.name, plannedQuantity: item.plannedQuantity, completedQuantity: item.completedQuantity, productionDate: item.productionDate, status: item.status, comment: item.comment ?? null })),
      pendingTasks: pending.map((item) => ({ id: item.id, planId: item.planId, name: item.name, plannedQuantity: item.plannedQuantity, completedQuantity: item.completedQuantity, productionDate: item.productionDate, status: item.status })),
      draftPlans: draftPlans.map((item) => ({ id: item.id, date: item.date, status: item.status })),
      activeReservations: activeReservations.length,
      assemblyReports: data.assemblyReports.length,
    },
    expected: {
      demoLots: 4,
      demoEmployees: 2,
      importedDemoCompositions: 1,
      confirmedTasksWithoutReports: 1,
      draftPlans: 1,
      reports: 0,
    },
    notes: [
      'Все данные — тестовые, созданы в локальном режиме (IndexedDB) через интерфейс.',
      'Одно подтверждённое задание «Восточная коллекция ×16» на 2 набора без отчётов.',
      'Один черновик плана «Восточная коллекция ×16» на 1 набор — для кадра «Сборка → План».',
      'Демо-лоты уже прошли производственные операции (выпуск и сток), поэтому форма «Редактировать лот» показывает только комментарий и привязку.',
      'Профиль /tmp/drip-shots-profile нельзя удалять: в нём данные для «После».',
    ],
  }
  await writeJson(path.join(DATA_DIR, 'test-data.json'), summary)
  log('сводка записана:', path.join(DATA_DIR, 'test-data.json'))
  log('ошибки консоли:', errors.length ? errors : 'нет')

  if (errors.length) throw new Error(`Ошибки консоли при подготовке данных: ${errors.join(' | ')}`)
  log('ГОТОВО')
} finally {
  await context.close()
}
