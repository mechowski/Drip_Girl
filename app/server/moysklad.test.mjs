import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acceptedSkuQuantity, checkMoySkladConnection, createStockService, fetchMoySkladStock, HOUR, previewMoySkladSource, readMoySkladHistory, validateConfig } from './moysklad.mjs'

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
