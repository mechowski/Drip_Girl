import { test, expect } from '@playwright/test'
import { chooseCatalogProduct, seedCatalog } from './catalog-fixture'
import { closeDialogs, openProduction, loginAsAdmin } from './navigation'
import { seedDemoData } from './seed'

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`частичный выпуск из очереди смены на сток, ${width}px, ${theme}`, async ({ page }, testInfo) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
      const capture = async (screen: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await page.screenshot({
          path: testInfo.outputPath(`${screen}.png`),
          fullPage: true,
          style: '[data-sonner-toaster] { visibility: hidden }',
        })
      }
      await page.setViewportSize({ width, height: 950 })
      await page.goto('/today')
      const name = 'Санта-Барбара — экспериментальная партия длительной ферментации'
      await seedCatalog(page, [name])
      if (theme === 'dark') {
        await page.getByRole('button', { name: 'Включить тёмную тему' }).click()
        await expect(page.locator('html')).toHaveClass('dark')
      }
      await loginAsAdmin(page)

      const bell = page.getByRole('button', { name: /Предупреждения:/ })
      await bell.click()
      await expect(page).toHaveURL(/\/today$/)
      const alerts = page.getByRole('region', { name: 'Оповещения администратора' })
      await expect(alerts.getByText('Оповещений пока нет.')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(alerts).toHaveCount(0)
      await expect(bell).toBeFocused()
      await bell.click()
      await alerts.getByRole('link', { name: 'Открыть журнал' }).click()
      await page.getByRole('button', { name: 'Настройки производства' }).click()
      await seedDemoData(page)

      await page.getByRole('link', { name: 'Сегодня', exact: true }).click()
      await expect(page).toHaveURL(/\/today$/)
      await page.getByRole('link', { name: 'Новый лот' }).click()
      await expect(page).toHaveURL(/\/today$/)
      const dialog = page.getByRole('dialog', { name: 'Новый лот' })
      await chooseCatalogProduct(dialog, 'Товар МоегоСклада', name)
      await dialog.getByLabel('Дата обжарки').fill('2025-10-06')
      await dialog.getByRole('button', { name: 'Добавить назначение' }).click()
      await dialog.getByRole('button', { name: 'Добавить назначение' }).click()
      await dialog.getByLabel('Назначение 2', { exact: true }).selectOption({ label: '×6' })
      await dialog.getByLabel('Назначение 3', { exact: true }).selectOption({ label: '×30' })
      await dialog.getByRole('button', { name: 'Создать лот и задачи' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page).toHaveURL(/\/today$/)
      const row = page.locator('.shift-preview-lot').filter({ has: page.getByRole('heading', { name: `МойСклад / ${name}` }) }).locator('.shift-preview-row').filter({ hasText: '×16' })
      await expect(row).toContainText('Готово к фасовке')
      await expect(page.getByRole('heading', { name: `МойСклад / ${name}` })).toHaveCount(1)
      await capture('today')
      const preview = page.locator('.shift-preview-lot').filter({ hasText: name })
      const releaseLink = preview.locator('.shift-preview-row').filter({ hasText: '×16' }).getByRole('link', { name: 'Произвести' })
      const release = page.getByRole('dialog', { name: 'Внести выпуск' })
      await expect(preview.locator('.shift-preview-row')).toHaveCount(3)
      await releaseLink.click()
      await expect(page).toHaveURL(/\/today$/)
      await expect(release.getByRole('heading', { name: `МойСклад / ${name}` })).toBeVisible()
      await expect(release.getByText(/Обычный дрип · ×16/)).toBeVisible()
      await expect(release.getByText('Осталось по плану')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(release).toHaveCount(0)
      await expect(releaseLink).toBeFocused()
      await expect(preview.locator('.shift-preview-row')).toHaveCount(3)
      await releaseLink.click()
      await expect(release).toBeVisible()
      await page.getByLabel('Фактическое количество, шт.').fill('20')
      await page.getByRole('button', { name: 'Отправить на сток' }).click()
      await page.getByRole('button', { name: 'Не списывать' }).click()
      await expect(page).toHaveURL(/\/today$/)
      await expect(preview.locator('.shift-preview-row')).toHaveCount(3)
      await expect(page.getByRole('status')).toContainText(/На сток поступило 20 шт\..*Остаток кофе/)
      await capture('production')
      await page.getByRole('link', { name: 'Открыть партии на стоке' }).click()
      await expect(page.getByRole('region', { name: 'Партии на стоке' }).getByText('Доступно', { exact: true })).toBeAttached()
      const history = page.getByRole('button', { name: `История партии МойСклад / ${name}` })
      await history.focus()
      await page.keyboard.press('Enter')
      const batch = page.getByRole('dialog', { name: `МойСклад / ${name}` })
      await expect(batch.getByText('Приход', { exact: true })).toBeVisible()
      await expect(batch.getByText('+20', { exact: true })).toBeVisible()
      await page.keyboard.press('Shift+Tab')
      await expect(batch.getByRole('link', { name: 'Отчёт смены' })).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(batch.getByRole('link', { name: 'Задание', exact: true })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(batch.getByRole('link', { name: 'Отчёт смены' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(batch.getByRole('button', { name: 'Закрыть' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(batch).toHaveCount(0)
      await expect(history).toBeFocused()
      await capture('inventory')

      await page.setViewportSize({ width: 375, height: 812 })
      await openProduction(page)
      const production = page.getByRole('dialog', { name: 'Производство дрипов' })
      await expect(production.getByRole('group', { name: 'Показать задачи' })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
      await closeDialogs(page)
      await expect(page).toHaveURL(/\/today$/)
      await page.getByRole('button', { name: 'Ещё', exact: true }).click()
      const allSections = page.getByRole('dialog', { name: 'Все разделы' })
      await expect(allSections.getByRole('button', { name: 'Составы', exact: true })).toBeVisible()
      await expect(allSections.getByRole('button', { name: 'Лоты', exact: true })).toHaveCount(0)
      expect(errors).toEqual([])
    })
  }
}
