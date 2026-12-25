import { expect, test } from '@playwright/test'
import { seedCatalog } from './catalog-fixture'
import { seedDemoData } from './seed'
import { closeDialogs, loginAsAdmin, openProduction } from './navigation'

test('выбор товара МС в карточке состава сохраняется и перестраивается на телефоне', async ({ page }) => {
  await page.goto('/admin')
  await seedCatalog(page, ['Эфиопия Гуджи'], ['Восточная коллекция ×16'])
  await loginAsAdmin(page)
  await seedDemoData(page)

  await page.goto('/compositions')
  await page.getByRole('button', { name: /Открыть состав Восточная коллекция/ }).click()
  const dialog = page.getByRole('dialog')
  const cards = dialog.getByRole('list', { name: 'Позиции набора' }).getByRole('listitem')
  await expect(cards).toHaveCount(4)
  await expect(cards.first().getByRole('heading', { name: 'Эфиопия' })).toBeVisible()
  await expect(cards.first().getByText('Гуджи', { exact: true })).toBeVisible()
  const product = cards.first().getByRole('combobox', { name: 'Товар Моего склада: Гуджи, поиск', exact: true })
  await expect(cards.first().getByRole('combobox', { name: 'Сопоставить Гуджи', exact: true })).toHaveCount(0)
  await expect(cards.first().getByText('Гуджи', { exact: true })).toBeVisible()
  await expect(product).toBeVisible()
  await expect(product).toHaveValue('Гуджи')
  expect((await cards.nth(1).boundingBox())!.x).toBeGreaterThan((await cards.first().boundingBox())!.x)

  await page.setViewportSize({ width: 375, height: 812 })
  await expect.poll(async () => Math.abs((await cards.nth(1).boundingBox())!.x - (await cards.first().boundingBox())!.x)).toBeLessThan(2)
  expect(await dialog.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(await dialog.evaluate((element) => element.clientWidth))
  await product.click()
  await product.fill('Эфиопия Гуджи')
  await dialog.getByRole('listbox', { name: 'Товар Моего склада: Гуджи', exact: true }).getByRole('option', { name: 'Эфиопия Гуджи', exact: true }).click()
  await expect(page.getByText('Товар Моего склада привязан')).toBeVisible()
  const updated = cards.first().getByRole('combobox', { name: 'Товар Моего склада: Эфиопия Гуджи, поиск', exact: true })
  await expect(updated).toHaveValue('Эфиопия Гуджи')
  await page.reload()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByRole('dialog').locator('.composition-ingredient').first()
    .getByRole('combobox', { name: 'Товар Моего склада: Эфиопия Гуджи, поиск', exact: true })).toHaveValue('Эфиопия Гуджи')
})

test('мобильные разделы смены, справочник и проверка копии', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 860 })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/today')
  await loginAsAdmin(page)


  await page.goto('/compositions')
  await expect(page.getByRole('heading', { name: 'Нет составов' })).toBeVisible()
  await page.goto('/calendar')
  const currentDateCell = page.locator('.shift-calendar-full button[aria-current="date"]')
  await expect(currentDateCell).toHaveAccessibleName(/событий: 0$/)
  await currentDateCell.click()
  await expect(page.getByRole('dialog', { name: /^План на / }).getByRole('region', { name: 'Производство дрипов' }).getByText('На этот день работ нет.')).toBeVisible()
  await expect(page.getByRole('dialog', { name: /^План на / }).getByRole('region', { name: 'Сборка наборов' }).getByText('На этот день работ нет.')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.goto('/admin')
  await seedDemoData(page)
  await page.getByRole('button', { name: 'Резервные копии' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, exportedAt: '2025-10-06T12:00:00Z', data: { lots: [{ name: 'Без ключа' }] } })),
  })
  await expect(page.getByRole('alert')).toContainText('без идентификатора')
  await expect(page.getByRole('button', { name: 'Заменить данные' })).toHaveCount(0)

  await page.goto('/employees')
  await page.getByRole('searchbox').fill('Петрова')
  const employee = page.getByRole('row', { name: /Петрова Мария/ })
  await expect(employee).toBeVisible()
  await expect(page.getByRole('row', { name: /Иванова Анна/ })).toHaveCount(0)
  await employee.getByRole('button', { name: 'Отключить' }).click()
  const disable = page.getByRole('dialog')
  await expect(disable.getByText(/Прошлые отчёты сотрудника сохранятся/)).toBeVisible()
  await disable.getByRole('button', { name: 'Отключить' }).click()
  await expect(employee.getByText('Отключён', { exact: true })).toBeVisible()

  await page.goto('/')
  await openProduction(page)
  const production = page.getByRole('dialog', { name: 'Производство дрипов' })
  await expect(production.getByRole('heading', { name: 'Открытых задач нет', level: 2 })).toBeVisible()
  await expect(production.getByRole('button', { name: 'Показать завершённые', exact: true })).toBeVisible()
  await production.getByRole('button', { name: 'Все задачи', exact: true }).click()
  await production.getByRole('link', { name: /Открыть лот Эфиопия/ }).click()
  await expect(page).toHaveURL(/\/today\?production=1&lot=/)
  const lot = page.getByRole('dialog', { name: 'Эфиопия / Гуджи' })
  await expect(lot.getByRole('heading', { name: 'Связанные задачи' })).toBeVisible()
  await expect(lot.getByRole('link')).toHaveAttribute('href', /\/today\?production=1&task=/)
  await page.keyboard.press('Escape')
  await expect(lot).toHaveCount(0)
  await expect(production).toBeVisible()
  await closeDialogs(page)

  await page.goto('/compositions')
  await page.getByRole('button', { name: /Открыть состав Восточная коллекция/ }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Ингредиенты и сток' })).toBeVisible()
  const ingredients = page.getByRole('dialog').locator('.composition-ingredient')
  await expect(ingredients).toHaveCount(4)
  for (const item of await ingredients.all()) await expect(item).toContainText(/4 пак\. на набор · \d+ доступно/)

  for (const [path, heading] of [['/', 'Сегодня'], ['/assembly', 'Сборка'], ['/calendar', 'Календарь'], ['/compositions', 'Составы наборов'], ['/reports', 'Отчёты'], ['/employees', 'Сотрудники'], ['/admin', 'Админка']]) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBe(390)
  }
  expect(errors).toEqual([])
})

test('Google Sheets показывает загрузку, успешное обновление и ошибку', async ({ page }) => {
  const workbook = 'https://docs.google.com/spreadsheets/d/drip_fixture'
  const name = 'Восточная коллекция ферментированных лотов для дегустации'
  let failExport = false
  let revealSheets = () => {}
  const sheetsReady = new Promise<void>((resolve) => { revealSheets = resolve })
  await page.route(`${workbook}/**`, async (route) => {
    if (route.request().url().endsWith('/htmlview')) {
      await sheetsReady
      await route.fulfill({ contentType: 'text/html', body: '<script>items.push({name:"Коллекция ×16", gid:1});</script>' })
    } else if (failExport) {
      await route.fulfill({ status: 503, body: 'Unavailable' })
    } else {
      await route.fulfill({ contentType: 'text/csv', body: `Набор,${name}\nСтрана 1 / локация 1,Эфиопия / Гуджи\nСтрана 2 / локация 2,Колумбия / Уила\nСтрана 3 / локация 3,Бразилия / Серрадо\nСтрана 4 / локация 4,Кения / Ньери` })
    }
  })
  await page.setViewportSize({ width: 390, height: 860 })
  await page.goto('/compositions')
  await loginAsAdmin(page)

  await page.getByRole('button', { name: 'Google Sheets', exact: true }).click()
  await page.getByLabel('Ссылка на таблицу').fill(workbook)
  await page.getByRole('button', { name: 'Получить листы' }).click()
  try {
    await expect(page.getByRole('button', { name: 'Загрузка…' })).toBeDisabled()
  } finally {
    revealSheets()
  }
  await page.getByRole('group', { name: 'Листы для импорта' }).waitFor()
  await page.getByRole('button', { name: 'Обновить составы' }).click()
  await expect(page.getByText(/Последнее успешное обновление: \d/)).toBeVisible()
  failExport = true
  await page.getByRole('button', { name: 'Обновить составы' }).click()
  await expect(page.getByRole('alert')).toContainText('503')
  await page.getByRole('button', { name: /^Все составы/ }).click()
  await expect(page.getByRole('rowheader', { name })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})
