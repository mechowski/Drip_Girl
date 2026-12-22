import type { Page } from '@playwright/test'

interface LocalTestHelpers {
  seedDemoData: () => Promise<void>
  clearDemoData: () => Promise<void>
}

// Тестовый помощник локального режима: наполняет IndexedDB без кнопок
// пользовательского интерфейса (блоки демо-данных убраны из админпанели).
export async function seedDemoData(page: Page) {
  await page.waitForFunction(() => Boolean((window as unknown as { __dripTestHelpers?: unknown }).__dripTestHelpers))
  await page.evaluate(async () => {
    await (window as unknown as { __dripTestHelpers: LocalTestHelpers }).__dripTestHelpers.seedDemoData()
  })
}

export async function clearDemoData(page: Page) {
  await page.waitForFunction(() => Boolean((window as unknown as { __dripTestHelpers?: unknown }).__dripTestHelpers))
  await page.evaluate(async () => {
    await (window as unknown as { __dripTestHelpers: LocalTestHelpers }).__dripTestHelpers.clearDemoData()
  })
}
