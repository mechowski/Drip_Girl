import { randomUUID } from 'node:crypto'
import { expect, type Locator, type Page } from '@playwright/test'
import { DEFAULT_SETTINGS, type CatalogCategory, type MoySkladProduct } from '../src/domain/types'

export function catalogProduct(name: string, category: CatalogCategory): MoySkladProduct {
  return { id: randomUUID(), name, article: '', group: '', unit: 'шт.', type: 'product', active: true, categories: [category] }
}

export async function seedCatalog(page: Page, drips: string[], sets: string[] = []) {
  await expect(page.getByRole('button', { name: /^(Войти как администратор|Вернуться к оператору)$/ })).toBeEnabled()
  const products = [...drips.map(name => catalogProduct(name, 'drips')), ...sets.map(name => catalogProduct(name, 'sets'))]
  await page.evaluate(({ settings, products }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('drip-girl-production')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('settings', 'readwrite')
      transaction.oncomplete = () => { database.close(); resolve() }
      transaction.onabort = () => { database.close(); reject(transaction.error) }
      const store = transaction.objectStore('settings')
      const current = store.get('settings')
      current.onsuccess = () => store.put({
        ...settings, ...current.result, moySkladCatalog: { updatedAt: new Date().toISOString(), products },
      })
    }
  }), { settings: DEFAULT_SETTINGS, products })
  await page.reload()
}

export async function chooseCatalogProduct(scope: Page | Locator, label: string, name: string) {
  const search = scope.getByRole('combobox', { name: label + ', поиск', exact: true })
  await search.fill(name)
  await scope.getByRole('listbox', { name: label, exact: true }).getByRole('option', { name, exact: true }).click()
}

export async function choosePositionProduct(scope: Page | Locator, index: number, name: string) {
  const label = `Товар Моего склада для позиции ${index}`
  const search = scope.getByRole('combobox', { name: label + ', поиск', exact: true })
  await search.click()
  await search.fill(name)
  await scope.getByRole('listbox', { name: label, exact: true }).getByRole('option', { name, exact: true }).click()
  await expect(search).toHaveValue(name)
}
