import { test, expect } from '@playwright/test'
import { chooseCatalogProduct, seedCatalog } from './catalog-fixture'
import { openProduction } from './navigation'

test('вес лота и назначения можно стереть и ввести дробное значение', async ({ page }) => {
  await page.goto('/today')
  await page.getByRole('button', { name: 'Войти как администратор' }).click()
  await seedCatalog(page, ['Тестовый дрип'])

  await openProduction(page)
  await page.getByRole('button', { name: 'Новый лот' }).click()
  await expect(page.getByLabel('Название лота')).toHaveCount(0)
  const create = page.getByRole('button', { name: 'Создать лот и задачи' })
  await expect(create).toBeDisabled()
  await expect(create).toHaveAccessibleDescription('Выберите товар МоегоСклада, чтобы создать лот.')
  await chooseCatalogProduct(page, 'Товар МоегоСклада', 'Тестовый дрип')
  await expect(create).toBeEnabled()

  const lotWeight = page.getByLabel('Вес после обжарки, кг')
  const allocationWeight = page.getByLabel('Вес 1')
  await expect(page.locator('.allocation-row')).toHaveCount(1)
  await expect(lotWeight).toHaveValue('12.5')
  await expect(allocationWeight).toHaveValue('12.5')
  await expect(page.getByText('План выпуска', { exact: true })).toBeVisible()
  await expect(page.locator('.allocation-output strong')).toHaveText(/1\s*033/)

  const fields = [lotWeight, allocationWeight]
  for (const field of fields) {
    await field.fill('')
    await expect(field).toHaveValue('')
    await field.pressSequentially('0.')
    await expect(field).toHaveValue('0.')
    await field.pressSequentially('25')
    await expect(field).toHaveValue('0.25')
  }
})
