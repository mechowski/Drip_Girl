import { expect, type Page } from '@playwright/test'

// Закрывает верхние диалоги по Escape, дожидаясь окончания анимации закрытия.
export async function closeDialogs(page: Page) {
  for (let guard = 0; guard < 20; guard++) {
    const dialogs = page.locator('.modal')
    const count = await dialogs.count()
    if (!count) return
    await page.keyboard.press('Escape')
    await expect.poll(() => dialogs.count(), { message: 'Ожидалось закрытие верхнего диалога по Escape', timeout: 4000 }).toBeLessThan(count)
  }
  throw new Error('Не удалось закрыть открытые диалоги')
}

// Открывает окно «Производство дрипов» путём «Сегодня → Производство дрипов».
export async function openProduction(page: Page) {
  const modal = page.getByRole('dialog', { name: 'Производство дрипов' })
  if (await modal.isVisible().catch(() => false)) return
  await closeDialogs(page)
  const url = new URL(page.url())
  if (url.pathname !== '/today') {
    await page.getByRole('link', { name: 'Сегодня', exact: true }).click()
    await expect(page).toHaveURL(/\/today$/)
  } else if (url.search) {
    await page.goto('/today')
  }
  await page.getByRole('button', { name: 'Производство дрипов', exact: true }).click()
  await expect(modal).toBeVisible()
}

// Закрывает возможные окна и переходит по пункту бокового меню.
export async function goTo(page: Page, name: string) {
  await closeDialogs(page)
  await page.getByRole('link', { name, exact: true }).click()
}

// Выход теперь ведёт на экран входа; роль выбирается заново при входе.
export async function loginAsRole(page: Page, role: 'operator' | 'admin') {
  const logout = page.getByRole('button', { name: 'Выйти', exact: true })
  const heading = page.getByRole('heading', { name: 'Вход в Дриповщицу' })
  await expect(logout.or(heading)).toBeVisible()
  if (await logout.isVisible()) await logout.click()
  await expect(heading).toBeVisible()
  await page.getByLabel('Роль').selectOption(role)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Вход в Дриповщицу' })).toHaveCount(0)
  await expect(page.locator('.role-status')).toContainText(role === 'admin' ? 'Текущая роль: Администратор' : 'Текущая роль: Оператор')
}

export async function loginAsAdmin(page: Page) {
  await expect(page.getByRole('button', { name: 'Выйти', exact: true })).toBeEnabled()
  if (await page.getByRole('link', { name: 'Админка' }).isVisible().catch(() => false)) return
  await loginAsRole(page, 'admin')
}

export async function loginAsOperator(page: Page) {
  await expect(page.getByRole('button', { name: 'Выйти', exact: true })).toBeEnabled()
  if (await page.getByRole('link', { name: 'Админка' }).isVisible().catch(() => false)) {
    await loginAsRole(page, 'operator')
  }
}

export async function logoutToLogin(page: Page) {
  await page.getByRole('button', { name: 'Выйти', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Вход в Дриповщицу' })).toBeVisible()
}
