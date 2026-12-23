import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { catalogProduct, chooseCatalogProduct } from './catalog-fixture'
import { SCHEMA_VERSION } from '../src/domain/types'
import { closeDialogs, goTo, openProduction } from './navigation'

const base = process.env.DRIP_SERVER_TEST_URL
test.skip(!base, 'Требуется отдельная пустая БД Docker для приёмки')
test.use({ baseURL: base })

async function openAs(page: Page, role: 'operator' | 'admin') {
  await page.goto('/')
  await expect(page).toHaveURL(/\/today$/)
  const roleStatus = page.locator('.role-status')
  const enterAdmin = page.getByRole('button', { name: 'Войти как администратор', exact: true })
  await expect(roleStatus).toContainText('Текущая роль: Оператор')
  await expect(enterAdmin).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Вход в Дриповщицу' })).toHaveCount(0)
  if (role === 'admin') {
    await enterAdmin.click()
    await expect(roleStatus).toContainText('Текущая роль: Администратор')
    await expect(page.getByRole('button', { name: 'Вернуться к оператору', exact: true })).toBeVisible()
  }
}

function command(request: APIRequestContext, name: string, args: unknown[] = [], key = randomUUID()) {
  return request.post('/api/repository/command/' + name, {
    data: args, headers: { Origin: new URL(base!).origin, 'Idempotency-Key': key },
  })
}

test('два профиля видят выпуск, а последний остаток резервируется один раз', async ({ browser }) => {
  const operator = await browser.newContext({ baseURL: base })
  const admin = await browser.newContext({ baseURL: base })
  try {
    const first = await operator.newPage()
    const second = await admin.newPage()
    await openAs(first, 'operator')
    await openAs(second, 'admin')
    expect((await operator.request.post('/api/repository/login', { data: { role: 'admin' } })).status()).toBe(403)
    await second.goto('/admin?section=moysklad')
    await expect(second.getByRole('heading', { name: 'Группы и склады для остатков' })).toBeVisible()
    await second.reload()
    await expect(second.getByRole('heading', { name: 'Группы и склады для остатков' })).toBeVisible()
    await openProduction(second)
    const employeeName = randomUUID().slice(0, 10)
    const set = catalogProduct('Проверка ' + employeeName, 'sets')
    const empty = await (await command(admin.request, 'exportServerBackup')).json()
    expect(empty.schemaVersion).toBe(SCHEMA_VERSION)
    empty.data.settings[0].moySkladCatalog = { updatedAt: new Date().toISOString(), products: [catalogProduct(employeeName, 'drips'), set] }
    expect((await command(operator.request, 'importServerBackup', [empty])).status()).toBe(403)
    expect((await command(admin.request, 'importServerBackup', [{ ...empty, data: {} }])).status()).toBe(422)
    const importKey = randomUUID()
    expect((await command(admin.request, 'importServerBackup', [empty], importKey)).status()).toBe(200)
    expect((await command(admin.request, 'importServerBackup', [empty], importKey)).status()).toBe(200)
    expect((await command(admin.request, 'importServerBackup', [empty])).status()).toBe(422)

    await first.evaluate(() => { (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker = 'kept' })
    await first.getByRole('button', { name: 'Войти как администратор', exact: true }).click()
    await expect(first.getByRole('link', { name: 'Админпанель' })).toBeVisible()
    expect(await first.evaluate(() => (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker)).toBe('kept')
    const employee = await command(admin.request, 'addEmployee', ['Тест', employeeName])
    expect(employee.status()).toBe(200)

    await first.getByRole('link', { name: 'Новый лот', exact: true }).click()
    const dialog = first.getByRole('dialog', { name: 'Новый лот' })
    await chooseCatalogProduct(dialog, 'Товар МоегоСклада', employeeName)
    await dialog.getByLabel('Дата обжарки').fill('2025-10-06')
    await dialog.getByLabel('Вес после обжарки, кг').fill('0.121')
    await dialog.getByLabel('Назначение 1', { exact: true }).selectOption({ label: '×16' })
    await dialog.getByRole('button', { name: 'Создать лот и задачи' }).click()
    await expect(dialog).toHaveCount(0)
    const production = second.getByRole('dialog', { name: 'Производство дрипов' })
    await expect(production.getByRole('heading', { name: 'МойСклад / ' + employeeName })).toBeVisible({ timeout: 12000 })

    const snapshot = await (await admin.request.get('/api/repository/snapshot')).json()
    const lot = snapshot.lots.find((row: { name: string }) => row.name === employeeName)
    const task = snapshot.productionTasks.find((row: { lotId: string }) => row.lotId === lot.id)
    await openProduction(first)
    const firstProduction = first.getByRole('dialog', { name: 'Производство дрипов' })
    const button = firstProduction.locator('.lot-panel').filter({ hasText: employeeName }).getByRole('button', { name: 'Внести выпуск' })
    await button.click()
    const release = first.getByRole('dialog', { name: 'Внести выпуск' })
    await release.getByLabel('Фактическое количество, шт.').fill('10')
    await release.getByLabel('Ответственный').selectOption({ label: employeeName + ' Тест' })
    await release.getByRole('button', { name: 'Отправить на сток' }).click()
    await expect(release).toHaveCount(0)
    await goTo(second, 'Сток')
    await expect(second.getByText(employeeName, { exact: false }).first()).toBeVisible({ timeout: 12000 })

    const input = { id: randomUUID(), country: lot.country, coffeeName: lot.name, inventoryLotId: lot.id, formatId: 'drip', quantityPerSet: 1 }
    expect((await command(admin.request, 'addManualComposition', ['limit', [input], set.id])).status()).toBe(200)
    const work = await (await admin.request.get('/api/repository/snapshot')).json()
    const composition = work.manualCompositions.find((row: { items: Array<{ inventoryLotId: string }> }) => row.items.some(item => item.inventoryLotId === lot.id))
    const firstPlan = await command(admin.request, 'createAssemblyPlan', [[{ composition, quantity: 10 }]])
    const secondPlan = await command(operator.request, 'createAssemblyPlan', [[{ composition, quantity: 10 }]])
    expect(firstPlan.status()).toBe(200)
    expect(secondPlan.status()).toBe(200)
    const plans = await Promise.all([firstPlan.json(), secondPlan.json()])
    const confirmed = await Promise.all([
      command(admin.request, 'confirmAssemblyPlan', [plans[0]]),
      command(operator.request, 'confirmAssemblyPlan', [plans[1]]),
    ])
    expect(confirmed.map(result => result.status()).sort()).toEqual([200, 422])
    const shared = await (await operator.request.get('/api/repository/snapshot')).json()
    expect(shared.productionEntries.find((row: { taskId: string }) => row.taskId === task.id).quantity).toBe(10)
    expect(shared.inventory.find((row: { sourceLotId: string }) => row.sourceLotId === lot.id).reserved).toBe(10)
    const winner = plans[confirmed.findIndex(result => result.ok())]
    const assembly = shared.assemblyTasks.find((row: { planId: string }) => row.planId === winner)
    const worker = await employee.json()
    expect((await command(admin.request, 'reportAssembly', [assembly.id, worker.id, 10])).status()).toBe(200)
    expect((await command(admin.request, 'closeProductionDay')).status()).toBe(200)
    const archived = await (await admin.request.get('/api/repository/snapshot')).json()
    expect(archived.dailyReports.some((row: { assembled: Array<{ taskId: string }> }) => row.assembled.some(entry => entry.taskId === assembly.id))).toBe(true)
    expect(archived.inventory.find((row: { sourceLotId: string }) => row.sourceLotId === lot.id).quantity).toBe(0)
    expect(shared.settings).not.toHaveProperty('adminPassword')
    expect(await first.evaluate(async () => (await indexedDB.databases()).map(database => database.name))).not.toContain('drip-girl-production')

    await closeDialogs(first)
    await first.getByRole('link', { name: 'Админпанель' }).click()
    await first.evaluate(() => { (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker = 'kept' })
    await first.getByRole('button', { name: 'Вернуться к оператору', exact: true }).click()
    await expect(first).toHaveURL(/\/today$/)
    await expect(first.locator('.role-status')).toContainText('Текущая роль: Оператор')
    await expect(first.getByRole('button', { name: 'Войти как администратор', exact: true })).toBeVisible()
    expect(await first.evaluate(() => (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker)).toBe('kept')
    expect((await command(operator.request, 'exportServerBackup')).status()).toBe(403)
  } finally {
    await Promise.all([operator.close(), admin.close()])
  }
})

test('CSV сохраняется на сервере только администратором и с актуальным предпросмотром', async ({ browser }) => {
  const operator = await browser.newContext({ baseURL: base })
  const admin = await browser.newContext({ baseURL: base })
  try {
    const operatorPage = await operator.newPage()
    await openAs(operatorPage, 'operator')
    await operatorPage.goto('/admin?section=moysklad')
    await expect(operatorPage).toHaveURL(/\/today$/)
    await openAs(await admin.newPage(), 'admin')
    const connection = { id: randomUUID(), url: 'Локальный CSV', selectedSheets: [] }
    const composition = {
      id: randomUUID(), sheetConnectionId: connection.id, sheetName: '×16', sheetGid: '16',
      column: 2, kind: 'x16', name: 'Тестовый набор из CSV', enabled: true, importedAt: new Date().toISOString(),
      items: Array.from({ length: 4 }, (_, index) => ({
        id: randomUUID(), country: 'Приёмка', coffeeName: 'Лот ' + (index + 1), formatId: 'drip', quantityPerSet: 4,
      })),
    }
    const args = [connection, null, [{ action: 'add', composition }]]
    expect((await command(operator.request, 'saveCsvCompositions', args)).status()).toBe(403)
    const saved = await command(admin.request, 'saveCsvCompositions', args)
    expect(saved.status()).toBe(200)
    expect(await saved.json()).toEqual({ added: 1, updated: 0, skipped: 0 })
    expect((await command(admin.request, 'saveCsvCompositions', args)).status()).toBe(422)
    const snapshot = await (await admin.request.get('/api/repository/snapshot')).json()
    const matches = snapshot.importedCompositions.filter((row: { sheetConnectionId: string }) => row.sheetConnectionId === connection.id)
    expect(matches).toHaveLength(1)
    expect(matches[0].items).toEqual(composition.items)
  } finally {
    await Promise.all([operator.close(), admin.close()])
  }
})
