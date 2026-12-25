import { Component, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { workshopToday } from '@/domain/workshopDay'
import { Coffee, LogIn } from 'lucide-react'
import { appData, AppDataContext } from '@/hooks/useAppData'
import { readAppSnapshot } from '@/persistence/snapshot'
import { loginServer, passwordlessServer, readServerSnapshot, ServerError, serverMode, storageChanged, type ServerRole } from '@/persistence/remote'
import { loginLocal, logoutLocal, type LocalRole } from '@/domain/authSession'
import { useLocalSession } from './useLocalSession'
import { Button, Empty, Field, Input } from './components'

class StorageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <main className="content">
      <Empty title="Не удалось открыть приложение" text="Проверьте доступ к хранилищу в браузере и обновите страницу."
        action={<Button onClick={() => window.location.reload()}>Обновить страницу</Button>} />
    </main>
  }
}

function useWorkshopClock() {
  const [day, setDay] = useState(() => workshopToday())
  useEffect(() => {
    const refresh = () => setDay(workshopToday())
    const midnight = Date.parse(day + 'T00:00:00+03:00') + 86400000
    const timer = window.setTimeout(refresh, Math.max(0, midnight - Date.now()))
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [day])
}

function AppDataSubscription({ children, localRole }: { children: ReactNode; localRole: LocalRole | null }) {
  const snapshot = useLiveQuery(readAppSnapshot, [localRole ?? 'signed-out'])
  if (!localRole) return <LoginScreen onLocalLogin={loginLocal} />
  return <AppDataContext.Provider value={appData(snapshot)}>{children}</AppDataContext.Provider>
}

function LoginScreen({ onLocalLogin, passwordless = false }: { onLocalLogin?: (role: LocalRole) => void; passwordless?: boolean }) {
  const [role, setRole] = useState<ServerRole>('operator')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (onLocalLogin) {
        onLocalLogin(role)
      } else {
        await loginServer(role, passwordless ? undefined : password)
        if (passwordless) loginLocal(role)
        setPassword('')
        window.dispatchEvent(new Event(storageChanged))
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось войти')
    } finally {
      setBusy(false)
    }
  }
  return <main className="auth-layout"><form className="surface auth-card" onSubmit={submit}>
    <header><span className="brand-mark"><Coffee size={23} aria-hidden="true" /></span><h1>Вход в Дриповщицу</h1></header>
    <Field label="Роль"><select className="field-control" value={role} onChange={event => setRole(event.target.value as ServerRole)}><option value="operator">Оператор</option><option value="admin">Администратор</option></select></Field>
    {!onLocalLogin && !passwordless && <Field label="Пароль" error={passwordless ? '' : error}><Input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} /></Field>}
    {onLocalLogin && error && <p role="alert">{error}</p>}
    <Button disabled={busy}><LogIn size={17} aria-hidden="true" />{busy ? 'Вход…' : 'Войти'}</Button>
    {onLocalLogin && <p className="text-sm text-muted">В локальном режиме роль выбирается при входе. Выйти можно в верхней панели.</p>}
  </form></main>
}

function ServerDataSubscription({ children, localRole }: { children: ReactNode; localRole: LocalRole | null }) {
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readServerSnapshot>>>()
  const [needsLogin, setNeedsLogin] = useState(false)
  const [error, setError] = useState('')
  const passwordless = passwordlessServer()
  const gatedLocally = passwordless
  useEffect(() => {
    if (gatedLocally && !localRole) {
      setSnapshot(undefined)
      return
    }
    let sequence = 0
    const refresh = () => {
      const current = ++sequence
      void readServerSnapshot().then(async value => {
        if (current !== sequence) return
        // После входа администратора в беспарольном режиме роль на сервере
        // подтверждает выбранную роль; иначе просим войти заново.
        if (passwordless && localRole) {
          if (value.role !== localRole) {
            try {
              await loginServer(localRole)
              if (current === sequence) window.dispatchEvent(new Event(storageChanged))
              return
            } catch {
              logoutLocal()
              return
            }
          }
        }
        setSnapshot(value)
        setNeedsLogin(false)
        setError('')
      }).catch(reason => {
        if (current !== sequence) return
        if (!passwordless && reason instanceof ServerError && reason.status === 401) {
          setSnapshot(undefined)
          setNeedsLogin(true)
        } else {
          setError(reason instanceof ServerError ? reason.message : 'Нет связи с сервером. Попробуйте снова.')
        }
      })
    }
    window.addEventListener(storageChanged, refresh)
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(() => { if (!needsLogin) refresh() }, 5000)
    if (!needsLogin && !(gatedLocally && !localRole)) refresh()
    return () => {
      sequence++
      window.removeEventListener(storageChanged, refresh)
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [gatedLocally, localRole, needsLogin, passwordless])
  if (gatedLocally && !localRole) return <LoginScreen passwordless />
  if (!gatedLocally && needsLogin) return <LoginScreen />
  if (!snapshot) return <main className="auth-layout"><p className="surface" role="status">{error || 'Подключение к серверу…'}</p></main>
  return <AppDataContext.Provider value={appData(snapshot)}>{error && <p role="alert">{error}</p>}{children}</AppDataContext.Provider>
}

export function AppDataProvider({ children }: { children: ReactNode }) {
  useWorkshopClock()
  const localRole = useLocalSession()
  return <StorageErrorBoundary>{serverMode() ? <ServerDataSubscription localRole={localRole}>{children}</ServerDataSubscription> : <AppDataSubscription localRole={localRole}>{children}</AppDataSubscription>}</StorageErrorBoundary>
}
