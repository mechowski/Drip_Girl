#!/usr/bin/env node
// Съёмка сценариев «Было — стало» в одном persistent-профиле.
//
//   node scripts/capture.mjs --mode before                 # все сценарии «Было»
//   node scripts/capture.mjs --mode before --only s01-today-desktop,s04-lots-desktop
//   node scripts/capture.mjs --mode after                  # «После» (тот же профиль!)
//   node scripts/capture.mjs --list                        # список id
//
// Важно:
//   • данные НЕ создаются и НЕ пересеиваются — берутся из профиля
//     /tmp/drip-shots-profile (origin http://127.0.0.1:4174);
//   • перед съёмкой проверяется, что подготовленный набор данных на месте;
//   • в конце светлая тема возвращается и проверяется после перезагрузки;
//   • scenarios.json пересобирается из scripts/scenarios.mjs.
import path from 'node:path'
import fs from 'node:fs/promises'
import {
  launchProfile,
  openScenarioPage,
  gotoApp,
  ensureAdmin,
  ensureTheme,
  settle,
  currentTheme,
  readState,
  assertPreparedData,
  stateCounts,
  BEFORE_DIR,
  AFTER_DIR,
  DATA_DIR,
  PROFILE_DIR,
  BASE_URL,
  VIEWPORTS,
  writeJson,
} from './lib.mjs'
import { scenarios, buildManifest } from './scenarios.mjs'

const HELP = `Использование:
  node scripts/capture.mjs --mode before|after [--only id1,id2] [--list] [--no-manifest]

  --mode before|after  куда снимать (before/ или after/); по умолчанию before
  --only id1,id2       только указанные сценарии (id из scenarios.json)
  --list               показать сценарии и выйти
  --no-manifest        не перезаписывать scenarios.json
  --help               эта справка

Данные заранее готовит scripts/prepare-data.mjs (только один раз, для «Было»).
Режим after не сеет данные: он открывает те же экраны в том же профиле.`

function parseArgs(argv) {
  const args = { mode: 'before', only: [], list: false, manifest: true, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--list') args.list = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else if (arg === '--no-manifest') args.manifest = false
    else if (arg === '--mode') args.mode = argv[++index]
    else if (arg.startsWith('--mode=')) args.mode = arg.slice('--mode='.length)
    else if (arg === '--only') args.only.push(...String(argv[++index] ?? '').split(','))
    else if (arg.startsWith('--only=')) args.only.push(...arg.slice('--only='.length).split(','))
    else throw new Error(`Неизвестный аргумент: ${arg}`)
  }
  args.only = args.only.map((id) => id.trim()).filter(Boolean)
  return args
}

function handlerFor(scenario, mode) {
  if (mode === 'before') return scenario.run
  // runAfter не задан — используем тот же сценарий; null — в «После» переосмыслить.
  return scenario.runAfter === undefined ? scenario.run : scenario.runAfter
}

async function pngInfo(filePath) {
  const buffer = await fs.readFile(filePath)
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), bytes: buffer.length }
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log(HELP)
  process.exit(0)
}
if (!['before', 'after'].includes(args.mode)) {
  console.error(`Неизвестный режим: ${args.mode}. Допустимо: before, after.`)
  process.exit(2)
}

const knownIds = new Set(scenarios.map((item) => item.id))
const unknownIds = args.only.filter((id) => !knownIds.has(id))
if (unknownIds.length) {
  console.error(`Неизвестные id: ${unknownIds.join(', ')}. Список: node scripts/capture.mjs --list`)
  process.exit(2)
}

const selected = args.only.length ? scenarios.filter((item) => args.only.includes(item.id)) : scenarios
const runnable = selected
  .map((scenario) => ({ scenario, handler: handlerFor(scenario, args.mode) }))
  .filter(({ handler }) => typeof handler === 'function')
const skippedAfter = selected.filter(({ id }) => !runnable.some((entry) => entry.scenario.id === id)).map(({ id }) => id)

if (args.list) {
  console.log(`${args.mode === 'before' ? 'Сценарии «Было»' : 'Сценарии «После»'}:`)
  for (const scenario of scenarios) {
    const handler = handlerFor(scenario, args.mode)
    const mark = typeof handler !== 'function' ? '— ' : scenario.afterOnly ? 'A ' : '  '
    console.log(`${mark}${scenario.id.padEnd(30)} ${scenario.viewport.padEnd(8)} ${scenario.theme.padEnd(6)} ${scenario.title}`)
  }
  console.log('\nA — кадр только для «После» (after-only, before: null).')
  if (skippedAfter.length) console.log(`\nПропускаются в режиме ${args.mode}: ${skippedAfter.join(', ')}`)
  process.exit(0)
}

if (!runnable.length) {
  console.error(`В режиме ${args.mode} нет доступных сценариев.${skippedAfter.length ? ` Пропущены: ${skippedAfter.join(', ')}` : ''}`)
  process.exit(1)
}

if (args.manifest) {
  await writeJson(path.join(path.resolve(import.meta.dirname, '..'), 'scenarios.json'), buildManifest())
  console.log('[capture] scenarios.json обновлён из scripts/scenarios.mjs')
}

const report = {
  mode: args.mode,
  startedAt: new Date().toISOString(),
  baseUrl: BASE_URL,
  profile: PROFILE_DIR,
  selected: selected.map((item) => item.id),
  skipped: skippedAfter,
  scenarios: [],
}

const context = await launchProfile()
let exitCode = 0
try {
  // Проверка подготовленного набора данных (только чтение IndexedDB).
  const probe = await openScenarioPage(context, 'desktop')
  try {
    await gotoApp(probe.page, '/today')
    await ensureAdmin(probe.page)
    await settle(probe.page, { toasts: false })
    const state = await readState(probe.page)
    const check = assertPreparedData(state)
    report.data = { ...stateCounts(state), check }
    console.log('[capture] данные в профиле:', JSON.stringify(stateCounts(state)))
  } finally {
    await probe.page.close()
  }

  for (const { scenario, handler } of runnable) {
    const started = Date.now()
    const { page, errors } = await openScenarioPage(context, scenario.viewport)
    const entry = {
      id: scenario.id,
      viewport: scenario.viewport,
      theme: scenario.theme,
      file: `${args.mode}/${scenario.id}.png`,
      ok: false,
    }
    try {
      await handler({ page, mode: args.mode, id: scenario.id })
      const diagnostics = await page.evaluate(() => ({
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        scrollY: Math.round(window.scrollY),
        scrollHeight: document.documentElement.scrollHeight,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        fonts: document.fonts.status,
        toasts: document.querySelectorAll('[data-sonner-toast]').length,
      }))
      const filePath = path.join(args.mode === 'before' ? BEFORE_DIR : AFTER_DIR, `${scenario.id}.png`)
      const info = await pngInfo(filePath)
      const expected = VIEWPORTS[scenario.viewport]
      const problems = []
      if (info.width !== expected.width || info.height !== expected.height) {
        problems.push(`размер ${info.width}×${info.height}, ожидалось ${expected.width}×${expected.height}`)
      }
      if (diagnostics.theme !== scenario.theme) problems.push(`тема ${diagnostics.theme}, ожидалась ${scenario.theme}`)
      if (diagnostics.horizontalOverflow) problems.push('горизонтальная прокрутка')
      if (diagnostics.toasts > 0) problems.push(`остались тосты: ${diagnostics.toasts}`)
      if (errors.length) problems.push(`ошибки консоли: ${errors.join(' | ')}`)
      Object.assign(entry, {
        ...diagnostics,
        ...info,
        consoleErrors: errors,
        ms: Date.now() - started,
        ok: problems.length === 0,
        ...(problems.length ? { problems } : {}),
      })
      if (problems.length) {
        exitCode = 1
        console.error(`[capture] ${scenario.id}: ${problems.join('; ')}`)
      } else {
        console.log(`[capture] ${scenario.id} → ${entry.file} (${info.width}×${info.height}, ${Math.round(info.bytes / 1024)} КБ)`)
      }
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error)
      entry.consoleErrors = errors
      exitCode = 1
      console.error(`[capture] ОШИБКА ${scenario.id}: ${entry.error}`)
    } finally {
      await page.close().catch(() => {})
    }
    report.scenarios.push(entry)
  }
} finally {
  // Возвращаем светлую тему и проверяем, что она сохранилась после перезагрузки.
  try {
    const restore = await openScenarioPage(context, 'desktop')
    try {
      await gotoApp(restore.page, '/today')
      await ensureAdmin(restore.page)
      await ensureTheme(restore.page, 'light')
      await settle(restore.page, { toasts: false })
      await restore.page.reload({ waitUntil: 'domcontentloaded' })
      await restore.page.locator('#main-content h1').first().waitFor()
      const themeAfterReload = await currentTheme(restore.page)
      report.themeAfterReload = themeAfterReload
      console.log(`[capture] тема после перезагрузки: ${themeAfterReload}`)
      if (themeAfterReload !== 'light') exitCode = 1
    } finally {
      await restore.page.close()
    }
  } catch (error) {
    console.error('[capture] не удалось вернуть светлую тему:', error instanceof Error ? error.message : error)
    exitCode = 1
  }
  await context.close().catch(() => {})
}

report.finishedAt = new Date().toISOString()
report.exitCode = exitCode
await writeJson(path.join(DATA_DIR, `capture-report-${args.mode}.json`), report)
console.log(`[capture] отчёт: data/capture-report-${args.mode}.json`)
console.log(`[capture] ${exitCode === 0 ? 'ГОТОВО' : 'ЗАВЕРШЕНО С ОШИБКАМИ'}`)
process.exit(exitCode)
