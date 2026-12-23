import { expect, type Page } from '@playwright/test'

// Закрывает верхние диалоги по Escape, дожидаясь окончания анимации закрытия.
export async function closeDialogs(page: Page) {
  for (let guard = 0; guard < 20; guard++) {
    const dialogs = page.getByRole('dialog')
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
