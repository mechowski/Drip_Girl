import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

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
      method: 'GET',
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

async function readPages(entity, token, fetchImpl, params = {}, headers = {}, validateRow) {
  const report = entity.startsWith('report/')
  const valid = validateRow ?? (report ? undefined : row => externalId.test(row?.id) && typeof row.name === 'string')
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
    if (!Array.isArray(page?.rows) || (valid && page.rows.some(row => !valid(row)))) {
      throw new MoySkladConnectionError('МойСклад вернул некорректный справочник')
    }
    for (const row of page.rows) result.push(row)
    if (validateRow && !page.meta?.nextHref && Number.isSafeInteger(page.meta?.size) && page.meta.size !== result.length) {
      throw new MoySkladConnectionError('МойСклад вернул неполный список')
    }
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

async function fillMissingStoreStock(groups, stores, balances, readValue, token, fetchImpl) {
  if (!groups?.length || [...balances.values()].every(row => stores.every(id => row.has(id)))) return

  const selected = new Set(stores)
  const confirmed = new Map()
  for (const { id } of groups) {
    const folder = `${apiOrigin}/api/remap/1.2/entity/productfolder/${id}`
    let rows
    try {
      rows = await readPages('report/stock/bystore', token, fetchImpl, {
        filter: `productFolder=${folder};stockMode=all`, limit: '1000',
      }, {}, row => Boolean(idFromMeta(row?.meta)))
    } catch (error) {
      if (!(error instanceof MoySkladConnectionError)) throw error
      // The short report remains usable if the extended report is unavailable.
      continue
    }
    for (const row of rows) {
      const product = idFromMeta(row.meta)
      const known = balances.get(product)
      if (!known || !Array.isArray(row.stockByStore)) continue
      let candidates = confirmed.get(product)
      if (!candidates) confirmed.set(product, candidates = new Map())
      for (const entry of row.stockByStore) {
        const store = idFromMeta(entry?.meta)
        if (!selected.has(store) || known.has(store)) continue
        const value = readValue(entry)
        if (!Number.isFinite(value)) continue
        candidates.set(store, !candidates.has(store) || candidates.get(store) === value ? value : null)
      }
    }
  }
  for (const [product, candidates] of confirmed) {
    const row = balances.get(product)
    for (const [store, value] of candidates) if (value !== null) row.set(store, value)
  }
}

export async function previewMoySkladSource(source, token, fetchImpl = fetch, storeNames) {
  if (!source?.storeIds?.length) throw new MoySkladConnectionError('Выберите хотя бы один склад')
  const rows = await readCatalogGroup(source, token, fetchImpl)
  if (!rows.length) return []
  const byStore = new Map(rows.map(row => [row.id, new Map()]))
  const url = new URL(endpoint)
  url.search = new URLSearchParams({ stockType: 'stock', include: 'zeroLines', withRecalculate: 'true', filter: `storeId=${source.storeIds.join(',')}` })
  const response = await readMoySklad(url, token, fetchImpl)
  const stock = await response.json().catch(() => null)
  if (!Array.isArray(stock)) throw new MoySkladConnectionError('Неизвестный формат отчёта об остатках МоегоСклада')
  const selected = new Set(source.storeIds)
  for (const row of stock) {
    const stores = byStore.get(row?.assortmentId)
    if (!stores || !selected.has(row.storeId)) continue
    if ((row.stock !== null && !Number.isFinite(row.stock)) || stores.has(row.storeId)) {
      throw new MoySkladConnectionError('В отчёте есть дубли или неизвестные значения остатков')
    }
    stores.set(row.storeId, row.stock)
  }
  await fillMissingStoreStock(source.groups, source.storeIds, byStore, entry => entry.stock, token, fetchImpl)
  const names = storeNames ?? await readMoySkladStoreNames(source.storeIds, token, fetchImpl).catch(() => new Map())
  return rows.map(row => {
    const values = byStore.get(row.id)
    const stores = source.storeIds.map(storeId => ({ storeId, name: names.get(storeId) ?? storeId, quantity: values.get(storeId) ?? null }))
    const known = [...values.values()].filter(Number.isFinite)
    return { ...row, quantity: known.length ? known.reduce((sum, value) => sum + value, 0) : null,
      complete: known.length === selected.size, stores }
  })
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

const moscowTime = date => new Date(date.valueOf() + 3 * HOUR)
const moscowHeaders = date => ({ 'X-Lognex-Accept-Timezone': moscowTime(date).toUTCString().replace(/GMT$/, '+0300') })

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
    try { rows = await readPages(endpoint, token, fetchImpl, params, moscowHeaders(new Date())) }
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

function forecastDates(today) {
  const midnight = Date.parse(`${today}T00:00:00Z`)
  return Array.from({ length: 28 }, (_, index) => new Date(midnight - (28 - index) * 24 * HOUR).toISOString().slice(0, 10))
}

function retryForecastRead(fetchImpl, wait = sleep) {
  return async (url, options) => {
    for (let attempt = 0; ; attempt++) {
      let response
      try {
        response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(20_000) })
      } catch (error) {
        if (attempt === 2) throw error
      }
      if (response && (attempt === 2 || ![408, 429, 500, 502, 503, 504].includes(response.status))) return response
      const retryAfter = response?.headers.get('Retry-After')
      const delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000
        : retryAfter ? Date.parse(retryAfter) - Date.now() : 0
      if (delay > 15_000) return response
      await response?.body?.cancel().catch(() => undefined)
      await wait(Math.max((attempt + 1) * 750, delay || 0))
    }
  }
}

async function readSetSales({ stores, units, dates, today, token, fetchImpl, headers }) {
  const sales = new Map([...units.keys()].map(id => [id, new Map()]))
  const invalid = new Set()
  const seen = new Set()
  const validId = row => externalId.test(row?.id)
  for (const store of stores) {
    for (const kind of ['demand', 'retaildemand']) {
      const filter = `applicable=true;store=${apiOrigin}/api/remap/1.2/entity/store/${store};moment>=${dates[0]} 00:00:00;moment<${today} 00:00:00`
      const documents = await readPages(kind, token, fetchImpl, { filter, expand: 'positions' }, headers, validId)
      for (const document of documents) {
        const day = typeof document.moment === 'string' ? document.moment.slice(0, 10) : ''
        const key = `${kind}/${document.id}`
        if (document.applicable !== true || idFromMeta(document.store?.meta) !== store || !dates.includes(day) || seen.has(key)) {
          throw new MoySkladConnectionError('МойСклад вернул продажи вне выбранного склада или периода либо с повторами')
        }
        seen.add(key)
        const expanded = document.positions
        const complete = Array.isArray(expanded?.rows) && expanded.rows.length === expanded.meta?.size && !expanded.meta.nextHref
        const positions = complete ? expanded.rows : await readPages(`${key}/positions`, token, fetchImpl, {}, headers, validId)
        const positionIds = new Set()
        for (const position of positions) {
          const id = idFromMeta(position?.assortment?.meta)
          if (!id || !validId(position) || positionIds.has(position.id)) {
            throw new MoySkladConnectionError('МойСклад вернул некорректные позиции продаж')
          }
          positionIds.add(position.id)
          if (!units.has(id)) continue
          const quantity = Number.isFinite(position.quantity) ? position.quantity * units.get(id) : NaN
          const dailySales = sales.get(id)
          const total = (dailySales.get(day) ?? 0) + quantity
          if (!units.get(id) || quantity < 0 || !Number.isSafeInteger(quantity) || !Number.isSafeInteger(total)) invalid.add(id)
          else dailySales.set(day, total)
        }
      }
    }
  }
  for (const id of invalid) sales.set(id, null)
  return sales
}

async function readSetAvailabilityHistory({ stores, units, dates, token, fetchImpl, headers }) {
  const history = new Map([...units.keys()].map(id => [id, new Map()]))
  for (const day of dates) {
    for (const store of stores) {
      try {
        const rows = await readPages('report/turnover/all', token, fetchImpl, {
          filter: `store=${apiOrigin}/api/remap/1.2/entity/store/${store}`, groupBy: 'variant', limit: '1000',
          momentFrom: `${day} 00:00:00`, momentTo: `${day} 23:59:59`,
        }, headers)
        const byId = new Map()
        for (const row of rows) {
          const id = idFromMeta(row?.assortment?.meta)
          if (!history.has(id)) continue
          const opening = row.onPeriodStart?.quantity
          const income = row.income?.quantity
          const closing = row.onPeriodEnd?.quantity
          if (byId.has(id) || ![opening, income, closing].every(Number.isFinite) || income < 0) {
            byId.set(id, null)
          } else if (opening > 0 || closing > 0) {
            byId.set(id, true)
          } else {
            byId.set(id, income === 0 ? false : null)
          }
        }
        for (const [id, present] of byId) {
          if (present === null) continue
          const days = history.get(id)
          const statuses = days.get(day) ?? []
          statuses.push(present)
          days.set(day, statuses)
        }
      } catch (error) {
        if (!(error instanceof MoySkladConnectionError)) throw error
        // The remainder stays unknown if turnover is unavailable or rate limited.
        return { history, historyWarning: error.message }
      }
    }
  }
  return { history }
}

async function readFreeSets({ stores, units, token, fetchImpl, groups }) {
  const free = new Map([...units.keys()].map(id => [id, new Map()]))
  const ids = [...units.keys()]
  for (let offset = 0; offset < ids.length; offset += 40) {
    const url = new URL(endpoint)
    url.search = new URLSearchParams({ stockType: 'freeStock', include: 'zeroLines', withRecalculate: 'true',
      filter: `assortmentId=${ids.slice(offset, offset + 40).join(',')}` })
    const values = await (await readMoySklad(url, token, fetchImpl)).json().catch(() => null)
    if (!Array.isArray(values)) throw new MoySkladConnectionError('МойСклад вернул некорректный отчёт о свободных остатках')
    for (const row of values) {
      const byStore = free.get(row?.assortmentId)
      if (!byStore || (row.storeId !== null && !stores.includes(row.storeId))) continue
      byStore.set(row.storeId, !byStore.has(row.storeId) && Number.isFinite(row.freeStock) ? row.freeStock : null)
    }
  }
  await fillMissingStoreStock(groups, stores, free, entry =>
    Number.isFinite(entry.stock) && Number.isFinite(entry.reserve) ? entry.stock - entry.reserve : null, token, fetchImpl)
  return free
}

function forecastSet(id, options, sales, history, free, reserved) {
  const { stores, units, dates } = options
  const unit = units.get(id)
  const dailySales = sales.get(id)
  const dailyHistory = history.get(id)
  const stock = free.get(id)
  const amounts = [...stores.map(store => stock.get(store)), stock.has(null) ? stock.get(null) : 0]
  const freeSets = amounts.every(Number.isFinite) ? amounts.reduce((sum, amount) => sum + amount, 0) * unit : null
  const available = unit && Number.isSafeInteger(freeSets) ? Math.max(0, freeSets - (reserved.get(id) ?? 0)) : null
  const from = dailySales && dates.find(day => dailySales.get(day) > 0 || dailyHistory.get(day)?.includes(true))
  let sold = dailySales && unit ? 0 : null
  let historyDays = 0
  let unknownDays = 0
  let stockoutDays = 0
  let lastSale = null
  if (from) {
    for (const day of dates.slice(dates.indexOf(from))) {
      const quantity = dailySales.get(day) ?? 0
      const statuses = dailyHistory.get(day) ?? []
      if (!quantity && !statuses.includes(true)) {
        if (statuses.length === stores.length) {
          stockoutDays++
          continue
        }
        unknownDays++
      }
      if (quantity > 0) lastSale = day
      sold += quantity
      historyDays++
    }
  }
  if (sold !== null && !Number.isSafeInteger(sold)) sold = null
  const rate = sold !== null && historyDays ? sold / historyDays : null
  const startsAtFirstSale = Boolean(from && !dailyHistory.get(from)?.includes(true))
  return {
    id, from: from || null, to: dates.at(-1), historyDays, sold, rate, available, unknownDays, stockoutDays,
    lastSale, startsAtFirstSale,
    days: rate > 0 && available !== null ? available / rate : null,
    preliminary: historyDays < 7 || unknownDays > 0 || startsAtFirstSale,
  }
}

export function createMoySkladSetForecastReader({ token, fetchImpl = fetch, now = () => new Date(), wait } = {}) {
  let cachedDemand
  const readWithRetry = retryForecastRead(fetchImpl, wait)
  return async (settings, readLocalReservations = () => new Map(), onStage = () => {}) => {
    if (!token?.trim()) throw new MoySkladConnectionError('Для прогноза нужен токен МоегоСклада с правами на чтение')
    const stores = [...new Set(settings.moySkladSources?.sets?.storeIds ?? [])].sort()
    const products = (settings.moySkladCatalog?.products ?? []).filter(row => row.active && row.categories.includes('sets'))
    if (!stores.length || !products.length) throw new MoySkladConnectionError('Сохраните склады и обновите словарь наборов')
    const units = new Map(products.map(product => [product.id, acceptedSkuQuantity({ ...product, complete: true, quantity: 1 },
      settings.moySkladUnitsPerItem?.[product.id])]))
    const start = now()
    const today = moscowTime(start).toISOString().slice(0, 10)
    const options = { stores, units, today, dates: forecastDates(today), token, fetchImpl: readWithRetry, headers: moscowHeaders(start) }
    const key = JSON.stringify([today, stores, [...units].sort()])
    if (cachedDemand?.key !== key || start.valueOf() >= cachedDemand.expires) {
      const pending = { key, stage: 'sales', expires: Infinity, result: undefined }
      pending.result = (async () => {
        const sales = await readSetSales(options)
        pending.stage = 'history'
        onStage(pending.stage)
        const { history, historyWarning } = await readSetAvailabilityHistory(options)
        pending.expires = now().valueOf() + (historyWarning ? HOUR / 6 : HOUR)
        return { sales, history, historyWarning, salesThrough: options.dates.at(-1) }
      })().catch(error => {
        if (cachedDemand === pending) cachedDemand = undefined
        throw error
      })
      cachedDemand = pending
    }
    onStage(cachedDemand.stage)
    const { sales, history, historyWarning, salesThrough } = await cachedDemand.result
    onStage('balance')
    const free = await readFreeSets({ ...options, groups: settings.moySkladSources?.sets?.groups })
    const reserved = await readLocalReservations()
    return { asOf: now().toISOString(), salesThrough, historyWarning,
      rows: products.map(({ id }) => forecastSet(id, options, sales, history, free, reserved)) }
  }
}

export function createSetForecastJob(now = Date.now) {
  let current
  return (key, read, refresh = false) => {
    if (current?.key !== key) current = { key }
    const job = current
    const retryDue = job.completedAt === undefined || now() - job.completedAt >= 60_000
    if (!job.stage && (refresh || retryDue)) {
      job.stage = 'sales'
      job.error = undefined
      void Promise.resolve().then(() => read(stage => { job.stage = stage })).then(report => {
        job.report = report
      }, error => {
        job.error = { stage: job.stage, message: error instanceof MoySkladConnectionError ? error.message : 'Не удалось рассчитать прогноз. Повторите попытку.' }
      }).finally(() => {
        job.completedAt = now()
        job.stage = undefined
      })
    }
    return { stage: job.stage, report: job.report, error: job.error }
  }
}
