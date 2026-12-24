import { expect, test, type Page } from '@playwright/test'
import { chooseCatalogProduct, seedCatalog } from './catalog-fixture'
import { goTo, openProduction } from './navigation'

test.use({ reducedMotion: 'reduce' })

const roastDate = '2025-10-06'
const shiftDate = '2025-10-09'

async function unlock(page: Page) {
  await page.getByRole('button', { name: 'Войти как администратор', exact: true }).click()
  await expect(page.locator('.role-status')).toContainText('Текущая роль: Администратор')
}

async function addEmployee(page: Page, last: string, first: string) {
  await goTo(page, 'Сотрудники')
  await page.getByRole('button', { name: 'Добавить сотрудника' }).click()
  const dialog = page.getByRole('dialog', { name: 'Добавить сотрудника' })
  await dialog.getByLabel('Фамилия').fill(last)
  await dialog.getByLabel('Имя', { exact: true }).fill(first)
  await dialog.getByRole('button', { name: 'Добавить сотрудника' }).click()
  await expect(dialog).toHaveCount(0)
}

async function renamePurpose(page: Page, from: string, to: string) {
  await goTo(page, 'Админпанель')
  await page.getByRole('button', { name: `Переименовать назначение ${from}`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Переименовать назначение' })
  await dialog.getByLabel('Название назначения').fill(to)
  await dialog.getByRole('button', { name: 'Сохранить название' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: `Переименовать назначение ${to}`, exact: true })).toBeVisible()
}

async function produce(page: Page, lotName: string, quantity: number, purposeLabel: string) {
  await openProduction(page)
  const production = page.getByRole('dialog', { name: 'Производство дрипов' })
  const panel = production.locator('.lot-panel').filter({ has: page.getByRole('heading', { name: `МойСклад / ${lotName}`, exact: true }) })
  const task = panel.locator('.production-task').filter({ has: page.getByRole('heading', { name: `Назначение: ${purposeLabel}`, exact: true, level: 4 }) })
  await task.getByRole('button', { name: 'Внести выпуск' }).click()
  const dialog = page.getByRole('dialog', { name: 'Внести выпуск' })
  await dialog.getByLabel('Фактическое количество, шт.').fill(String(quantity))
  await dialog.getByLabel('Ответственный').selectOption({ label: 'Иванова Анна' })
  await dialog.getByRole('button', { name: 'Отправить на сток' }).click()
  await expect(dialog).toHaveCount(0)
  const writeOff = page.getByRole('dialog', { name: 'Списать остаток кофе?' })
  if (await writeOff.isVisible()) await writeOff.getByRole('button', { name: 'Не списывать' }).click()
}

async function chooseLot(page: Page, index: number, name: string) {
  const combo = page.getByRole('combobox', { name: `Лот состава ${index}`, exact: true })
  await combo.click()
  await combo.fill(name)
  await combo.press('Enter')
  await expect(combo).toHaveValue(new RegExp(name))
}

test('переименованные в админке теги одинаковы в лотах, составах, сборке и выработке', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.clock.setFixedTime(new Date(`${shiftDate}T12:00:00`))
  await page.goto('/')
  await seedCatalog(page, ['Лимит дрип'], ['Набор тег'])
  await unlock(page)
  await addEmployee(page, 'Иванова', 'Анна')
  await renamePurpose(page, 'Лимита', 'Лимитка')
  await renamePurpose(page, '×16', 'Коллекция')

  await openProduction(page)
  await page.getByRole('dialog', { name: 'Производство дрипов' }).getByRole('button', { name: 'Новый лот', exact: true }).click()
  const lotForm = page.getByRole('dialog', { name: 'Новый лот' })
  const purposeSelect = lotForm.getByRole('combobox', { name: 'Назначение 1', exact: true })
  await expect(purposeSelect.locator('option').first()).toBeAttached()
  const purposeTexts = await purposeSelect.locator('option').allTextContents()
  expect(purposeTexts).toContain('Лимитка')
  expect(purposeTexts).not.toContain('Лимита')
  expect(purposeTexts).toContain('Коллекция')
  expect(purposeTexts).not.toContain('×16')
  await chooseCatalogProduct(lotForm, 'Товар МоегоСклада', 'Лимит дрип')
  await lotForm.getByLabel('Дата обжарки').fill(roastDate)
  await lotForm.getByLabel('Вес после обжарки, кг').fill('0.484')
  await purposeSelect.selectOption('limit')
  await lotForm.getByRole('button', { name: 'Создать лот и задачи' }).click()
  await expect(lotForm).toHaveCount(0)
  await produce(page, 'Лимит дрип', 12, 'Лимитка')

  await goTo(page, 'Составы')
  await page.getByRole('button', { name: 'Ручной состав', exact: true }).click()
  const typeSelect = page.getByRole('combobox', { name: 'Тип', exact: true })
  const typeTexts = await typeSelect.locator('option').allTextContents()
  expect(typeTexts).toContain('Лимитка')
  expect(typeTexts).not.toContain('Лимита')
  expect(typeTexts).toContain('Смол ×6')
  expect(typeTexts).toContain('Смол ассорти ×6')
  await typeSelect.selectOption('limit')
  await expect(typeSelect.locator('option:checked')).toHaveText('Лимитка')
  await chooseLot(page, 1, 'Лимит дрип')
  await chooseCatalogProduct(page, 'Готовый набор в МоёмСкладе', 'Набор тег')
  await page.getByRole('button', { name: 'Сохранить состав' }).click()
  await expect(page.getByText('Состав сохранён').last()).toBeVisible()

  const row = page.getByRole('row').filter({ hasText: 'Набор тег' })
  await expect(row.locator('.stock-date')).toContainText('Лимитка')
  await row.getByRole('button', { name: /Открыть состав/ }).click()
  await expect(page.getByText('Лимитка / Ручной')).toBeVisible()
  await page.getByRole('dialog', { name: 'Набор тег' }).getByRole('button', { name: 'Закрыть', exact: true }).click()

  await goTo(page, 'Сборка')
  await page.getByRole('button', { name: 'План', exact: true }).click()
  const card = page.locator('.surface').filter({ has: page.getByRole('heading', { name: 'Набор тег', exact: true }) })
  await expect(card.locator('.eyebrow')).toHaveText('Лимитка')
  await card.getByRole('button', { name: 'В план', exact: true }).click()
  await page.getByRole('button', { name: 'Сформировать план' }).click()
  await page.getByRole('button', { name: 'Подтвердить резерв', exact: true }).click()
  await expect(page.getByText('Резерв подтверждён')).toBeVisible()

  const taskCard = page.locator('.surface').filter({ has: page.getByRole('heading', { name: 'Набор тег', exact: true }) })
  await taskCard.getByRole('button', { name: 'Отчитаться' }).click()
  const report = page.getByRole('dialog', { name: 'Отчёт: Набор тег' })
  await report.getByLabel('Сборщик').selectOption({ label: 'Иванова Анна' })
  await report.getByRole('button', { name: 'Отправить отчёт' }).click()
  await expect(page.getByText('Отчёт принят, сток списан по FIFO')).toBeVisible()

  await goTo(page, 'Отчёты')
  const productivity = page.locator('section[aria-label="Выработка сотрудников"]')
  await expect(productivity.getByText('Лимитка: 1 наб.')).toBeVisible()
  expect(errors).toEqual([])
})

test('Смол ×6 и Смол ассорти ×6 создаются, привязываются к набору МС и собираются из стока СМОЛ', async ({ page }) => {
  test.setTimeout(150_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.clock.setFixedTime(new Date(`${shiftDate}T12:00:00`))
  await page.goto('/')
  await seedCatalog(page, ['Смол А', 'Смол Б'], ['Набор Смол 6', 'Набор Смол ассорти'])
  await unlock(page)
  await addEmployee(page, 'Иванова', 'Анна')

  for (const [name, formatId, weight] of [['Смол А', 'smol30', '1.05'], ['Смол Б', 'smol60', '1.4']] as const) {
    await openProduction(page)
    await page.getByRole('dialog', { name: 'Производство дрипов' }).getByRole('button', { name: 'Новый лот', exact: true }).click()
    const form = page.getByRole('dialog', { name: 'Новый лот' })
    await chooseCatalogProduct(form, 'Товар МоегоСклада', name)
    await form.getByLabel('Дата обжарки').fill(roastDate)
    await form.getByLabel('Вес после обжарки, кг').fill(weight)
    await form.getByLabel('Формат 1', { exact: true }).selectOption(formatId)
    await form.getByRole('button', { name: 'Создать лот и задачи' }).click()
    await expect(form).toHaveCount(0)
  }
  await produce(page, 'Смол А', 24, '30 г')
  await produce(page, 'Смол Б', 20, '60 г')

  // Смол ×6: логика одного лота и 6 шт., формат можно выбрать 30 или 60 г.
  await goTo(page, 'Составы')
  await page.getByRole('button', { name: 'Ручной состав', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: 'Новый ручной состав' })
  let typeSelect = page.getByRole('combobox', { name: 'Тип', exact: true })
  await typeSelect.selectOption('smol6')
  await expect(typeSelect.locator('option:checked')).toHaveText('Смол ×6')
  await expect(page.getByRole('combobox', { name: 'Лот состава 2' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Добавить позицию' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Удалить позицию 1' })).toHaveCount(0)
  const quantityInput = page.getByLabel('Пакетов в наборе 1', { exact: true })
  await expect(quantityInput).toHaveValue('6')
  await expect(quantityInput).toBeDisabled()
  const formatSelect = page.getByLabel('Формат состава 1', { exact: true })
  await expect(formatSelect).toBeEnabled()
  await expect(formatSelect).toHaveValue('smol30')
  expect(await formatSelect.locator('option').allTextContents()).toEqual(['СМОЛ 30 г', 'СМОЛ 60 г'])

  await chooseLot(page, 1, 'Смол А')
  await formatSelect.selectOption('smol60')
  // Лот Смол А не имеет стока 60 г — выбор сбрасывается и доступен только сток 60 г.
  await expect(page.getByRole('combobox', { name: 'Лот состава 1', exact: true })).toHaveValue('')
  await chooseLot(page, 1, 'Смол Б')
  await chooseCatalogProduct(page, 'Готовый набор в МоёмСкладе', 'Набор Смол 6')
  await page.getByRole('button', { name: 'Сохранить состав' }).click()
  await expect(page.getByText('Состав сохранён').last()).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'Набор Смол 6' }).locator('.stock-date')).toContainText('Смол ×6')

  // Смол ассорти ×6: несколько позиций СМОЛ, сумма строго 6, счётчик и пустая строка блокируют сохранение.
  await page.getByRole('button', { name: 'Ручной состав', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Новый ручной состав' })
  typeSelect = page.getByRole('combobox', { name: 'Тип', exact: true })
  await typeSelect.selectOption('smolAssorti6')
  await expect(typeSelect.locator('option:checked')).toHaveText('Смол ассорти ×6')
  await expect(page.getByLabel('Пакетов в наборе 1', { exact: true })).toHaveValue('3')
  await expect(page.getByLabel('Пакетов в наборе 2', { exact: true })).toHaveValue('3')
  await expect(page.getByRole('status').filter({ hasText: 'В наборе' })).toHaveText('В наборе 6 из 6 пакетов')
  const saveButton = page.getByRole('button', { name: 'Сохранить состав' })
  await expect(saveButton).toBeDisabled()

  await chooseCatalogProduct(page, 'Готовый набор в МоёмСкладе', 'Набор Смол ассорти')
  await chooseLot(page, 1, 'Смол А')
  await page.getByLabel('Пакетов в наборе 1', { exact: true }).fill('2')
  await expect(page.getByRole('status').filter({ hasText: 'В наборе' })).toContainText('В наборе 5 из 6 пакетов')
  await expect(saveButton).toBeDisabled()

  await page.getByLabel('Формат состава 2', { exact: true }).selectOption('smol60')
  await chooseLot(page, 2, 'Смол Б')
  await page.getByLabel('Пакетов в наборе 2', { exact: true }).fill('4')
  await expect(page.getByRole('status').filter({ hasText: 'В наборе' })).toHaveText('В наборе 6 из 6 пакетов')
  await expect(saveButton).toBeEnabled()

  // Пустая добавленная строка и сумма 7 блокируют кнопку, удаление строки возвращает сумму 6.
  await page.getByRole('button', { name: 'Добавить позицию' }).click()
  await expect(page.getByRole('combobox', { name: 'Лот состава 3', exact: true })).toHaveAttribute('placeholder', 'Название или страна')
  await expect(saveButton).toBeDisabled()
  await chooseLot(page, 3, 'Смол Б')
  await expect(saveButton).toBeDisabled()
  await page.getByRole('button', { name: 'Удалить позицию 3' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'В наборе' })).toHaveText('В наборе 6 из 6 пакетов')
  await expect(saveButton).toBeEnabled()

  // Проверка на ширине 375 px в светлой теме.
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 1440, height: 1000 })

  await saveButton.click()
  await expect(page.getByText('Состав сохранён').last()).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'Набор Смол ассорти' }).locator('.stock-date')).toContainText('Смол ассорти ×6')

  // Тёмная тема и ширина 375 px для окна состава.
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('button', { name: 'Включить тёмную тему' }).click()
  await expect(page.locator('html')).toHaveClass('dark')
  await page.getByRole('button', { name: 'Ручной состав', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Новый ручной состав' })
  await page.getByRole('combobox', { name: 'Тип', exact: true }).selectOption('smolAssorti6')
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Включить светлую тему' }).click()
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Сборка: в план уходят оба набора, резерв и отчёты списывают только сток нужного формата.
  await goTo(page, 'Сборка')
  await page.getByRole('button', { name: 'План', exact: true }).click()
  const singleCard = page.locator('.surface').filter({ has: page.getByRole('heading', { name: 'Набор Смол 6', exact: true }) })
  await expect(singleCard.locator('.eyebrow')).toHaveText('Смол ×6')
  await singleCard.getByRole('button', { name: 'В план', exact: true }).click()
  const mixCard = page.locator('.surface').filter({ has: page.getByRole('heading', { name: 'Набор Смол ассорти', exact: true }) })
  await expect(mixCard.locator('.eyebrow')).toHaveText('Смол ассорти ×6')
  await mixCard.getByRole('button', { name: 'В план', exact: true }).click()
  await page.getByRole('button', { name: 'Сформировать план' }).click()
  await page.getByRole('button', { name: 'Подтвердить резерв', exact: true }).click()
  await expect(page.getByText('Резерв подтверждён')).toBeVisible()

  for (const name of ['Набор Смол 6', 'Набор Смол ассорти']) {
    const taskCard = page.locator('.surface').filter({ has: page.getByRole('heading', { name, exact: true }) })
    await taskCard.getByRole('button', { name: 'Отчитаться' }).click()
    const report = page.getByRole('dialog', { name: `Отчёт: ${name}` })
    await report.getByLabel('Сборщик').selectOption({ label: 'Иванова Анна' })
    await report.getByRole('button', { name: 'Отправить отчёт' }).click()
    await expect(page.getByText('Отчёт принят, сток списан по FIFO').last()).toBeVisible()
  }

  await goTo(page, 'Сток')
  const stats = page.locator('.stats-strip').first()
  await expect(stats.getByText('Физический остаток', { exact: true }).locator('..').locator('strong')).toHaveText('32 шт.')
  await expect(stats.getByText('В резерве', { exact: true }).locator('..').locator('strong')).toHaveText('0 шт.')

  await goTo(page, 'Отчёты')
  const productivity = page.locator('section[aria-label="Выработка сотрудников"]')
  await expect(productivity.getByText('Смол ×6: 1 наб.')).toBeVisible()
  await expect(productivity.getByText('Смол ассорти ×6: 1 наб.')).toBeVisible()
  expect(errors).toEqual([])
})
