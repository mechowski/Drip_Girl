import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { catalogProduct, chooseCatalogProduct } from './catalog-fixture'
import { addCalendarDays, workshopToday } from '../src/domain/workshopDay'
import { SCHEMA_VERSION } from '../src/domain/types'
import { closeDialogs, goTo, loginAsRole, openProduction } from './navigation'

const base = process.env.DRIP_SERVER_TEST_URL
test.skip(!base, 'Требуется отдельная пустая БД Docker для приёмки')
test.use({ baseURL: base })

async function openAs(page: Page, role: 'operator' | 'admin') {
  await page.goto('/')
  await loginAsRole(page, role)
  await expect(page).toHaveURL(/\/today$/)
  await expect(page.getByRole('button', { name: 'Выйти', exact: true })).toBeVisible()
}

function command(request: APIRequestContext, name: string, args: unknown[] = [], key = randomUUID()) {
  return request.post('/api/repository/command/' + name, {
    data: args, headers: { Origin: new URL(base!).origin, 'Idempotency-Key': key },
  })
}

test('два профиля видят выпуск, а последний остаток резервируется один раз', async ({ browser }) => {
  const operator = await browser.newContext({ baseURL: base })
  const admin = await browser.newContext({ baseURL: base })
  const secondAdmin = await browser.newContext({ baseURL: base })
  try {
    const first = await operator.newPage()
    const second = await admin.newPage()
    await openAs(first, 'operator')
    await openAs(second, 'admin')
    const firstTheme = await first.locator('html').evaluate(node => node.classList.contains('dark'))
    const secondTheme = await second.locator('html').evaluate(node => node.classList.contains('dark'))
    await first.getByRole('button', { name: firstTheme ? 'Включить светлую тему' : 'Включить тёмную тему' }).click()
    await first.reload()
    await expect(first.getByRole('button', { name: firstTheme ? 'Включить тёмную тему' : 'Включить светлую тему' })).toBeVisible()
    await second.reload()
    await expect(second.getByRole('button', { name: secondTheme ? 'Включить светлую тему' : 'Включить тёмную тему' })).toBeVisible()
    expect((await operator.request.post('/api/repository/login', { data: { role: 'admin' } })).status()).toBe(403)
    await second.goto('/admin?section=moysklad')
    await expect(second.getByRole('heading', { name: 'Группы и склады для остатков' })).toBeVisible()
    await second.reload()
    await expect(second.getByRole('heading', { name: 'Группы и склады для остатков' })).toBeVisible()
    await openProduction(second)
    const employeeName = randomUUID().slice(0, 10)
    const drip = catalogProduct(employeeName, 'drips')
    const set = catalogProduct('Проверка ' + employeeName, 'sets')
    const empty = await (await command(admin.request, 'exportServerBackup')).json()
    expect(empty.schemaVersion).toBe(SCHEMA_VERSION)
    empty.data.settings[0].moySkladCatalog = { updatedAt: new Date().toISOString(), products: [drip, set] }
    expect((await command(operator.request, 'importServerBackup', [empty])).status()).toBe(403)
    expect((await command(admin.request, 'importServerBackup', [{ ...empty, data: {} }])).status()).toBe(422)
    const importKey = randomUUID()
    expect((await command(admin.request, 'importServerBackup', [empty], importKey)).status()).toBe(200)
    expect((await command(admin.request, 'importServerBackup', [empty], importKey)).status()).toBe(200)
    expect((await command(admin.request, 'importServerBackup', [empty])).status()).toBe(422)

    await first.evaluate(() => { (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker = 'kept' })
    await loginAsRole(first, 'admin')
    await expect(first.getByRole('link', { name: 'Админка' })).toBeVisible()
    expect(await first.evaluate(() => (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker)).toBe('kept')
    const employee = await command(admin.request, 'addEmployee', ['Тест', employeeName])
    expect(employee.status()).toBe(200)

    await first.getByRole('link', { name: 'Новый лот', exact: true }).click()
    const dialog = first.getByRole('dialog', { name: 'Новый лот' })
    await chooseCatalogProduct(dialog, 'Товар МоегоСклада', employeeName)
    await dialog.getByLabel('Дата обжарки').fill('2025-10-06')
    await dialog.getByLabel('Вес после обжарки, кг').fill('0.121')
    await dialog.getByLabel('Назначение 1', { exact: true }).selectOption('limit')
    await dialog.getByRole('button', { name: 'Создать лот и задачи' }).click()
    await expect(dialog).toHaveCount(0)
    const production = second.getByRole('dialog', { name: 'Производство дрипов' })
    await expect(production.getByRole('heading', { name: employeeName })).toBeVisible({ timeout: 12000 })

    const snapshot = await (await admin.request.get('/api/repository/snapshot')).json()
    const lot = snapshot.lots.find((row: { name: string }) => row.name === employeeName)
    const task = snapshot.productionTasks.find((row: { lotId: string }) => row.lotId === lot.id)
    await closeDialogs(first)
    await loginAsRole(first, 'operator')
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

    const input = { id: randomUUID(), country: lot.country, coffeeName: lot.name, moySkladProductId: drip.id, formatId: 'drip', quantityPerSet: 1 }
    expect((await command(admin.request, 'addManualComposition', ['limit', [input], set.id])).status()).toBe(200)
    const work = await (await admin.request.get('/api/repository/snapshot')).json()
    const composition = work.manualCompositions.find((row: { moySkladProductId: string }) => row.moySkladProductId === set.id)
    expect(composition?.items).toEqual([input])
    await openAs(await secondAdmin.newPage(), 'admin')
    expect((await command(operator.request, 'createAssemblyPlan', [[{ composition, quantity: 10 }]])).status()).toBe(403)
    const firstPlan = await command(admin.request, 'createAssemblyPlan', [[{ composition, quantity: 10 }]])
    const secondPlan = await command(secondAdmin.request, 'createAssemblyPlan', [[{ composition, quantity: 10 }]])
    expect(firstPlan.status()).toBe(200)
    expect(secondPlan.status()).toBe(200)
    const plans = await Promise.all([firstPlan.json(), secondPlan.json()])
    expect((await command(operator.request, 'confirmAssemblyPlan', [plans[0]])).status()).toBe(403)
    const clients = [admin.request, secondAdmin.request]
    const operationKeys = [randomUUID(), randomUUID()]
    const confirmed = await Promise.all(clients.map((client, index) =>
      command(client, 'confirmAssemblyPlan', [plans[index]], operationKeys[index])))
    expect(confirmed.map(result => result.status()).sort()).toEqual([200, 422])
    const rejected = confirmed.findIndex(result => !result.ok())
    expect((await command(clients[rejected], 'confirmAssemblyPlan', [plans[rejected]], operationKeys[rejected])).status()).toBe(422)
    const shared = await (await operator.request.get('/api/repository/snapshot')).json()
    expect(shared.productionEntries.find((row: { taskId: string }) => row.taskId === task.id).quantity).toBe(10)
    expect(shared.inventory.find((row: { sourceLotId: string }) => row.sourceLotId === lot.id).reserved).toBe(10)
    const winner = plans[confirmed.findIndex(result => result.ok())]
    const assembly = shared.assemblyTasks.find((row: { planId: string }) => row.planId === winner)
    const pending = shared.assemblyTasks.find((row: { planId: string }) => row.planId === plans[rejected])
    expect(pending.status).toBe('pending')
    expect(shared.reservations.filter((row: { assemblyTaskId: string }) => row.assemblyTaskId === pending.id)).toHaveLength(0)
    expect(shared.warnings.filter((row: { taskId?: string; type: string }) => row.taskId === pending.id && row.type === 'shortage')).toHaveLength(1)
    const worker = await employee.json()
    const key = randomUUID()
    const yesterday = addCalendarDays(workshopToday(), -1)
    const args = [assembly.id, worker.id, 4, '', false, yesterday]
    const firstReport = await command(operator.request, 'reportAssembly', args, key)
    expect(firstReport.status()).toBe(200)
    const report = await firstReport.json()
    const retry = await command(operator.request, 'reportAssembly', args, key)
    expect(await retry.json()).toEqual(report)
    expect((await command(operator.request, 'reportAssembly', [assembly.id, worker.id, 3], key)).status()).toBe(409)
    const partial = await (await admin.request.get('/api/repository/snapshot')).json()
    expect(partial.assemblyReports).toHaveLength(1)
    expect(partial.assemblyReports[0].productionDate).toBe(yesterday)
    const event = partial.auditEvents.find((row: { action: string }) => row.action === 'report')
    expect(event.actor).toEqual({ role: 'operator', sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(partial.inventoryTransactions.filter((row: { type: string }) => row.type === 'consume')).toHaveLength(1)
    expect(partial.inventory[0]).toMatchObject({ quantity: 6, reserved: 6 })
    const readKey = process.env.DRIP_ASSEMBLY_READ_TOKEN
    async function readDay(date: string) {
      const result = await operator.request.get('/api/repository/v1/assembly-reports?date=' + date, {
        headers: { Authorization: 'Bearer ' + readKey },
      })
      expect(result.status()).toBe(200)
      return result.json()
    }
    if (readKey) {
      expect((await readDay(yesterday)).reports).toEqual([{ id: report.id, taskId: assembly.id, quantity: 4 }])
    }
    const fix = [report.id, 2, 'Пересчёт', { expectedQuantity: 4 }]
    expect((await command(operator.request, 'correctAssemblyReport', fix)).status()).toBe(403)
    expect((await command(admin.request, 'correctAssemblyReport', fix)).status()).toBe(200)
    expect((await command(operator.request, 'reportAssembly', [assembly.id, worker.id, 8])).status()).toBe(200)
    expect([403, 422]).toContain((await command(admin.request, 'closeProductionDay')).status())
    expect((await command(admin.request, 'closeProductionDay')).status()).toBe(422)
    const archived = await (await admin.request.get('/api/repository/snapshot')).json()
    if (readKey) {
      expect((await readDay(yesterday)).reports).toEqual([
        { id: report.id, taskId: assembly.id, quantity: 2, correctedAt: expect.any(String) },
      ])
      expect((await readDay(workshopToday())).reports).toEqual([
        { id: expect.any(String), taskId: assembly.id, quantity: 8 },
      ])
    }
    expect(archived.assemblyReports).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: report.id, quantity: 2, productionDate: yesterday }),
      expect.objectContaining({ taskId: assembly.id, quantity: 8, productionDate: workshopToday() }),
    ]))
    expect(archived.dailyReports.some((row: { assembled: Array<{ taskId: string }> }) => row.assembled.some(entry => entry.taskId === assembly.id))).toBe(false)
    expect(archived.inventory.find((row: { sourceLotId: string }) => row.sourceLotId === lot.id).quantity).toBe(0)
    expect(shared.settings).not.toHaveProperty('adminPassword')
    expect(await first.evaluate(async () => (await indexedDB.databases()).map(database => database.name))).not.toContain('drip-girl-production')

    await closeDialogs(first)
    await loginAsRole(first, 'admin')
    await first.getByRole('link', { name: 'Админка' }).click()
    await first.evaluate(() => { (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker = 'kept' })
    await loginAsRole(first, 'operator')
    await expect(first).toHaveURL(/\/today$/)
    await expect(first.locator('.role-status')).toContainText('Текущая роль: Оператор')
    await expect(first.getByRole('button', { name: 'Выйти', exact: true })).toBeVisible()
    expect(await first.evaluate(() => (window as unknown as { roleSwitchMarker?: string }).roleSwitchMarker)).toBe('kept')
    expect((await command(operator.request, 'exportServerBackup')).status()).toBe(403)
  } finally {
    await Promise.all([operator.close(), admin.close(), secondAdmin.close()])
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
