import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { createRepositoryApi } from './repository-api.mjs'

const OPERATOR_PASSWORD = 'test-operator-password'
const ADMIN_PASSWORD = 'test-admin-password'

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body !== undefined ? JSON.stringify(body) : undefined)
}

async function startTestApi(overrides = {}) {
  let api
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname
      if (!(await api(req, res, pathname))) json(res, 404, { error: 'Не найдено' })
    } catch {
      json(res, 400, { error: 'Некорректный запрос' })
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`
  const origin = overrides.origin ?? base
  api = createRepositoryApi({
    pool: {},
    repository: {
      readAppSnapshot: async () => ({ settings: { adminPassword: 'stub-hash', theme: 'light' }, lots: [] }),
    },
    store: {},
    json,
    passwordless: false,
    operatorPassword: OPERATOR_PASSWORD,
    adminPassword: ADMIN_PASSWORD,
    readSetForecastStatus: async refresh => ({ refresh }),
    ...overrides,
    origin,
  })
  const request = (path, { method = 'GET', headers = {}, body } = {}) =>
    fetch(`${base}${path}`, { method, headers, body })
  const login = (role, password, requestOrigin = origin) => request('/api/repository/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: requestOrigin },
    body: JSON.stringify({ role, password }),
  })
  const close = () => new Promise((resolve, reject) => {
    server.close(error => (error ? reject(error) : resolve()))
    server.closeAllConnections?.()
  })
  return { request, login, close, origin }
}

const cookieOf = response => response.headers.getSetCookie()[0].split(';')[0]

test('без сессии snapshot и session отвечают 401, неверный пароль — 401', async () => {
  const api = await startTestApi()
  try {
    const snapshot = await api.request('/api/repository/snapshot')
    assert.equal(snapshot.status, 401)
    assert.deepEqual(await snapshot.json(), { error: 'Войдите в приложение' })
    assert.equal((await api.request('/api/repository/session')).status, 401)
    const wrong = await api.login('operator', 'wrong-test-password')
    assert.equal(wrong.status, 401)
    assert.deepEqual(await wrong.json(), { error: 'Неверные данные входа' })
  } finally {
    await api.close()
  }
})

test('вход оператора и администратора выдаёт cookie, роль и права', async () => {
  const api = await startTestApi()
  try {
    const cookies = {}
    for (const [role, password] of [['operator', OPERATOR_PASSWORD], ['admin', ADMIN_PASSWORD]]) {
      const response = await api.login(role, password)
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { role })
      const setCookies = response.headers.getSetCookie()
      assert.equal(setCookies.length, 1)
      const raw = setCookies[0]
      assert.match(raw, /^drip_session=[a-f0-9]{64}; /)
      const attributes = raw.split('; ').slice(1)
      for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/api/repository/', 'Max-Age=28800']) {
        assert.ok(attributes.includes(attribute), `нет атрибута ${attribute}`)
      }
      assert.ok(!attributes.includes('Secure'))
      cookies[role] = cookieOf(response)
      const session = await api.request('/api/repository/session', { headers: { Cookie: cookies[role] } })
      assert.equal(session.status, 200)
      assert.deepEqual(await session.json(), { role })
    }

    const operatorSnapshot = await api.request('/api/repository/snapshot', { headers: { Cookie: cookies.operator } })
    assert.equal(operatorSnapshot.status, 200)
    const snapshot = await operatorSnapshot.json()
    assert.equal(snapshot.role, 'operator')
    assert.equal('adminPassword' in snapshot.settings, false)

    const operatorForecast = await api.request('/api/repository/set-forecast', { headers: { Cookie: cookies.operator } })
    assert.equal(operatorForecast.status, 403)
    const adminForecast = await api.request('/api/repository/set-forecast?refresh=1', { headers: { Cookie: cookies.admin } })
    assert.equal(adminForecast.status, 200)
    assert.deepEqual(await adminForecast.json(), { refresh: true })

    const operatorCommand = await api.request('/api/repository/command/clearDemoData', {
      method: 'POST',
      headers: {
        Origin: api.origin,
        Cookie: cookies.operator,
        'Idempotency-Key': '00000000-0000-4000-8000-000000000001',
      },
    })
    assert.equal(operatorCommand.status, 403)
  } finally {
    await api.close()
  }
})

test('POST проверяет Origin, logout не удаляет чужую сессию', async () => {
  const api = await startTestApi()
  try {
    const body = JSON.stringify({ role: 'operator', password: OPERATOR_PASSWORD })
    const missing = await api.request('/api/repository/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    assert.equal(missing.status, 403)
    const foreign = await api.request('/api/repository/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
      body,
    })
    assert.equal(foreign.status, 403)
    assert.equal(foreign.headers.getSetCookie().length, 0)

    const loggedIn = await api.login('operator', OPERATOR_PASSWORD)
    assert.equal(loggedIn.status, 200)
    const cookie = cookieOf(loggedIn)
    const foreignLogout = await api.request('/api/repository/logout', {
      method: 'POST',
      headers: { Origin: 'http://evil.example', Cookie: cookie },
    })
    assert.equal(foreignLogout.status, 403)
    const session = await api.request('/api/repository/session', { headers: { Cookie: cookie } })
    assert.equal(session.status, 200)
  } finally {
    await api.close()
  }
})

test('logout всегда очищает сессию и cookie и отвечает 204', async () => {
  const api = await startTestApi()
  try {
    const noCookie = await api.request('/api/repository/logout', {
      method: 'POST',
      headers: { Origin: api.origin },
    })
    assert.equal(noCookie.status, 204)
    assert.match(noCookie.headers.getSetCookie()[0], /^drip_session=; /)

    const loggedIn = await api.login('operator', OPERATOR_PASSWORD)
    assert.equal(loggedIn.status, 200)
    const rawLoginCookie = loggedIn.headers.getSetCookie()[0]
    const cookie = rawLoginCookie.split(';')[0]
    assert.equal((await api.request('/api/repository/session', { headers: { Cookie: cookie } })).status, 200)

    const logout = await api.request('/api/repository/logout', {
      method: 'POST',
      headers: { Origin: api.origin, Cookie: cookie },
    })
    assert.equal(logout.status, 204)
    const cleared = logout.headers.getSetCookie()
    assert.equal(cleared.length, 1)
    assert.match(cleared[0], /^drip_session=; /)
    const attributes = cleared[0].split('; ').slice(1)
    for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/api/repository/', 'Max-Age=0']) {
      assert.ok(attributes.includes(attribute), `нет атрибута ${attribute}`)
    }

    const repeat = await api.request('/api/repository/logout', {
      method: 'POST',
      headers: { Origin: api.origin, Cookie: cookie },
    })
    assert.equal(repeat.status, 204)
    assert.equal(repeat.headers.getSetCookie().length, 1)

    const afterSession = await api.request('/api/repository/session', { headers: { Cookie: cookie } })
    assert.equal(afterSession.status, 401)
    const afterSnapshot = await api.request('/api/repository/snapshot', { headers: { Cookie: cookie } })
    assert.equal(afterSnapshot.status, 401)
  } finally {
    await api.close()
  }
})

test('после пяти неудачных попыток вход блокируется на 15 минут', async () => {
  const api = await startTestApi()
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await api.login('operator', 'wrong-test-password')).status, 401)
    }
    const blocked = await api.login('operator', OPERATOR_PASSWORD)
    assert.equal(blocked.status, 429)
    assert.deepEqual(await blocked.json(), { error: 'Слишком много попыток входа. Попробуйте позже.' })
    const retryAfter = blocked.headers.get('retry-after')
    assert.match(retryAfter, /^[1-9]\d*$/)
    assert.ok(Number(retryAfter) > 0 && Number(retryAfter) <= 15 * 60)

    const adminLogin = await api.login('admin', ADMIN_PASSWORD)
    assert.equal(adminLogin.status, 200)
  } finally {
    await api.close()
  }
})

test('без доверенного прокси X-Forwarded-For не обходит лимит входа', async () => {
  const api = await startTestApi()
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await api.request('/api/repository/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: api.origin, 'X-Forwarded-For': `203.0.113.${attempt + 1}` },
        body: JSON.stringify({ role: 'operator', password: 'wrong-test-password' }),
      })
      assert.equal(response.status, 401)
    }
    const blocked = await api.request('/api/repository/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin, 'X-Forwarded-For': '203.0.113.99' },
      body: JSON.stringify({ role: 'operator', password: OPERATOR_PASSWORD }),
    })
    assert.equal(blocked.status, 429)
  } finally {
    await api.close()
  }
})

test('с доверенным прокси лимит считается по клиенту из X-Forwarded-For', async () => {
  const api = await startTestApi({ trustProxy: 1 })
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await api.request('/api/repository/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: api.origin, 'X-Forwarded-For': '203.0.113.10' },
        body: JSON.stringify({ role: 'operator', password: 'wrong-test-password' }),
      })
      assert.equal(response.status, 401)
    }
    const otherClient = await api.request('/api/repository/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin, 'X-Forwarded-For': '198.51.100.77' },
      body: JSON.stringify({ role: 'operator', password: OPERATOR_PASSWORD }),
    })
    assert.equal(otherClient.status, 200)
    const spoofed = await api.request('/api/repository/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin, 'X-Forwarded-For': '198.51.100.77, 203.0.113.10' },
      body: JSON.stringify({ role: 'operator', password: OPERATOR_PASSWORD }),
    })
    assert.equal(spoofed.status, 429)
  } finally {
    await api.close()
  }
})

test('успешный вход сбрасывает счётчик неудач', async () => {
  const api = await startTestApi()
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      assert.equal((await api.login('operator', 'wrong-test-password')).status, 401)
    }
    assert.equal((await api.login('operator', OPERATOR_PASSWORD)).status, 200)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      assert.equal((await api.login('operator', 'wrong-test-password')).status, 401)
    }
    assert.equal((await api.login('operator', OPERATOR_PASSWORD)).status, 200)

    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await api.login('admin', 'wrong-test-password')).status, 401)
    }
    assert.equal((await api.login('admin', ADMIN_PASSWORD)).status, 429)
  } finally {
    await api.close()
  }
})

test('некорректный JSON и неизвестная роль возвращают 400', async () => {
  const api = await startTestApi()
  try {
    const invalid = await api.request('/api/repository/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin },
      body: '{не json',
    })
    assert.equal(invalid.status, 400)
    assert.deepEqual(await invalid.json(), { error: 'Некорректный запрос' })

    const empty = await api.request('/api/repository/login', {
      method: 'POST',
      headers: { Origin: api.origin },
      body: '',
    })
    assert.equal(empty.status, 400)
    assert.deepEqual(await empty.json(), { error: 'Некорректный запрос' })

    const unknownRole = await api.login('manager', OPERATOR_PASSWORD)
    assert.equal(unknownRole.status, 400)
    assert.deepEqual(await unknownRole.json(), { error: 'Неизвестная роль' })
    assert.equal((await api.login('operator', OPERATOR_PASSWORD)).status, 200)
  } finally {
    await api.close()
  }
})

test('для https origin cookie и logout содержат Secure', async () => {
  const api = await startTestApi({ origin: 'https://drip.example' })
  try {
    const response = await api.login('operator', OPERATOR_PASSWORD)
    assert.equal(response.status, 200)
    const raw = response.headers.getSetCookie()[0]
    assert.match(raw, /^drip_session=[a-f0-9]{64}; /)
    assert.ok(raw.split('; ').includes('Secure'))

    const logout = await api.request('/api/repository/logout', {
      method: 'POST',
      headers: { Origin: api.origin, Cookie: raw.split(';')[0] },
    })
    assert.equal(logout.status, 204)
    const cleared = logout.headers.getSetCookie()[0]
    assert.match(cleared, /^drip_session=; /)
    assert.ok(cleared.split('; ').includes('Secure'))
  } finally {
    await api.close()
  }
})

test('passwordless-режим работает без входа и отдаёт роль operator', async () => {
  const api = await startTestApi({ passwordless: true })
  try {
    const session = await api.request('/api/repository/session')
    assert.equal(session.status, 200)
    assert.deepEqual(await session.json(), { role: 'operator' })

    const snapshot = await api.request('/api/repository/snapshot')
    assert.equal(snapshot.status, 200)
    const body = await snapshot.json()
    assert.equal(body.role, 'operator')
    assert.equal('adminPassword' in body.settings, false)

    assert.equal((await api.request('/api/repository/set-forecast')).status, 403)
    const logout = await api.request('/api/repository/logout', {
      method: 'POST',
      headers: { Origin: api.origin },
    })
    assert.equal(logout.status, 204)
  } finally {
    await api.close()
  }
})

test('ключ сборки читает только один день и не наследует права браузера', async t => {
  const token = randomBytes(32).toString('hex')
  const path = '/api/repository/v1/assembly-reports'
  const day = '2026-12-24'
  const url = path + '?date=' + day
  const headers = { Authorization: 'Bearer ' + token }
  const disabled = await startTestApi()
  t.after(disabled.close)
  assert.equal((await disabled.request(url, { headers })).status, 401)
  const api = await startTestApi({
    passwordless: true,
    assemblyReadToken: token,
    repository: {
      isCalendarDate: date => date === day || date === '2026-12-25',
      readAssemblyDay: async date => {
        if (date !== day) throw new Error('Внутренняя ошибка')
        return { version: 1, date, reports: [] }
      },
    },
  })
  t.after(api.close)
  const cookie = cookieOf(await api.login('admin'))
  assert.equal((await api.request(url, { headers: { cookie } })).status, 401)
  assert.equal((await api.request(url, { headers: { Authorization: 'Bearer wrong' } })).status, 401)
  assert.deepEqual(await (await api.request(url, { headers })).json(), { version: 1, date: day, reports: [] })
  for (const invalid of [path, url + '&date=' + day, url + '&employee=1', path + '?date=2026-02-30']) {
    assert.equal((await api.request(invalid, { headers })).status, 400)
  }
  assert.equal((await api.request(path + '?date=2026-12-25', { headers })).status, 503)
  const auth = { ...headers, cookie, Origin: api.origin }
  assert.equal((await api.request(url, { headers: auth, method: 'POST' })).status, 405)
  assert.equal((await api.request('/api/repository/snapshot', { headers: auth })).status, 403)
  for (const name of ['reportAssembly', 'adjustInventory', 'exportServerBackup', 'addEmployee']) {
    assert.equal((await api.request('/api/repository/command/' + name, { headers: auth, method: 'POST' })).status, 403)
  }
})
