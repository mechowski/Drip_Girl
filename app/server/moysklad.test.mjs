import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acceptedSkuQuantity, checkMoySkladConnection, createMoySkladSetForecastReader, createSetForecastJob, createStockService, fetchMoySkladStock, HOUR, MoySkladConnectionError, previewMoySkladSource, readMoySkladHistory, validateConfig } from './moysklad.mjs'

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

test('показывает путь и код ошибки 400 без содержимого ответа', async () => {
  await assert.rejects(checkMoySkladConnection('test-token', async () =>
    Response.json({ errors: [{ code: 1014, error: 'Не показывать этот текст' }] }, { status: 400 })),
  { message: 'МойСклад вернул HTTP 400 (/api/remap/1.2/entity/productfolder), коды: 1014' })
})

test('прогноз считает короткую историю, резервы, нули и неизвестный остаток только по чтению', async () => {
  const depleted = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
  const unknown = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
  const newSet = 'ffffffff-ffff-ffff-ffff-ffffffffffff'
  const demand = '11111111-1111-1111-1111-111111111111'
  const retail = '22222222-2222-2222-2222-222222222222'
  const meta = (type, id) => ({ meta: { href: `https://api.moysklad.ru/api/remap/1.2/entity/${type}/${id}` } })
  const position = (id, sku, quantity) => ({ id, assortment: meta('variant', sku), quantity })
  const shortSale = position(demand, product, 6)
  const retailSale = position(retail, product, 3)
  const settings = { moySkladSources: { sets: { storeIds: [store, other], groups: [{ id: other, includeSubgroups: true }] } },
    moySkladUnitsPerItem: { [product]: 2 },
    moySkladCatalog: { products: [product, depleted, unknown, newSet].map(id => ({ id, unit: 'шт.', active: true, categories: ['sets'] })) } }
  let historyRequests = 0
  let freeRequests = 0
  let positionsPages = 0
  const methods = []
  const now = new Date('2026-12-06T21:15:00Z')
  const fetchImpl = async (url, request) => {
    methods.push(request.method)
    const filter = url.searchParams.get('filter')
    if (url.pathname.endsWith('/positions')) {
      positionsPages++
      assert.match(url.pathname, new RegExp(`/demand/${demand}/positions$`))
      return url.searchParams.has('offset') ? Response.json({ meta: { size: 3 }, rows: [position(unknown, unknown, 3)] })
        : Response.json({ meta: { size: 3, nextHref: '?offset=2' }, rows: [shortSale, position(depleted, depleted, 7)] })
    }
    if (/\/(retaildemand|demand)$/.test(url.pathname)) {
      assert.match(filter, /applicable=true;.*moment>=2026-11-09 00:00:00;moment<2026-12-07 00:00:00$/)
      assert.match(request.headers['X-Lognex-Accept-Timezone'], /\+0300$/)
      if (filter.includes(`/store/${other}`)) return Response.json({ rows: [] })
      const isRetail = url.pathname.endsWith('/retaildemand')
      return Response.json({ rows: [{ id: isRetail ? retail : demand, applicable: true, store: meta('store', store),
        moment: isRetail ? '2026-12-06 20:30:00.000' : '2026-12-01 09:00:00',
        positions: { meta: { size: isRetail ? 1 : 3 }, rows: isRetail ? [retailSale] : [shortSale] } }] })
    }
    if (url.pathname.endsWith('/turnover/all')) {
      historyRequests++
      assert.equal(url.searchParams.get('groupBy'), 'variant')
      const date = url.searchParams.get('momentFrom').slice(0, 10)
      const firstStore = filter.endsWith(store)
      const turnover = (id, quantity) => ({ assortment: meta('variant', id), onPeriodStart: { quantity },
        onPeriodEnd: { quantity }, income: { quantity: 0 }, outcome: { quantity: 200 } })
      return Response.json({ rows: [turnover(product, date >= '2026-12-01' && firstStore ? 2 : 0),
        turnover(depleted, date !== '2026-11-25' && firstStore ? 2 : 0)] })
    }
    if (url.pathname.endsWith('/stock/bystore')) return Response.json({ rows: [{
      ...meta('variant', product), stockByStore: [{ ...meta('store', other), stock: 7, reserve: 3, inTransit: 100 }],
    }] })
    assert.match(url.pathname, /\/stock\/bystore\/current$/)
    assert.equal(url.searchParams.get('stockType'), 'freeStock')
    assert.match(filter, /^assortmentId=/)
    freeRequests++
    const free = (id, storeId, freeStock) => ({ assortmentId: id, storeId, freeStock })
    return Response.json([free(product, store, 10), free(product, null, -1),
      free(depleted, store, 0), free(depleted, other, 0), free(unknown, store, 2),
      free(newSet, store, 5), free(newSet, other, 0)])
  }
  const read = createMoySkladSetForecastReader({ token: 'test-token', fetchImpl, now: () => now })
  const result = await read(settings, () => new Map([[product, 2]]))
  const byId = new Map(result.rows.map(row => [row.id, row]))
  assert.deepEqual(byId.get(product), { id: product, from: '2026-12-01', to: '2026-12-06', historyDays: 6,
    sold: 18, rate: 3, available: 24, days: 8, preliminary: true, unknownDays: 0,
    stockoutDays: 0, lastSale: '2026-12-06', startsAtFirstSale: false })
  assert.equal(result.salesThrough, '2026-12-06')
  assert.equal(byId.get(depleted).historyDays, 27)
  assert.equal(byId.get(depleted).stockoutDays, 1)
  assert.equal(byId.get(depleted).days, 0)
  assert.equal(byId.get(depleted).preliminary, false)
  assert.equal(byId.get(unknown).available, null)
  assert.equal(byId.get(unknown).days, null)
  assert.equal(byId.get(unknown).unknownDays, 5)
  assert.equal(byId.get(newSet).sold, 0)
  assert.equal(byId.get(newSet).days, null)
  const revised = await read(settings)
  assert.equal(revised.rows[0].available, 26)
  assert.equal(historyRequests, 56)
  assert.equal(freeRequests, 2)
  assert.equal(positionsPages, 2)
  assert.deepEqual([...new Set(methods)], ['GET'])
})

test('ошибка страницы продаж не превращается в пустую историю', async () => {
  const settings = { moySkladSources: { sets: { storeIds: [store] } },
    moySkladCatalog: { products: [{ id: product, unit: 'шт.', active: true, categories: ['sets'] }] } }
  const read = createMoySkladSetForecastReader({ token: 'test-token',
    fetchImpl: async () => Response.json({ rows: [], meta: { size: 1 } }) })
  await assert.rejects(read(settings), /неполный список/)
})

test('прогноз повторяет только упавшую страницу продаж и возвращает отметку о неполных оборотах', async () => {
  const settings = { moySkladSources: { sets: { storeIds: [store] } },
    moySkladCatalog: { products: [{ id: product, unit: 'шт.', active: true, categories: ['sets'] }] } }
  const paths = [], pauses = [], stages = []
  let secondPage = 0
  const read = createMoySkladSetForecastReader({ token: 'test-token', wait: async delay => { pauses.push(delay) },
    fetchImpl: async (url, request) => {
      assert.equal(request.method, 'GET')
      paths.push(url.pathname.split('/').at(-1) + url.searchParams.get('offset'))
      if (url.pathname.endsWith('/demand')) {
        if (!url.searchParams.has('offset')) return Response.json({ rows: [], meta: { nextHref: '?offset=2' } })
        if (++secondPage === 1) return new Response(null, { status: 503 })
      }
      if (url.pathname.endsWith('/all')) return new Response(null, { status: 403 })
      if (url.pathname.endsWith('/current')) return Response.json([{ assortmentId: product, storeId: store, freeStock: 5 }])
      return Response.json({ rows: [] })
    }, now: () => new Date('2026-12-06T21:15:00Z') })
  const result = await read(settings, undefined, stage => stages.push(stage))
  assert.deepEqual(paths.slice(0, 3), ['demandnull', 'demand2', 'demand2'])
  assert.equal(paths.filter(path => path === 'allnull').length, 1)
  assert.deepEqual(pauses, [750])
  assert.deepEqual(stages, ['sales', 'history', 'balance'])
  assert.match(result.historyWarning, /нет доступа/)
  assert.equal(result.rows[0].available, 5)
})

test('фоновый прогноз объединяет запросы, сохраняет результат при сбое и разделяет настройки', async () => {
  const job = createSetForecastJob(() => 0)
  const settled = () => new Promise(resolve => setImmediate(resolve))
  const report = { asOf: '2026-12-06T20:00:00Z', rows: [] }
  let calls = 0
  const read = async onStage => { calls++; onStage('history'); return report }
  assert.equal(job('склад', read).stage, 'sales')
  assert.equal(job('склад', read, true).stage, 'sales')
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
