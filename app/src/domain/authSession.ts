import { adminSessionKey } from './adminSession'

export type LocalRole = 'operator' | 'admin'

const STORAGE_KEY = 'drip-girl-session-v1'
const CHANGE_EVENT = 'drip-girl-auth-changed'

let cached: LocalRole | null | undefined

function syncAdminFlag(role: LocalRole | null) {
  if (typeof sessionStorage === 'undefined') return
  try {
    if (role === 'admin') sessionStorage.setItem(adminSessionKey, 'yes')
    else sessionStorage.removeItem(adminSessionKey)
  } catch {
    // Хранилище может быть недоступно в приватном режиме — роль всё равно остаётся в состоянии приложения.
  }
}

function readStorage(): LocalRole | null | undefined {
  if (typeof localStorage === 'undefined') return undefined
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return undefined
    const parsed = JSON.parse(raw) as { role?: unknown }
    return parsed.role === 'operator' || parsed.role === 'admin' ? parsed.role : null
  } catch {
    return undefined
  }
}

function compute(): LocalRole | null {
  const stored = readStorage()
  // Первый запуск локального/беспарольного режима открывается оператором.
  // После явного выхода в хранилище лежит { role: null } — тогда показываем вход.
  return stored === undefined ? 'operator' : stored
}

export function readLocalSession(): LocalRole | null {
  if (cached === undefined) {
    cached = compute()
    syncAdminFlag(cached)
  }
  return cached
}

export function subscribeLocalSession(listener: () => void) {
  if (typeof window === 'undefined') return () => undefined
  const onChange = () => {
    cached = compute()
    syncAdminFlag(cached)
    listener()
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) onChange()
  }
  window.addEventListener(CHANGE_EVENT, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange)
    window.removeEventListener('storage', onStorage)
  }
}

function write(role: LocalRole | null) {
  cached = role
  syncAdminFlag(role)
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ role })) } catch { /* без хранилища вход действует до перезагрузки */ }
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT))
}

export function loginLocal(role: LocalRole) {
  write(role)
}

export function logoutLocal() {
  write(null)
}
