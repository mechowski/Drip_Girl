import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acceptedSkuQuantity, checkMoySkladConnection, createMoySkladSetForecastReader, createSetForecastJob, createStockService, fetchMoySkladCatalog, fetchMoySkladStock, previewMoySkladSource, readMoySkladHistory, readMoySkladStoreNames, validateConfig } from './moysklad.mjs'
import { createPool } from './db.mjs'
import { createRepositoryApi } from './repository-api.mjs'
import { parseTrustProxy, validateServerAuth } from './auth-config.mjs'
import { expectedSchemaVersion, listMigrations, schemaStatus } from './schema.mjs'

const root = fileURLToPath(new URL('../dist', import.meta.url))
const html = await readFile(resolve(root, 'index.html'), 'utf8')
const token = process.env.MOYSKLAD_TOKEN
const configPath = process.env.MOYSKLAD_CONFIG
const stock = token && configPath ? await createStockService({
  readStock: (() => {
    let config
    return async () => {
      config ??= validateConfig(JSON.parse(await readFile(configPath, 'utf8')))
      return fetchMoySkladStock(config, token)
    }
  })(),
  cachePath: process.env.MOYSKLAD_CACHE ?? 'moysklad.cache.local',
}) : undefined

const baseIndex = stock ? html.replace('</head>', '<meta name="drip-girl-moysklad" content="enabled"></head>') : html
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.json': 'application/json' }

const expectedSchema = expectedSchemaVersion(await listMigrations())
const pool = process.env.DATABASE_URL ? createPool(process.env.DATABASE_URL) : undefined

async function health() {
  if (!pool) return { code: 200, body: { status: 'ok', database: 'disabled' } }
  try {
    const { rows } = await pool.query('SELECT max(version) AS version FROM schema_migrations')
    const status = schemaStatus(rows[0]?.version ?? 0, expectedSchema)
    if (!status.ready) return { code: 503, body: { status: 'error', database: 'up', ...status } }
    return { code: 200, body: { status: 'ok', database: 'up', ...status } }
  } catch (error) {
    console.error('Проверка базы данных:', error.message)
    return { code: 503, body: { status: 'error', database: 'down' } }
  }
}

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://docs.google.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
}

function json(res, status, body) {
  res.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body !== undefined ? JSON.stringify(body) : undefined)
}

const operatorPassword = process.env.DRIP_OPERATOR_PASSWORD
const adminPassword = process.env.DRIP_ADMIN_PASSWORD
const origin = process.env.APP_ORIGIN ?? `http://localhost:${process.env.PORT ?? 3000}`
const passwordless = process.env.DRIP_PASSWORDLESS_ROLES === '1'
let repositoryApi
let stopServerIntegrations
const serverStorage = process.env.DRIP_STORAGE_MODE === 'server' || Boolean(operatorPassword || adminPassword) || passwordless
if (serverStorage) {
  if (!pool) throw new Error('Для серверного хранения нужен DATABASE_URL')
  validateServerAuth({ origin, passwordless, operatorPassword, adminPassword })
  const repository = await import('../server-dist/repository.mjs')
  const store = repository.configureStore(pool)
  await repository.migrateStoredData()
  const refreshMoySklad = async (force = true) => {
    if (!stock) throw new Error('Серверное подключение МоегоСклада не настроено')
    if ((await repository.readAppSnapshot()).settings.moySkladSkuSnapshot) return
    const snapshot = force ? await stock.refresh() : stock.latest()
    if (snapshot) await repository.applyMoySkladSnapshot(snapshot)
  }
  let refreshing = false
  const refreshSheets = async () => {
    if (refreshing) return
    refreshing = true
    try {
      const connections = await store.transaction('r', () => store.sheetConnections.toArray())
      const connection = repository.currentSheetConnection(connections)
      if (connection?.sheetFormats && connection.selectedSheets.every(selection => connection.sheetFormats[selection.match(/::(-?\d+)$/)?.[1]]) && repository.isSheetRefreshDue(connection)) await repository.refreshPublicSheets(connection, connection)
    } finally { refreshing = false }
  }
  const report = error => console.error('Интеграции:', error.message)
  const sync = () => { void refreshSheets().catch(report) }
  const sheetTimer = setInterval(sync, 60_000).unref()
  sync()
  const refreshCatalog = async () => {
    const startedAt = new Date().toISOString()
    const { settings } = await repository.readAppSnapshot()
    const products = await fetchMoySkladCatalog(settings.moySkladSources, token)
    return store.transaction('rw', async () => {
      const current = (await repository.readAppSnapshot()).settings
      if (JSON.stringify(current.moySkladSources) !== JSON.stringify(settings.moySkladSources)) {
        throw new Error('Источники изменились во время загрузки. Обновите словарь ещё раз.')
      }
      if (current.moySkladCatalog?.updatedAt >= startedAt) return current.moySkladCatalog.products.filter(row => row.active).length
      const received = new Set(products.map(row => row.id))
      const missing = (current.moySkladCatalog?.products ?? []).filter(row => !received.has(row.id))
      await repository.updateSettings({ moySkladCatalog: {
        updatedAt: new Date().toISOString(), products: [...products, ...missing.map(row => ({ ...row, active: false }))],
      } })
      return products.length
    })
  }
  const loadSkuStock = async () => {
    const startedAt = new Date().toISOString()
    const { settings } = await repository.readAppSnapshot()
    const sources = Object.values(settings.moySkladSources ?? {}).filter(source => source.groups.length && source.storeIds.length)
    if (!sources.length) throw new Error('Выберите склады хотя бы для одной категории в настройках МоегоСклада')
    const storeNames = await readMoySkladStoreNames([...new Set(sources.flatMap(source => source.storeIds))], token).catch(() => new Map())
    const rowsById = new Map()
    for (const source of sources) {
      for (const row of await previewMoySkladSource(source, token, fetch, storeNames)) {
        const quantity = acceptedSkuQuantity(row, settings.moySkladUnitsPerItem?.[row.id])
        if (rowsById.has(row.id)) throw new Error('Один товар вошёл в две категории. Разведите группы по категориям источников.')
        rowsById.set(row.id, { id: row.id, quantity, unit: row.unit, stores: row.stores })
      }
    }
    if (!rowsById.size) throw new Error('В выбранных группах и складах нет товаров для снимка')
    const snapshot = {
      startedAt, fetchedAt: new Date().toISOString(), scope: repository.moySkladStockScope(settings),
      rows: [...rowsById.values()],
    }
    let refreshError
    try {
      await repository.acceptMoySkladSkuSnapshot(snapshot, settings)
    } catch (error) {
      if (!(error instanceof repository.MoySkladSnapshotRejected)) throw error
      // Неполный или конфликтный снимок не меняет учёт: сохраняем прежние принятые
      // остатки и отдаём наблюдаемые по-складовые значения отдельно.
      refreshError = error.message
    }
    const report = await repository.readMoySkladSkuStock(refreshError
      ? snapshot
      : undefined)
    return { ...report, refreshError }
  }
  let stockRequest
  const refreshSkuStock = () => {
    stockRequest ??= loadSkuStock().finally(() => { stockRequest = undefined })
    return stockRequest
  }
  const updateStock = async () => {
    const { settings } = await repository.readAppSnapshot()
    const sources = Object.values(settings.moySkladSources ?? {})
    if (token && sources.some(source => source.groups.length && source.storeIds.length)) {
      const { refreshError } = await refreshSkuStock()
      if (refreshError) throw new Error(refreshError)
    } else if (stock) await refreshMoySklad()
  }
  const syncStock = () => { void updateStock().catch(report) }
  const stockTimer = token ? setInterval(syncStock, 3_600_000).unref() : undefined
  if (token) syncStock()
  stopServerIntegrations = () => { clearInterval(sheetTimer); clearInterval(stockTimer) }
  const forecastSets = createMoySkladSetForecastReader({ token })
  const forecastScope = settings => JSON.stringify([repository.moySkladStockScope(settings), settings.moySkladCatalog?.updatedAt])
  const forecastJob = createSetForecastJob()
  const readForecastSettings = async () => (await store.transaction('r', () => store.settings.get('settings'))) ?? {}
  const calculateForecast = (settings, onStage) => forecastSets(settings, async () => {
    const current = await repository.readAppSnapshot()
    if (forecastScope(current.settings) !== forecastScope(settings)) {
      throw new Error('Настройки изменились. Обновите прогноз ещё раз.')
    }
    return new Map(repository.moySkladSkuReport(current).rows.map(row => [row.id, row.reserved]))
  }, onStage)
  const readSetForecast = async () => calculateForecast(await readForecastSettings())
  const readSetForecastStatus = async (refresh) => {
    const settings = await readForecastSettings()
    return forecastJob(forecastScope(settings), onStage => calculateForecast(settings, onStage), refresh)
  }
  repositoryApi = createRepositoryApi({
    pool, repository, store, json, origin, passwordless, operatorPassword, adminPassword,
    assemblyReadToken: process.env.DRIP_ASSEMBLY_READ_TOKEN,
    trustProxy: parseTrustProxy(process.env.DRIP_TRUST_PROXY),
    refreshMoySklad,
    refreshCatalog, refreshSkuStock, readSetForecast, readSetForecastStatus,
    readHistory: async options => readMoySkladHistory(options, (await repository.readAppSnapshot()).settings, token),
    checkMoySklad: () => checkMoySkladConnection(token),
    previewMoySklad: source => previewMoySkladSource(source, token),
  })
}

const index = repositoryApi
  ? baseIndex.replace('</head>', `<meta name="drip-girl-storage" content="server">${passwordless ? '<meta name="drip-girl-passwordless" content="enabled">' : ''}</head>`)
  : baseIndex

const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)
    if (pathname.startsWith('/api/repository/')) {
      if (repositoryApi) return await repositoryApi(req, res, pathname)
      return json(res, 503, { error: 'Серверное хранилище не настроено' })
    }
    if (pathname === '/api/health') {
      if (req.method !== 'GET') return json(res, 405, { error: 'Метод не поддерживается' })
      const { code, body } = await health()
      return json(res, code, body)
    }
    if (pathname === '/api/moysklad/stock') {
      if (repositoryApi) return json(res, 404, { error: 'Маршрут недоступен в серверном режиме' })
      if (req.method === 'GET') {
        const snapshot = stock?.latest()
        return snapshot ? json(res, 200, snapshot) : json(res, 204)
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'Метод не поддерживается' })
      if (req.headers['sec-fetch-site'] === 'cross-site' || !req.headers.origin || new URL(req.headers.origin).host !== req.headers.host) {
        return json(res, 403, { error: 'Обновите сток из приложения' })
      }
      if (!stock) return json(res, 503, { error: 'Серверное подключение МоегоСклада не настроено' })
      try { return json(res, 200, await stock.refresh()) } catch (error) {
        return json(res, 502, { error: error instanceof Error ? error.message : 'Не удалось обновить остатки' })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405)
    const path = resolve(root, `.${pathname}`)
    if (path !== root && !path.startsWith(root + sep)) return json(res, 404)
    if (extname(pathname)) {
      const body = await readFile(path).catch(() => undefined)
      if (!body) return json(res, 404)
      res.writeHead(200, { ...securityHeaders, 'Content-Type': mime[extname(pathname)] ?? 'application/octet-stream' })
      return res.end(req.method === 'HEAD' ? undefined : body)
    }
    res.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
    res.end(req.method === 'HEAD' ? undefined : index)
  } catch {
    json(res, 400, { error: 'Некорректный запрос' })
  }
})

const stop = !repositoryApi && stock?.start((error) => console.error('МойСклад:', error.message))
server.on('close', () => { if (stop) stop(); stopServerIntegrations?.(); void pool?.end() })
server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1')
