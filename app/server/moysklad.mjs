import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

export const HOUR = 60 * 60 * 1000
const endpoint = 'https://api.moysklad.ru/api/remap/1.2/report/stock/bystore/current'
const externalId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const formats = new Set(['drip', 'mega', 'smol30', 'smol60'])
const sourceKinds = ['drips', 'sets', 'smols', 'smolProducts']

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

async function readPages(entity, token, fetchImpl, params = {}, headers = {}, validateRow, preserveParams = false) {
  const report = entity.startsWith('report/')
  const valid = validateRow ?? (report ? undefined : row => externalId.test(row?.id) && typeof row.name === 'string')
  const path = '/api/remap/1.2/' + (report ? entity : 'entity/' + entity)
  let url = new URL(path, apiOrigin)
  url.search = new URLSearchParams({ limit: '100', ...params })
  const initialParams = new URLSearchParams(url.search)
  const visited = new Set()
  const result = []
  while (url) {
    if (preserveParams) {
      const nextParams = url.searchParams
      if ([...nextParams].some(([key, value]) => key !== 'offset' && initialParams.get(key) !== value) ||
          nextParams.getAll('offset').length > 1 || (nextParams.has('offset') && !/^\d+$/.test(nextParams.get('offset')))) {
        throw new MoySkladConnectionError('МойСклад изменил параметры следующей страницы')
      }
      for (const [key, value] of initialParams) nextParams.set(key, value)
      nextParams.sort()
    }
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
  if (!sources || !sourceKinds.some(kind => sources[kind]?.groups.length)) {
    throw new MoySkladConnectionError('Сохраните группы в настройках МоегоСклада')
  }
  for (const kind of sourceKinds) {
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
  if (!['stock', 'turnover'].includes(kind) || !sourceKinds.includes(category) ||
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

async function readSetTurnoverDay({ store, day, token, fetchImpl, headers }) {
  const storeUrl = `${apiOrigin}/api/remap/1.2/entity/store/${store}`
  const rows = await readPages('report/turnover/all', token, fetchImpl, {
    filter: `store=${storeUrl}`, groupBy: 'variant', limit: '1000',
    momentFrom: `${day} 00:00:00`, momentTo: `${day} 23:59:59`,
  }, headers, row => Boolean(idFromMeta(row?.assortment?.meta)), true)

  const result = new Map()
  for (const row of rows) {
    const id = idFromMeta(row?.assortment?.meta)
    if (result.has(id)) {
      result.set(id, null)
      continue
    }
    const quantity = key => Number.isFinite(row[key]?.quantity) ? row[key].quantity : null
    const income = quantity('income')
    const outcome = quantity('outcome')
    result.set(id, {
      opening: quantity('onPeriodStart'),
      income: income >= 0 ? income : null,
      outcome: outcome >= 0 ? outcome : null,
      closing: quantity('onPeriodEnd'),
    })
  }
  return result
}

async function readSetAvailabilityHistory({ stores, dates, token, fetchImpl, headers, cache, now }) {
  const reports = new Map()
  const tasks = dates.slice().reverse().flatMap(day => stores.map(store => ({ store, day })))
  let cursor = 0
  let fatalError
  let warning

  function recordFailure(error) {
    if (!(error instanceof MoySkladConnectionError)) throw error
    if (/не принял токен|нет доступа|ограничил частоту/.test(error.message)) fatalError = error
    warning ??= error
  }

  async function worker() {
    while (cursor < tasks.length && !fatalError) {
      const { store, day } = tasks[cursor++]
      const key = `${store}/${day}`
      const previous = cache.get(key)
      if (previous?.pending || previous?.expires > now().valueOf()) {
        try { reports.set(key, await previous.rows) }
        catch (error) { recordFailure(error) }
        continue
      }
      const entry = { pending: true, rows: readSetTurnoverDay({ store, day, token, fetchImpl, headers }) }
      cache.set(key, entry)
      try {
        reports.set(key, await entry.rows)
        entry.expires = now().valueOf() + HOUR
        entry.pending = false
      } catch (error) {
        cache.delete(key)
        recordFailure(error)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, tasks.length) }, worker))
  if (!reports.size) throw fatalError ?? warning
  return { reports, historyWarning: (fatalError ?? warning)?.message }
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

function forecastSet(id, storeId, { units, dates }, reports, free, reserved) {
  const unit = units.get(id)
  const stock = free.get(id)
  const rawAvailable = stock.get(storeId)
  const availableValue = Number.isFinite(rawAvailable) && unit ? Math.max(0, rawAvailable * unit) : null
  const available = Number.isSafeInteger(availableValue) ? availableValue : null

  // Warehouse balances already include warehouse-specific reserves.
  const externalUnassigned = stock.has(null) ? stock.get(null) : 0
  const localReserve = reserved.has(id) ? reserved.get(id) : 0
  const reserveValue = unit && Number.isFinite(externalUnassigned) && externalUnassigned <= 0 &&
    Number.isFinite(localReserve) && localReserve >= 0 ? -externalUnassigned * unit + localReserve : null
  const unassignedReserve = Number.isSafeInteger(reserveValue) ? reserveValue : null

  const dayRows = dates.map(day => reports.get(`${storeId}/${day}`)?.get(id))
  const quantities = dayRows.map(row => {
    const quantity = unit && Number.isFinite(row?.outcome) ? row.outcome * unit : null
    return Number.isSafeInteger(quantity) ? quantity : null
  })
  const weeklyOutcomes = []
  for (let weekEnd = dates.length; weekEnd > 0; weekEnd -= 7) {
    const weekStart = weekEnd - 7
    const known = quantities.slice(weekStart, weekEnd).filter(quantity => quantity !== null)
    const total = known.reduce((sum, quantity) => sum + quantity, 0)
    weeklyOutcomes.push({
      from: dates[weekStart], to: dates[weekEnd - 1], daysWithData: known.length,
      outcome: known.length && Number.isSafeInteger(total) ? total : null,
    })
  }
  const exposed = dayRows.map(row => row?.opening > 0 || row?.closing > 0 || row?.income > 0)
  const start = dayRows.findIndex((row, index) => exposed[index] || row?.outcome > 0)
  const startsAtFirstMovement = start >= 0 && !exposed[start]
  let outcomeTotal = 0
  let historyDays = 0
  let unknownDays = 0
  let stockoutDays = 0
  let lastOutcome = null

  for (let index = Math.max(start, 0); index < dates.length; index++) {
    const row = dayRows[index]
    const quantity = quantities[index]
    if (quantity !== null && Number.isSafeInteger(outcomeTotal + quantity) && (exposed[index] || quantity > 0)) {
      outcomeTotal += quantity
      historyDays++
      if (quantity > 0) lastOutcome = dates[index]
    } else if (row?.opening === 0 && row.income === 0 && row.closing === 0 && row.outcome === 0) {
      if (start >= 0) stockoutDays++
    } else {
      unknownDays++
    }
  }

  const outcome = historyDays ? outcomeTotal : null
  const rate = historyDays ? outcomeTotal / historyDays : null
  return {
    id, storeId, from: dates[start] ?? null, to: dates.at(-1), historyDays, outcome, rate, available,
    days: rate > 0 && available !== null ? available / rate : null,
    unknownDays, stockoutDays, lastOutcome, unassignedReserve, startsAtFirstMovement, weeklyOutcomes,
    preliminary: historyDays < 7 || unknownDays > 0 || startsAtFirstMovement || unassignedReserve !== 0,
  }
}

export function createMoySkladSetForecastReader({ token, fetchImpl = fetch, now = () => new Date(), wait } = {}) {
  const dailyCache = new Map()
  const readWithRetry = retryForecastRead(fetchImpl, wait)
  return async (settings, readLocalReservations = () => new Map(), onStage = () => {}) => {
    if (!token?.trim()) throw new MoySkladConnectionError('Для прогноза нужен токен МоегоСклада с правами на чтение')
    const stores = [...new Set(settings.moySkladSources?.sets?.storeIds ?? [])].sort()
    const products = (settings.moySkladCatalog?.products ?? [])
      .filter(row => row.active && row.categories.includes('sets'))
    if (!stores.length || !products.length) throw new MoySkladConnectionError('Сохраните склады и обновите словарь наборов')
    const units = new Map(products.map(product => [product.id, acceptedSkuQuantity(
      { ...product, complete: true, quantity: 1 }, settings.moySkladUnitsPerItem?.[product.id])]))
    const started = now()
    const today = moscowTime(started).toISOString().slice(0, 10)
    const options = {
      stores, units, dates: forecastDates(today), token, fetchImpl: readWithRetry,
      headers: moscowHeaders(started),
    }

    for (const key of dailyCache.keys()) {
      if (key.slice(-10) < options.dates[0]) dailyCache.delete(key)
    }

    onStage('history')
    const { reports, historyWarning } = await readSetAvailabilityHistory({
      ...options, cache: dailyCache, now,
    })
    onStage('balance')
    const free = await readFreeSets({
      ...options, groups: settings.moySkladSources?.sets?.groups,
    })
    const reserved = await readLocalReservations()
    const historyThrough = options.dates.at(-1)
    return {
      asOf: now().toISOString(), historyThrough, historyWarning,
      rows: products.flatMap(({ id }) => stores.map(storeId =>
        forecastSet(id, storeId, options, reports, free, reserved))),
    }
  }
}

export function createSetForecastJob(now = Date.now) {
  let current
  return (key, read, refresh = false) => {
    if (current?.key !== key) current = { key }
    const job = current
    const retryDue = job.completedAt === undefined || now() - job.completedAt >= 60_000
    if (!job.stage && (refresh || retryDue)) {
      job.stage = 'history'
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
