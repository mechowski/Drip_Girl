import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'

export const HOUR = 60 * 60 * 1000
const endpoint = 'https://api.moysklad.ru/api/remap/1.2/report/stock/bystore/current'
const externalId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const formats = new Set(['drip', 'mega', 'smol30', 'smol60'])

export function validateConfig(config) {
  if (config?.accounting !== 'physical-excludes-local-movements' || !Array.isArray(config.stores) ||
    !config.stores.length || config.stores.some((id) => typeof id !== 'string' || !externalId.test(id)) ||
    !Array.isArray(config.items) || !config.items.length) {
    throw new Error('Укажите склады, сопоставления и проверенный режим учёта МоегоСклада')
  }
  const sources = new Set()
  const targets = new Set()
  for (const row of config.items) {
    if (!row || typeof row.assortmentId !== 'string' || !externalId.test(row.assortmentId) ||
      typeof row.lotId !== 'string' || !row.lotId.trim() || !formats.has(row.formatId) ||
      typeof row.purpose !== 'string' || !row.purpose.trim() || !Number.isSafeInteger(row.unitsPerItem) || row.unitsPerItem < 1) {
      throw new Error('Некорректное сопоставление товара, лота, формата или единицы МоегоСклада')
    }
    const target = JSON.stringify([row.lotId, row.formatId, row.purpose])
    if (sources.has(row.assortmentId) || targets.has(target)) throw new Error('Повторное сопоставление товара или лота')
    sources.add(row.assortmentId)
    targets.add(target)
  }
  return config
}

export async function fetchMoySkladStock(config, token, fetchImpl = fetch) {
  const url = new URL(endpoint)
  url.searchParams.set('stockType', 'stock')
  url.searchParams.set('include', 'zeroLines')
  url.searchParams.set('withRecalculate', 'true')
  url.searchParams.set('filter', `storeId=${config.stores.join(',')}`)
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip', Accept: 'application/json;charset=utf-8' },
    signal: AbortSignal.timeout(20_000), redirect: 'error',
  })
  if (!response.ok) throw new Error(`МойСклад вернул ошибку HTTP ${response.status}`)
  const raw = await response.json()
  if (!Array.isArray(raw)) throw new Error('Неизвестный формат отчёта об остатках МоегоСклада')
  const stores = new Set(config.stores)
  const items = new Set(config.items.map(({ assortmentId }) => assortmentId))
  const seen = new Set()
  const totals = new Map()
  for (const row of raw) {
    if (!items.has(row?.assortmentId) || !stores.has(row.storeId)) continue
    const key = JSON.stringify([row.assortmentId, row.storeId])
    if (seen.has(key) || !Number.isFinite(row.stock) || row.stock < 0) throw new Error('Остатки МоегоСклада содержат дубли или некорректные значения')
    seen.add(key)
    totals.set(row.assortmentId, (totals.get(row.assortmentId) ?? 0) + row.stock)
  }
  return config.items.map(({ assortmentId, lotId, formatId, purpose, unitsPerItem }) => {
    const quantity = (totals.get(assortmentId) ?? 0) * unitsPerItem
    if (!Number.isSafeInteger(quantity)) throw new Error('Остаток не переводится в целое число дрипов')
    return { lotId, formatId, purpose, quantity }
  })
}

export async function createStockService({ readStock, cachePath, now = () => new Date(), schedule = setInterval, cancelSchedule = clearInterval }) {
  let latest
  let pending
  if (cachePath) {
    try {
      latest = JSON.parse(await readFile(cachePath, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
  }
  async function load() {
    const startedAt = now().toISOString()
    const rows = await readStock()
    const snapshot = { id: randomUUID(), startedAt, fetchedAt: now().toISOString(), rows }
    if (cachePath) {
      const temporary = `${cachePath}.tmp`
      await writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600 })
      await rename(temporary, cachePath)
    }
    latest = snapshot
    return snapshot
  }
  function refresh() {
    if (!pending) pending = load().finally(() => { pending = undefined })
    return pending
  }
  function start(onError) {
    void refresh().catch(onError)
    const timer = schedule(() => { void refresh().catch(onError) }, HOUR)
    return () => cancelSchedule(timer)
  }
  return { refresh, start, latest: () => latest }
}

export class MoySkladConnectionError extends Error {}

const apiOrigin = 'https://api.moysklad.ru'

async function readMoySklad(url, token, fetchImpl, extraHeaders = {}) {
  let response
  try {
    response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip', Accept: 'application/json;charset=utf-8', ...extraHeaders },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw new MoySkladConnectionError('Нет связи с МоимСкладом')
  }
  if (response.status === 401) throw new MoySkladConnectionError('МойСклад не принял токен')
  if (response.status === 403) throw new MoySkladConnectionError('У токена нет доступа к запрошенным данным МоегоСклада')
  if (response.status === 400) {
    const body = await response.json().catch(() => null)
    const codes = Array.isArray(body?.errors)
      ? [...new Set(body.errors.map(row => row?.code).filter(Number.isSafeInteger))].slice(0, 5)
      : []
    throw new MoySkladConnectionError(`МойСклад вернул HTTP 400 (${url.pathname})${codes.length ? `, коды: ${codes.join(', ')}` : ''}`)
  }
  if (response.status === 429) throw new MoySkladConnectionError('МойСклад ограничил частоту запросов. Повторите позже.')
  if (!response.ok) throw new MoySkladConnectionError(`МойСклад вернул ошибку HTTP ${response.status}`)
  return response
}

async function readPages(entity, token, fetchImpl, params = {}, headers = {}) {
  const report = entity.startsWith('report/')
  const path = '/api/remap/1.2/' + (report ? entity : 'entity/' + entity)
  let url = new URL(path, apiOrigin)
  url.search = new URLSearchParams({ limit: '100', ...params })
  const visited = new Set()
  const result = []
  while (url) {
    if (url.origin !== apiOrigin || url.pathname !== path || visited.has(url.href)) {
      throw new MoySkladConnectionError('МойСклад вернул некорректную ссылку следующей страницы')
    }
    visited.add(url.href)
    const response = await readMoySklad(url, token, fetchImpl, headers)
    const page = await response.json().catch(() => null)
    if (!Array.isArray(page?.rows) || (!report && page.rows.some(row => !externalId.test(row?.id) || typeof row.name !== 'string'))) {
      throw new MoySkladConnectionError('МойСклад вернул некорректный справочник')
    }
    for (const row of page.rows) result.push(row)
    try { url = page.meta?.nextHref ? new URL(page.meta.nextHref, url) : null }
    catch { throw new MoySkladConnectionError('МойСклад вернул некорректную ссылку следующей страницы') }
  }
  return result
}

export async function checkMoySkladConnection(token, fetchImpl = fetch) {
  if (!token?.trim()) throw new MoySkladConnectionError('Задайте MOYSKLAD_TOKEN в локальном .env и перезапустите приложение')
  const directory = rows => rows.map(({ id, name, pathName }) => ({ id, name, path: [pathName, name].filter(Boolean).join('/') }))
  const groups = directory(await readPages('productfolder', token, fetchImpl))
  const stores = directory(await readPages('store', token, fetchImpl))
  return { groups, stores }
}

async function readCatalogGroup(source, token, fetchImpl) {
  if (!token?.trim()) throw new MoySkladConnectionError('Задайте MOYSKLAD_TOKEN в локальном .env и перезапустите приложение')
  if (!source?.groups?.length) throw new MoySkladConnectionError('Выберите хотя бы одну группу')
  if (!Array.isArray(source.groups) || !Array.isArray(source.storeIds) ||
      source.groups.some(group => typeof group?.id !== 'string' || !externalId.test(group.id) || typeof group.includeSubgroups !== 'boolean') ||
      source.storeIds.some(id => typeof id !== 'string' || !externalId.test(id))) {
    throw new MoySkladConnectionError('Некорректный выбор групп или складов')
  }
  const products = new Map()
  for (const { id, includeSubgroups } of source.groups) {
    const folder = apiOrigin + '/api/remap/1.2/entity/productfolder/' + id
    const rows = await readPages('assortment', token, fetchImpl, {
      filter: `productFolder=${folder};archived=false;withSubFolders=${includeSubgroups}`,
      expand: 'uom',
    })
    for (const row of rows) if (row.archived !== true) products.set(row.id, row)
  }
  return [...products.values()].map(row => ({
    id: row.id, name: row.name, article: row.article ?? row.code ?? '', unit: row.uom?.name ?? '',
    group: row.pathName ?? '', type: row.meta?.type ?? '',
  }))
}

export async function fetchMoySkladCatalog(sources, token, fetchImpl = fetch) {
  const catalog = new Map()
  if (!sources || !['drips', 'sets'].some(kind => sources[kind]?.groups.length)) {
    throw new MoySkladConnectionError('Сохраните группы в настройках МоегоСклада')
  }
  for (const kind of ['drips', 'sets']) {
    if (!sources[kind]?.groups.length) continue
    for (const item of await readCatalogGroup(sources[kind], token, fetchImpl)) {
      const categories = [...(catalog.get(item.id)?.categories ?? []), kind]
      catalog.set(item.id, { ...item, categories, active: true })
    }
  }
  return [...catalog.values()]
}

export async function readMoySkladStoreNames(storeIds, token, fetchImpl = fetch) {
  if (!token?.trim()) throw new MoySkladConnectionError('Задайте MOYSKLAD_TOKEN в локальном .env и перезапустите приложение')
  const rows = await readPages('store', token, fetchImpl)
  const byId = new Map(rows.map(row => [row.id, row.name]))
  return new Map(storeIds.map(id => [id, byId.get(id) ?? id]))
}

export async function previewMoySkladSource(source, token, fetchImpl = fetch, storeNames) {
  if (!source?.storeIds?.length) throw new MoySkladConnectionError('Выберите хотя бы один склад')
  const rows = await readCatalogGroup(source, token, fetchImpl)
  if (!rows.length) return []
  const products = new Set(rows.map(row => row.id))
  const url = new URL(endpoint)
  url.search = new URLSearchParams({ stockType: 'stock', include: 'zeroLines', withRecalculate: 'true', filter: `storeId=${source.storeIds.join(',')}` })
  const response = await readMoySklad(url, token, fetchImpl)
  const stock = await response.json().catch(() => null)
  if (!Array.isArray(stock)) throw new MoySkladConnectionError('Неизвестный формат отчёта об остатках МоегоСклада')
  const selected = new Set(source.storeIds)
  const totals = new Map()
  const seen = new Set()
  const byStore = new Map()
  for (const row of stock) {
    if (!products.has(row?.assortmentId) || !selected.has(row.storeId)) continue
    const key = row.assortmentId + '/' + row.storeId
    if (!Number.isFinite(row.stock) || seen.has(key)) {
      throw new MoySkladConnectionError('В отчёте есть дубли или неизвестные значения остатков')
    }
    seen.add(key)
    const current = totals.get(row.assortmentId) ?? { quantity: 0, rows: 0 }
    totals.set(row.assortmentId, { quantity: current.quantity + row.stock, rows: current.rows + 1 })
    let stores = byStore.get(row.assortmentId)
    if (!stores) byStore.set(row.assortmentId, stores = new Map())
    stores.set(row.storeId, row.stock)
  }
  const names = storeNames ?? await readMoySkladStoreNames(source.storeIds, token, fetchImpl).catch(() => new Map())
  return rows.map(row => ({
    ...row,
    quantity: totals.get(row.id)?.quantity ?? null,
    complete: totals.get(row.id)?.rows === selected.size,
    stores: source.storeIds.map(storeId => ({ storeId, name: names.get(storeId) ?? storeId, quantity: byStore.get(row.id)?.get(storeId) ?? null })),
  }))
}

export function acceptedSkuQuantity(row, unitsPerItem) {
  const amount = row.complete && row.quantity !== null
    ? row.quantity * (unitsPerItem ?? (['шт', 'шт.'].includes(row.unit.toLowerCase()) ? 1 : 0))
    : null
  return Number.isSafeInteger(amount) && (amount !== 0 || row.quantity === 0) ? amount : null
}


function reportDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00.000Z')
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

function idFromMeta(meta) {
  if (typeof meta?.href !== 'string') return
  try {
    const id = new URL(meta.href).pathname.split('/').at(-1)
    if (externalId.test(id)) return id
  } catch { /* missing report identity */ }
}

export async function readMoySkladHistory(options, settings, token, fetchImpl = fetch) {
  if (!token?.trim()) throw new MoySkladConnectionError('Задайте MOYSKLAD_TOKEN в локальном .env и перезапустите приложение')
  const { kind, category, from, to } = options ?? {}
  if (!['stock', 'turnover'].includes(kind) || !['drips', 'sets'].includes(category) ||
      !reportDate(from) || (kind === 'turnover' && (!reportDate(to) || from > to))) {
    throw new MoySkladConnectionError('Укажите корректный период и тип товаров')
  }
  const stores = settings.moySkladSources?.[category]?.storeIds ?? []
  const products = new Map((settings.moySkladCatalog?.products ?? []).filter(row => row.categories.includes(category)).map(row => [row.id, row]))
  if (!stores.length || !products.size) throw new MoySkladConnectionError('Сохраните склады и обновите словарь товаров')
  const result = []
  for (const storeId of stores) {
    const storeUrl = apiOrigin + '/api/remap/1.2/entity/store/' + storeId
    const params = kind === 'stock'
      ? { filter: `store=${storeUrl};moment=${from} 23:59:59;stockMode=all` }
      : { filter: `store=${storeUrl}`, momentFrom: from + ' 00:00:00', momentTo: to + ' 23:59:59' }
    const endpoint = kind === 'stock' ? 'report/stock/bystore' : 'report/turnover/all'
    let rows
    const moscowClock = new Date(Date.now() + 3 * 60 * 60 * 1000).toUTCString().replace(/GMT$/, '+0300')
    try { rows = await readPages(endpoint, token, fetchImpl, params, { 'X-Lognex-Accept-Timezone': moscowClock }) }
    catch (error) {
      if (kind === 'turnover' && error.message.startsWith('У токена нет доступа')) {
        throw new MoySkladConnectionError('Нет права «Просматривать обороты» в МоёмСкладе')
      }
      throw error
    }
    for (const row of rows) {
      const id = idFromMeta(kind === 'stock' ? row?.meta : row?.assortment?.meta)
      const product = products.get(id)
      if (!product) continue
      const values = kind === 'stock' ? { quantity: row.stockByStore?.find(store => idFromMeta(store.meta) === storeId)?.stock }
        : { opening: row.onPeriodStart?.quantity, income: row.income?.quantity, outcome: row.outcome?.quantity, closing: row.onPeriodEnd?.quantity }
      result.push({ id, storeId, name: product.name, article: product.article, unit: product.unit,
        ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number.isFinite(value) ? value : null])) })
    }
  }
  return result
}
