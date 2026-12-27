import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { createRepositoryApi } from './repository-api.mjs'
import { createPostgresStore } from './postgres-store.mjs'

const OPERATOR_PASSWORD = 'test-operator-password'
const ADMIN_PASSWORD = 'test-admin-password'

test('предупреждение о неудачном резерве записывается после отката команды', async () => {
  const events = []
  const client = {
    async query(sql) {
      events.push(sql.startsWith('INSERT INTO operation_receipts') ? 'receipt' : sql)
      return { rowCount: 1 }
    },
    release() { events.push('release') },
  }
  const pool = { async connect() { return client } }
  const store = createPostgresStore(pool, [])
  const rejection = new Error('Недостаточно стока')
  const origin = 'http://localhost:3001'
  const repository = {
    async confirmAssemblyPlan() {
      assert.equal(store.hasOuterWriteTransaction(), true)
      throw rejection
    },
    async recordReservationWarning(error) {
      assert.equal(error, rejection)
      assert.equal(store.hasOuterWriteTransaction(), false)
      assert.deepEqual(events.slice(-2), ['ROLLBACK', 'release'])
      events.push('warning')
    },
  }
  const api = createRepositoryApi({
    pool, store, repository, origin, passwordless: true,
    json(response, status, body) { Object.assign(response, { status, body }) },
  })
  const request = (body, headers = {}) => ({
    method: 'POST',
    headers: { origin, host: 'localhost:3001', ...headers },
    socket: {},
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) },
  })
  const login = { setHeader(_name, value) { this.cookie = value.split(';')[0] } }
  await api(request({ role: 'admin' }), login, '/api/repository/login')
  assert.equal(login.status, 200)
  const response = {}
  await api(request(['plan'], { cookie: login.cookie, 'idempotency-key': randomUUID() }), response, '/api/repository/command/confirmAssemblyPlan')
  assert.deepEqual(response, { status: 422, body: { error: rejection.message } })
  assert.equal(events.at(-1), 'warning')
})

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(body !== undefined ? JSON.stringify(body) : undefined)
}

async function harness() {
  const calls = []
  const receipts = new Map()
  const client = {
    async query(sql, params = []) {
      if (sql.startsWith('INSERT INTO operation_receipts')) {
        const key = `${params[0]}:${params[1]}`
        if (receipts.has(key)) return { rowCount: 0 }
        receipts.set(key, { request_hash: params[2], result: params[3] })
        return { rowCount: 1 }
      }
      if (sql.startsWith('SELECT request_hash, result FROM operation_receipts')) {
        const row = receipts.get(`${params[0]}:${params[1]}`)
        return { rows: [row] }
      }
      if (sql.startsWith('UPDATE operation_receipts')) {
        const row = receipts.get(`${params[0]}:${params[1]}`)
        row.result = JSON.parse(params[2])
      }
      return { rowCount: 1 }
    },
    release() {},
  }
  const pool = { async connect() { return client } }
  const repository = {
    async readAppSnapshot() { return { settings: { adminPassword: '', theme: 'light' }, lots: [] } },
    async produce(...args) { calls.push({ name: 'produce', args }); return { task: { producedQuantity: args[1] } } },
    async reportAssembly(...args) { calls.push({ name: 'reportAssembly', args }); return { id: 'report' } },
    async closeProductionDay(...args) { calls.push({ name: 'closeProductionDay', args }); throw new Error('Закрытие смены отключено') },
    async adjustInventory() { calls.push({ name: 'adjustInventory', args: [] }); return true },
  }
  const store = {
    async runWrite(_client, action, isAdmin) { calls.push({ isAdmin }); return action() },
  }
  let api
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname
    if (!(await api(req, res, pathname))) json(res, 404, { error: 'Не найдено' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`
  api = createRepositoryApi({
    pool, repository, store, origin: base, passwordless: false, operatorPassword: OPERATOR_PASSWORD, adminPassword: ADMIN_PASSWORD,
    json, readSetForecastStatus: async () => ({}),
  })
  async function login(role) {
    const response = await fetch(`${base}/api/repository/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ role, password: role === 'admin' ? ADMIN_PASSWORD : OPERATOR_PASSWORD }),
    })
    assert.equal(response.status, 200)
    return response.headers.getSetCookie()[0].split(';')[0]
  }
  async function command(cookie, name, args, key = randomUUID()) {
    const response = await fetch(`${base}/api/repository/command/${name}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, 'Idempotency-Key': key },
      body: JSON.stringify(args),
    })
    return { status: response.status, body: await response.json() }
  }
  return { calls, login, command, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.() }) }
}

test('оператор выпускает продукцию и вносит сборку, включая дату, но не административные операции', async () => {
  const api = await harness()
  try {
    const operator = await api.login('operator')
    const produced = await api.command(operator, 'produce', ['task-1', 25, 'employee-1', ''])
    assert.equal(produced.status, 200)
    assert.deepEqual(api.calls.find(call => call.name === 'produce').args, ['task-1', 25, 'employee-1', ''])
    assert.equal(api.calls.find(call => call.name === 'produce' && 'isAdmin' in call), undefined)
    // store.runWrite получил признак роли: последний вызов перед produce — false.
    assert.equal(api.calls.filter(call => 'isAdmin' in call).at(-1).isAdmin, false)

    const report = await api.command(operator, 'reportAssembly', ['task-1', ['employee-1'], 2, '', false, '2026-12-24'])
    assert.equal(report.status, 200)
    assert.deepEqual(api.calls.find(call => call.name === 'reportAssembly').args, ['task-1', ['employee-1'], 2, '', false, '2026-12-24'])
    assert.equal(api.calls.filter(call => 'isAdmin' in call).at(-1).isAdmin, false)

    for (const name of ['adjustInventory', 'correctAssemblyReport', 'closeProductionDay', 'updateSettings', 'markMoySkladAssembly']) {
      const denied = await api.command(operator, name, [])
      assert.equal(denied.status, 403, `${name} должно требовать администратора`)
    }
    assert.equal(api.calls.some(call => call.name === 'adjustInventory'), false)
  } finally {
    await api.close()
  }
})

test('старая команда закрытия смены отклоняется даже для администратора и не создаёт архив', async () => {
  const api = await harness()
  try {
    const admin = await api.login('admin')
    const closed = await api.command(admin, 'closeProductionDay', ['2026-12-24'])
    assert.equal(closed.status, 422)
    assert.match(closed.body.error, /отключено/)
    assert.equal(api.calls.some(call => call.name === 'closeProductionDay'), true)
    const again = await api.command(admin, 'closeProductionDay', ['2026-12-24'], randomUUID())
    assert.equal(again.status, 422)
  } finally {
    await api.close()
  }
})

test('старый клиент без даты сборки получает сегодняшнюю дату по умолчанию', async () => {
  const api = await harness()
  try {
    const operator = await api.login('operator')
    const report = await api.command(operator, 'reportAssembly', ['task-1', ['employee-1'], 1])
    assert.equal(report.status, 200)
    assert.deepEqual(api.calls.find(call => call.name === 'reportAssembly').args, ['task-1', ['employee-1'], 1])
  } finally {
    await api.close()
  }
})

test('после нового входа повтор с тем же ключом возвращает квитанцию роли', async t => {
  const api = await harness()
  t.after(api.close)
  const key = randomUUID()
  const args = ['task', 'employee', 2]
  const first = await api.command(await api.login('operator'), 'reportAssembly', args, key)
  assert.equal(first.status, 200)
  const next = await api.login('operator')
  assert.deepEqual(await api.command(next, 'reportAssembly', args, key), first)
  assert.equal((await api.command(next, 'reportAssembly', ['task', 'employee', 3], key)).status, 409)
  assert.equal(api.calls.filter(call => call.name === 'reportAssembly').length, 1)
})
