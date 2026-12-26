import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { OperationConflict, runOperation } from './operations.mjs'

const digest = value => createHash('sha256').update(value).digest()
const sessionDuration = 8 * 60 * 60 * 1000
const loginWindow = 15 * 60 * 1000
const maxLoginAttempts = 5
const maxLoginAttemptAddresses = 5000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function readBody(req) {
  let bytes = 0
  const chunks = []
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 16 * 1024 * 1024) throw new Error('Запрос слишком большой')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function createRepositoryApi({ pool, repository, store, origin, passwordless, operatorPassword, adminPassword, trustProxy = 0, json, refreshMoySklad, checkMoySklad, previewMoySklad, refreshCatalog, readHistory, readSetForecast, readSetForecastStatus, refreshSkuStock }) {
  const sessions = new Map()
  const loginFailures = new Map()
  const clientAddress = req => {
    const fallback = req.socket.remoteAddress ?? 'unknown'
    if (trustProxy > 0) {
      const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map(value => value.trim()).filter(Boolean)
      const candidate = chain.at(-trustProxy)
      if (candidate && isIP(candidate)) return candidate
    }
    return fallback
  }
  const pruneLoginFailures = now => {
    for (const [address, entry] of loginFailures) if (entry.expires <= now) loginFailures.delete(address)
  }
  const recordLoginFailure = (address, now) => {
    pruneLoginFailures(now)
    const entry = loginFailures.get(address)
    if (entry) entry.count += 1
    else {
      if (loginFailures.size >= maxLoginAttemptAddresses) loginFailures.delete(loginFailures.keys().next().value)
      loginFailures.set(address, { count: 1, expires: now + loginWindow })
    }
  }
  const passwords = passwordless ? null : { operator: digest(operatorPassword), admin: digest(adminPassword) }
  const { host, protocol } = new URL(origin)
  const secure = protocol === 'https:' ? '; Secure' : ''
  const commands = {
    createLot: [1, true],
    updateLot: [2, true],
    deleteLot: [1, true],
    updateLotDegassing: [3, true],
    approveSchedule: [1, true],
    markBU: [1, true],
    produce: [5, false],
    writeOffProduction: [3, true],
    addEmployee: [2, true],
    toggleEmployee: [1, true],
    adjustInventory: [6, true],
    reassignInventory: [3, true],
    createAssemblyPlan: [4, true],
    confirmAssemblyPlan: [3, true],
    updateAssemblyTask: [3, true],
    reportAssembly: [6],
    cancelAssemblyTask: [2, true],
    warnAdmin: [2],
    closeProductionDay: [2, true],
    correctAssemblyReport: [4, true],
    correctProductionEntry: [4, true],
    updateProductionCalendar: [1, true],
    addManualComposition: [3, true],
    updateManualComposition: [3, true],
    updateImportedComposition: [2, true],
    saveImportedCompositions: [4, true],
    saveCsvCompositions: [3, true],
    toggleComposition: [2, true],
    linkMoySkladComposition: [3, true],
    deleteComposition: [2, true],
    updateMoySkladEntry: [3, true],
    refreshMoySklad: [1, true],
    checkMoySklad: [0, true],
    refreshMoySkladCatalog: [0, true],
    setMoySkladDripExcluded: [2, true],
    readMoySkladHistory: [1, true],
    readMoySkladSetForecast: [0, true],
    readMoySkladSkuStock: [0, true],
    refreshMoySkladSkuStock: [0, true],
    markMoySkladAssembly: [3, true],
    previewMoySklad: [1, true],
    refreshPublicSheets: [2, true],
    resetServerData: [0, true],
    markWarning: [2, true],
    clearDemoData: [0, true],
    seedDemoData: [0, true],
    exportServerBackup: [0, true],
    importServerBackup: [1, true],
    readProductivity: [1, true],
    previewBackup: [1, true],
    updateSettings: [1],
    addPurpose: [1, true],
    renamePurpose: [2, true],
    updateStockFact: [2, true],
  }

  return async function route(req, res, path) {
    if (!path.startsWith('/api/repository/')) return false
    const reply = (status, body) => { json(res, status, body); return true }
    const token = /(?:^|; *)drip_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1]
    const session = sessions.get(token)
    if (passwordless && req.headers.host !== host) return reply(403, { error: 'Откройте приложение по локальному адресу' })
    if (req.method === 'POST' && req.headers.origin !== origin) return reply(403, { error: 'Недопустимый источник запроса' })

    if (path === '/api/repository/logout' && req.method === 'POST') {
      sessions.delete(token)
      res.setHeader('Set-Cookie', `drip_session=; HttpOnly; SameSite=Strict; Path=/api/repository/; Max-Age=0${secure}`)
      return reply(204)
    }

    if (path === '/api/repository/login' && req.method === 'POST') {
      let input
      try {
        input = JSON.parse(await readBody(req))
      } catch {
        return reply(400, { error: 'Некорректный запрос' })
      }
      const role = input?.role
      if (role !== 'operator' && role !== 'admin') return reply(400, { error: 'Неизвестная роль' })
      const now = Date.now()
      pruneLoginFailures(now)
      const attemptKey = `${clientAddress(req)}\0${role}`
      const failures = loginFailures.get(attemptKey)
      if (failures && failures.count >= maxLoginAttempts) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((failures.expires - now) / 1000))))
        return reply(429, { error: 'Слишком много попыток входа. Попробуйте позже.' })
      }
      if (passwords && (typeof input.password !== 'string' || !timingSafeEqual(passwords[role], digest(input.password)))) {
        recordLoginFailure(attemptKey, Date.now())
        return reply(401, { error: 'Неверные данные входа' })
      }
      for (const [key, value] of sessions) if (value.expires <= Date.now()) sessions.delete(key)
      if (sessions.size >= 1000) return reply(503, { error: 'Слишком много активных сеансов' })
      loginFailures.delete(attemptKey)
      if (token) sessions.delete(token)
      const next = randomBytes(32).toString('hex')
      sessions.set(next, { role, expires: Date.now() + sessionDuration })
      res.setHeader('Set-Cookie', `drip_session=${next}; HttpOnly; SameSite=Strict; Path=/api/repository/; Max-Age=28800${secure}`)
      return reply(200, { role })
    }

    const activeSession = session && session.expires > Date.now() ? session : undefined
    if (!activeSession && !passwordless) return reply(401, { error: 'Войдите в приложение' })
    const role = activeSession?.role ?? 'operator'
    if (path === '/api/repository/session' && req.method === 'GET') return reply(200, { role })
    if (path === '/api/repository/snapshot' && req.method === 'GET') {
      try {
        const snapshot = await repository.readAppSnapshot()
        const { adminPassword: _password, ...settings } = snapshot.settings
        return reply(200, { ...snapshot, settings, role })
      } catch (error) {
        console.error('Не удалось прочитать снимок приложения:', error.message)
        return reply(503, { error: 'Данные временно недоступны. Попробуйте снова.' })
      }
    }
    if (path === '/api/repository/set-forecast' && req.method === 'GET') {
      if (role !== 'admin') return reply(403, { error: 'Требуются права администратора' })
      const refresh = new URL(req.url, origin).searchParams.get('refresh') === '1'
      return reply(200, await readSetForecastStatus(refresh))
    }

    const match = /^\/api\/repository\/command\/([A-Za-z]+)$/.exec(path)
    const command = match?.[1]
    if (!command || !Object.hasOwn(commands, command)) return reply(404, { error: 'Команда не найдена' })
    if (req.method !== 'POST') return reply(405, { error: 'Метод не поддерживается' })
    const [arity, adminOnly] = commands[command]
    const isAdmin = role === 'admin'
    if (adminOnly && !isAdmin) return reply(403, { error: 'Требуются права администратора' })
    const key = req.headers['idempotency-key']
    if (typeof key !== 'string' || !uuid.test(key)) return reply(400, { error: 'Укажите ключ операции' })
    const body = await readBody(req)
    const args = JSON.parse(body)
    if (!Array.isArray(args) || args.length > arity) return reply(400, { error: 'Некорректные параметры команды' })
    if (command === 'addManualComposition' && (args.length < 3 || typeof args[2] !== 'string' || !args[2])) {
      return reply(400, { error: 'Укажите идентификатор товара МоегоСклада' })
    }
    if (command === 'createAssemblyPlan' && args[1] === null) args[1] = undefined
    if (command === 'updateSettings') {
      const patch = args[0]
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || (Object.hasOwn(patch, 'adminPassword') || Object.hasOwn(patch, 'moySkladCatalog') || Object.hasOwn(patch, 'moySkladSkuSnapshot') || Object.hasOwn(patch, 'moySkladExcludedProducts')) ||
          (!isAdmin && Object.keys(patch).some(field => field !== 'theme'))) return reply(403, { error: 'Недостаточно прав для изменения настроек' })
    }
    try {
      if (command === 'refreshMoySkladSkuStock') return reply(200, await refreshSkuStock())
      if (command === 'readMoySkladHistory') return reply(200, await readHistory(args[0]))
      if (command === 'readMoySkladSetForecast') return reply(200, await readSetForecast())
      if (command === 'refreshMoySkladCatalog') return reply(200, await refreshCatalog())
      if (command === 'previewMoySklad') return reply(200, await previewMoySklad(args[0]))
      if (command === 'checkMoySklad') return reply(200, await checkMoySklad())
      if (command === 'refreshMoySklad') return reply(200, await refreshMoySklad(args[0] === true))
      if (command === 'refreshPublicSheets') return reply(200, await repository.refreshPublicSheets(...args))
      if (command === 'exportServerBackup' || command === 'previewBackup' || command === 'readProductivity' || command === 'readMoySkladSkuStock') return reply(200, await repository[command](...args))
      const result = await runOperation(pool, { actorId: role, key, command, body },
        client => store.runWrite(client, () => repository[command](...args), isAdmin))
      return reply(200, result)
    } catch (error) {
      if (command === 'confirmAssemblyPlan' || command === 'updateAssemblyTask') {
        await repository.recordReservationWarning?.(error).catch(failure => {
          console.error('Не удалось записать предупреждение о резерве:', failure.message)
        })
      }
      if (command === 'correctProductionEntry' && Array.isArray(error.taskIds) && Array.isArray(error.reportIds)) {
        return reply(409, { error: error.message, taskIds: error.taskIds, reportIds: error.reportIds })
      }
      if (error instanceof OperationConflict) return reply(409, { error: error.message })
      if (!error.code && !(error instanceof TypeError)) return reply(422, { error: error.message })
      return reply(422, { error: 'Не удалось выполнить команду' })
    }
  }
}
