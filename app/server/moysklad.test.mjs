import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acceptedSkuQuantity, checkMoySkladConnection, createMoySkladSetForecastReader, createSetForecastJob, createStockService, fetchMoySkladCatalog, fetchMoySkladStock, HOUR, MoySkladConnectionError, previewMoySkladSource, readMoySkladHistory, validateConfig } from './moysklad.mjs'

const store = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const product = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
const config = {
  accounting: 'physical-excludes-local-movements',
  stores: [store],
  items: [{ assortmentId: product, lotId: 'local-lot', formatId: 'drip', purpose: '×16', unitsPerItem: 2 }],
}

test('читает физический остаток выбранных складов, преобразует единицы и проверяет сопоставления', async () => {
  const fetchImpl = async (url, request) => {
    assert.equal(url.searchParams.get('stockType'), 'stock')
    assert.equal(url.searchParams.get('include'), 'zeroLines')
    assert.equal(url.searchParams.get('withRecalculate'), 'true')
    assert.equal(url.searchParams.get('filter'), `storeId=${store}`)
    assert.equal(request.headers.Authorization, 'Bearer test')
    return Response.json([
      { assortmentId: product, storeId: store, stock: 50 },
      { assortmentId: product, storeId: other, stock: 3 },
    ])
  }
  const value = await fetchMoySkladStock(validateConfig(config), 'test', fetchImpl)
  assert.deepEqual(value, [{ lotId: 'local-lot', formatId: 'drip', purpose: '×16', quantity: 100 }])
  assert.throws(() => validateConfig({ ...config, accounting: 'unknown' }), /режим учёта/)
  await assert.rejects(fetchMoySkladStock(config, 'test', async () => Response.json([{ assortmentId: product, storeId: store, stock: null }])), /некорректные/)
})

test('загружает сток каждый час без браузера, объединяет параллельные запросы и держит удачный снимок при сбое', async () => {
  let nextTick
  let calls = 0
  let fail = false
  let stopped = false
  const errors = []
  const service = await createStockService({
    readStock: async () => { calls++; if (fail) throw new Error('сбой'); return [{ quantity: calls }] },
    schedule: (callback, interval) => { assert.equal(interval, HOUR); nextTick = callback; return 1 },
    cancelSchedule: (id) => { assert.equal(id, 1); stopped = true },
  })
  const stop = service.start((error) => errors.push(error.message))
  assert.equal((await service.refresh()).rows[0].quantity, 1)
  nextTick()
  assert.equal((await service.refresh()).rows[0].quantity, 2)
  fail = true
  nextTick()
  await assert.rejects(service.refresh(), /сбой/)
  assert.equal(service.latest().rows[0].quantity, 2)
  assert.deepEqual(errors, ['сбой'])
  stop()
  assert.equal(stopped, true)
})

test('проверяет подключение и собирает страницы групп и складов', async () => {
  const offsets = []
  const result = await checkMoySkladConnection('test-token', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test-token')
    assert.equal(options.headers.Accept, 'application/json;charset=utf-8')
    assert.equal(options.headers['X-Lognex-Accept-Timezone'], undefined)
    if (url.pathname.endsWith('/store')) return Response.json({ rows: [{ id: store, name: 'Склад' }] })
    const offset = url.searchParams.get('offset')
    offsets.push(offset)
    return offset ? Response.json({ rows: [{ id: product, name: 'Группа', pathName: 'Родитель' }] })
      : Response.json({ rows: [], meta: { nextHref: '?limit=100&offset=100' } })
  })
  assert.deepEqual(offsets, [null, '100'])
  assert.equal(result.groups[0].path, 'Родитель/Группа')
  assert.equal(result.stores[0].id, store)
})

test('различает отсутствующий токен, отказ доступа и ошибочную пагинацию', async () => {
  await assert.rejects(checkMoySkladConnection(''), /MOYSKLAD_TOKEN/)
  await assert.rejects(checkMoySkladConnection('test-token', async () => new Response(null, { status: 401 })), /не принял токен/)
  await assert.rejects(checkMoySkladConnection('test-token', async () => new Response(null, { status: 403 })), /нет доступа/)
  let requests = 0
  await assert.rejects(checkMoySkladConnection('test-token', async () => {
    requests++
    return Response.json({ rows: [], meta: { nextHref: 'https://example.invalid/other' } })
  }), /некорректную ссылку/)
  assert.equal(requests, 1)
})

test('предпросмотр различает нулевой и отсутствующий остаток', async () => {
  const source = { groups: [{id: other, includeSubgroups: true}], storeIds: [store, other] }
  const missing = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
  const products = await previewMoySkladSource(source, 'test-token', async url => {
    if (url.pathname.endsWith('/stock/bystore')) return new Response(null, { status: 403 })
    if (url.pathname.endsWith('/store')) return Response.json({ rows: [{ id: store, name: 'Основной' }, { id: other, name: 'Резервный' }] })
    if (url.pathname.endsWith('/assortment')) {
      assert.match(url.searchParams.get('filter'), /archived=false;withSubFolders=true/)
      return Response.json({ rows: [
        { id: product, name: 'Нулевой остаток на втором складе', code: 'Код', uom: { name: 'шт' } },
        { id: other, name: 'Строки нет на втором складе', uom: { name: 'шт.' } },
        { id: missing, name: 'Строк нет', uom: { name: 'шт.' } },
      ] })
    }
    assert.equal(url.searchParams.get('include'), 'zeroLines')
    assert.equal(url.searchParams.get('withRecalculate'), 'true')
    assert.equal(url.searchParams.get('filter'), `storeId=${store},${other}`)
    return Response.json([{ assortmentId: product, storeId: store, stock: 11 },
      { assortmentId: product, storeId: other, stock: 0 }, { assortmentId: other, storeId: store, stock: 11 }])
  })
  assert.deepEqual(products.map(row => [row.quantity, row.complete]), [[11, true], [11, false], [null, false]])
  assert.deepEqual(products.map(row => row.stores.map(entry => [entry.name, entry.quantity])), [
    [['Основной', 11], ['Резервный', 0]], [['Основной', 11], ['Резервный', null]], [['Основной', null], ['Резервный', null]],
  ])
  assert.deepEqual(products.map(product => acceptedSkuQuantity(product)), [11, null, null])
  assert.equal(acceptedSkuQuantity({ ...products[0], unit: 'упак.' }, 10), 110)
  assert.equal(acceptedSkuQuantity({ ...products[0], unit: 'упак.' }), null)
  assert.equal(products[0].article, 'Код')
})

test('расширенный отчёт заполняет только пропуски и подтверждает нули', async () => {
  const zero = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
  const unknown = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
  const recalculating = 'ffffffff-ffff-ffff-ffff-ffffffffffff'
  const source = { groups: [{ id: other, includeSubgroups: true }], storeIds: [store, other] }
  const meta = (type, id) => ({ href: `https://api.moysklad.ru/api/remap/1.2/entity/${type}/${id}` })
  const item = (id, values) => ({ meta: meta('product', id),
    stockByStore: values.map(([store, stock]) => ({ meta: meta('store', store), stock })) })
  const paths = []
  const result = await previewMoySkladSource(source, 'test-token', async (url, request) => {
    paths.push(url.pathname)
    assert.equal(request.method, 'GET')
    if (url.pathname.endsWith('/assortment')) return Response.json({ rows: [product, zero, unknown, recalculating]
      .map((id, index) => ({ id, name: `Товар ${index}`, uom: { name: 'шт.' } })) })
    if (url.pathname.endsWith('/current')) return Response.json([
      { assortmentId: product, storeId: store, stock: 5 },
      { assortmentId: recalculating, storeId: other, stock: null },
    ])
    if (url.searchParams.has('offset')) return Response.json({ meta: { size: 3 }, rows: [
      item(zero, [[store, 0], [other, 0]]), item(recalculating, [[store, 3], [other, 0]]),
    ] })
    assert.match(url.searchParams.get('filter'), /productFolder=.*;stockMode=all$/)
    return Response.json({ meta: { size: 3, nextHref: '?offset=1' }, rows: [item(product, [[store, 99], [other, 0]])] })
  }, new Map())
  assert.equal(paths.filter(path => path.endsWith('/stock/bystore')).length, 2)
  assert.deepEqual(result.map(row => row.stores.map(store => store.quantity)), [[5, 0], [0, 0], [null, null], [3, null]])
  assert.deepEqual(result.map(row => acceptedSkuQuantity(row)), [5, 0, null, null])
})

test('обороты читаются отдельно по складам и оставляют только товары из словаря', async () => {
  const settings = {
    moySkladSources: { drips: { storeIds: [store] } },
    moySkladCatalog: { products: [{ id: product, name: 'Дрип', categories: ['drips'], article: '', unit: 'шт' }] },
  }
  const reports = await readMoySkladHistory({ kind: 'turnover', category: 'drips', from: '2026-11-01', to: '2026-11-29' },
    settings, 'test-token', async (url, options) => {
      assert.match(options.headers['X-Lognex-Accept-Timezone'], /^.{3}, .+ \+0300$/)
      assert.match(url.searchParams.get('filter'), new RegExp(`/store/${store}$`))
      assert.equal(url.searchParams.get('momentTo'), '2026-11-29 23:59:59')
      const row = id => ({ assortment: { meta: { href: `https://api.moysklad.ru/api/remap/1.2/entity/product/${id}` } },
        onPeriodStart: { quantity: 4 }, income: { quantity: 4 }, outcome: { quantity: 3 }, onPeriodEnd: { quantity: 5 } })
      return Response.json({ rows: [row(product), row(other)] })
    })
  assert.deepEqual(reports, [{ id: product, storeId: store, name: 'Дрип', article: '', unit: 'шт', opening: 4, income: 4, outcome: 3, closing: 5 }])
})

test('каталог смолов собирается из их собственной группы', async () => {
  const source = { groups: [{ id: other, includeSubgroups: true }], storeIds: [store] }
  let requests = 0
  const products = await fetchMoySkladCatalog({
    drips: { groups: [], storeIds: [] },
    sets: { groups: [], storeIds: [] },
    smols: source,
  }, 'test-token', async (url) => {
    requests++
    assert.equal(url.pathname, '/api/remap/1.2/entity/assortment')
    assert.match(url.searchParams.get('filter'), new RegExp(`productFolder=.*${other}`))
    assert.match(url.searchParams.get('filter'), /withSubFolders=true/)
    return Response.json({ rows: [
      { id: product, name: 'СМОЛ 30 г', uom: { name: 'шт.' }, meta: { type: 'product' } },
    ] })
  })
  assert.equal(requests, 1)
  assert.deepEqual(products, [{
    id: product, name: 'СМОЛ 30 г', article: '', unit: 'шт.', group: '', type: 'product', categories: ['smols'], active: true,
  }])
})

test('каталог готовой продукции смолов собирается из своей группы', async () => {
  let requests = 0
  const products = await fetchMoySkladCatalog({
    drips: { groups: [], storeIds: [] },
    sets: { groups: [], storeIds: [] },
    smols: { groups: [], storeIds: [] },
    smolProducts: { groups: [{ id: other, includeSubgroups: false }], storeIds: [] },
  }, 'test-token', async (url) => {
    requests++
    assert.equal(url.pathname, '/api/remap/1.2/entity/assortment')
    assert.match(url.searchParams.get('filter'), new RegExp(`productFolder=.*${other}`))
    assert.match(url.searchParams.get('filter'), /withSubFolders=false/)
    return Response.json({ rows: [
      { id: product, name: 'Смол х6 Бразилия', uom: { name: 'шт.' }, meta: { type: 'product' } },
    ] })
  })
  assert.equal(requests, 1)
  assert.deepEqual(products, [{
    id: product, name: 'Смол х6 Бразилия', article: '', unit: 'шт.', group: '', type: 'product',
    categories: ['smolProducts'], active: true,
  }])
})

test('остатки на дату читаются по складам, выбранным для смолов', async () => {
  const settings = {
    moySkladSources: { smols: { groups: [], storeIds: [store] } },
    moySkladCatalog: { products: [{ id: product, name: 'СМОЛ 30 г', categories: ['smols'], article: '', unit: 'шт.' }] },
  }
  let requests = 0
  let query
  const rows = await readMoySkladHistory({ kind: 'stock', category: 'smols', from: '2026-12-01' }, settings, 'test-token',
    async (url) => {
      requests++
      query = url
      return Response.json({ rows: [{
        meta: { href: `https://api.moysklad.ru/api/remap/1.2/entity/product/${product}` },
        stockByStore: [{ meta: { href: `https://api.moysklad.ru/api/remap/1.2/entity/store/${store}` }, stock: 7 }],
      }] })
    })
  assert.equal(requests, 1)
  assert.ok(query.pathname.endsWith('/report/stock/bystore'))
  assert.match(query.searchParams.get('filter'), new RegExp(`/store/${store}`))
  assert.match(query.searchParams.get('filter'), /stockMode=all/)
  assert.deepEqual(rows, [{ id: product, storeId: store, name: 'СМОЛ 30 г', article: '', unit: 'шт.', quantity: 7 }])
})

test('показывает путь и код ошибки 400 без содержимого ответа', async () => {
  await assert.rejects(checkMoySkladConnection('test-token', async () =>
    Response.json({ errors: [{ code: 1014, error: 'Не показывать этот текст' }] }, { status: 400 })),
  { message: 'МойСклад вернул HTTP 400 (/api/remap/1.2/entity/productfolder), коды: 1014' })
})

const forecastNow = () => new Date('2026-12-06T21:15:00Z')
const forecastSettings = (ids, stores) => ({
  moySkladSources: { sets: { storeIds: stores, groups: [{ id: other, includeSubgroups: true }] } },
  moySkladCatalog: { products: ids.map(id => ({ id, unit: 'шт.', active: true, categories: ['sets'] })) },
})
const forecastMeta = (kind, id) => ({ meta: { href: `https://api.moysklad.ru/api/remap/1.2/entity/${kind}/${id}` } })
const turnover = (id, opening, income, outcome, closing) => ({
  assortment: forecastMeta('variant', id), onPeriodStart: { quantity: opening }, income: { quantity: income },
  outcome: { quantity: outcome }, onPeriodEnd: { quantity: closing },
})
const freeStock = (id, storeId, freeStock) => ({ assortmentId: id, storeId, freeStock })

test('прогноз по оборотам учитывает короткую историю и расход отдельно по каждому складу', async () => {
  const depleted = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
  const unknown = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
  const settings = { ...forecastSettings([product, depleted, unknown], [store, other]), moySkladUnitsPerItem: { [product]: 2 } }
  let historyRequests = 0
  let freeRequests = 0
  const fetchImpl = async (url, request) => {
    assert.equal(request.method, 'GET')
    const filter = url.searchParams.get('filter')
    if (url.pathname.endsWith('/turnover/all')) {
      historyRequests++
      assert.equal(url.searchParams.get('groupBy'), 'variant')
      assert.match(request.headers['X-Lognex-Accept-Timezone'], /\+0300$/)
      const day = url.searchParams.get('momentFrom').slice(0, 10)
      assert.ok(day >= '2026-11-09' && day <= '2026-12-06')
      assert.equal(url.searchParams.get('momentTo'), day + ' 23:59:59')
      if (filter.endsWith(other)) {
        const opening = day > '2026-12-03' ? 15 : 0
        return Response.json({ rows: [turnover(product, opening, day === '2026-12-03' ? 15 : 0, 0,
          day >= '2026-12-03' ? 15 : 0)] })
      }
      assert.ok(filter.endsWith(store))
      const inStock = day >= '2026-12-01'
      const moved = day === '2026-12-03'
      return Response.json({ rows: [
        turnover(product, inStock ? 30 : 0, 0, moved ? 15 : 0, inStock ? 30 : 0),
        day === '2026-11-25' ? turnover(depleted, 0, 0, 0, 0) : turnover(depleted, 10, 0, 5, 5),
        turnover(unknown, 10, 0, day === '2026-12-02' ? null : 1, 9),
      ] })
    }
    if (url.pathname.endsWith('/stock/bystore')) return Response.json({ rows: [{
      ...forecastMeta('variant', product),
      stockByStore: [{ ...forecastMeta('store', other), stock: 7, reserve: 3, inTransit: 100 }],
    }] })
    assert.match(url.pathname, /\/stock\/bystore\/current$/)
    assert.equal(url.searchParams.get('stockType'), 'freeStock')
    assert.match(filter, /^assortmentId=/)
    freeRequests++
    return Response.json([freeStock(product, store, 30), freeStock(product, null, -1),
      freeStock(depleted, store, 0), freeStock(depleted, other, 0), freeStock(unknown, other, 2)])
  }
  const read = createMoySkladSetForecastReader({ token: 'test-token', fetchImpl, now: forecastNow })
  const result = await read(settings, () => new Map([[product, 2]]))
  const row = (id, warehouse) => result.rows.find(row => row.id === id && row.storeId === warehouse)
  assert.deepEqual(row(product, store), {
    id: product, storeId: store, from: '2026-12-01', to: '2026-12-06', historyDays: 6,
    outcome: 30, rate: 5, available: 60, days: 12, preliminary: true, unknownDays: 0,
    stockoutDays: 0, lastOutcome: '2026-12-03', startsAtFirstMovement: false, unassignedReserve: 4,
    weeklyOutcomes: [
      { from: '2026-11-30', to: '2026-12-06', daysWithData: 7, outcome: 30 },
      { from: '2026-11-23', to: '2026-11-29', daysWithData: 7, outcome: 0 },
      { from: '2026-11-16', to: '2026-11-22', daysWithData: 7, outcome: 0 },
      { from: '2026-11-09', to: '2026-11-15', daysWithData: 7, outcome: 0 },
    ],
  })
  assert.equal(result.historyThrough, '2026-12-06')
  assert.equal(row(product, other).available, 8)
  assert.equal(row(product, other).outcome, 0)
  assert.equal(row(product, other).days, null)
  assert.equal(row(depleted, store).historyDays, 27)
  assert.equal(row(depleted, store).stockoutDays, 1)
  assert.equal(row(depleted, store).days, 0)
  assert.equal(row(depleted, store).preliminary, false)
  assert.equal(row(unknown, store).available, null)
  assert.equal(row(unknown, store).days, null)
  assert.equal(row(unknown, store).unknownDays, 1)
  assert.equal(row(unknown, store).historyDays, 27)
  assert.equal(row(unknown, other).outcome, null)
  assert.deepEqual(row(unknown, store).weeklyOutcomes[0], {
    from: '2026-11-30', to: '2026-12-06', daysWithData: 6, outcome: 6,
  })
  assert.deepEqual(row(unknown, other).weeklyOutcomes[0], {
    from: '2026-11-30', to: '2026-12-06', daysWithData: 0, outcome: null,
  })
  const revised = await read(settings)
  assert.equal(revised.rows.find(row => row.id === product && row.storeId === store).unassignedReserve, 2)
  assert.equal(historyRequests, 56)
  assert.equal(freeRequests, 2)
})

test('прогноз исключает пропуск и повторно читает только неудачные дневные обороты', async () => {
  const settings = forecastSettings([product], [store])
  const calls = new Map(), pauses = [], stages = []
  let fail = true
  const read = createMoySkladSetForecastReader({ token: 'test-token', now: forecastNow,
    wait: async delay => { pauses.push(delay) }, fetchImpl: async (url, request) => {
      assert.equal(request.method, 'GET')
      if (url.pathname.endsWith('/current')) return Response.json([freeStock(product, store, 25)])
      assert.ok(url.pathname.endsWith('/turnover/all'))
      assert.ok(url.searchParams.get('filter').endsWith(store))
      const day = url.searchParams.get('momentFrom')
      const offset = url.searchParams.get('offset')
      const key = day + (offset ?? '')
      calls.set(key, (calls.get(key) ?? 0) + 1)
      if (day.startsWith('2026-12-05') && fail) return new Response(null, { status: 503 })
      if (day.startsWith('2026-12-06') && !offset) return Response.json({ rows: [], meta: { nextHref: '?offset=1', size: 1 } })
      return Response.json({ rows: [turnover(product, 10, 0, 5, 5)], meta: { size: 1 } })
    } })
  const result = await read(settings, undefined, stage => stages.push(stage))
  assert.deepEqual(stages, ['history', 'balance'])
  assert.deepEqual(pauses, [750, 1500])
  assert.match(result.historyWarning, /503/)
  assert.equal(result.rows[0].unknownDays, 1)
  assert.equal(result.rows[0].historyDays, 27)
  assert.equal(result.rows[0].days, 5)
  fail = false
  const revised = await read(settings)
  assert.equal(revised.historyWarning, undefined)
  assert.equal(revised.rows[0].historyDays, 28)
  assert.equal(calls.get('2026-12-05 00:00:00'), 4)
  assert.equal(calls.get('2026-12-06 00:00:001'), 1)
})

test('при недоступности всех отчётов прогноз возвращает ошибку, а не нулевой расход', async () => {
  const settings = forecastSettings([product], [store])
  let requests = 0
  const read = createMoySkladSetForecastReader({ token: 'test-token', now: forecastNow, fetchImpl: async url => {
    assert.ok(url.pathname.endsWith('/turnover/all'))
    requests++
    return new Response(null, { status: 403 })
  } })
  await assert.rejects(read(settings), /нет доступа/)
  assert.equal(requests, 3)
})

test('фоновый прогноз объединяет запросы, сохраняет результат при сбое и разделяет настройки', async () => {
  const job = createSetForecastJob(() => 0)
  const settled = () => new Promise(resolve => setImmediate(resolve))
  const report = { asOf: '2026-12-06T20:00:00Z', rows: [] }
  let calls = 0
  const read = async onStage => { calls++; onStage('history'); return report }
  assert.equal(job('склад', read).stage, 'history')
  assert.equal(job('склад', read, true).stage, 'history')
  await settled()
  assert.equal(calls, 1)
  assert.equal(job('склад', read).report, report)
  job('склад', async onStage => {
    onStage('balance')
    throw new MoySkladConnectionError('Нет связи с МоимСкладом')
  }, true)
  await settled()
  const failed = job('склад', read)
  assert.equal(failed.report, report)
  assert.deepEqual(failed.error, { stage: 'balance', message: 'Нет связи с МоимСкладом' })
  assert.equal(job('другой склад', read).report, undefined)
  await settled()
})
