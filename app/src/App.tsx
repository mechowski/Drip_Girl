import { serverMode } from '@/persistence/remote'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router'
import { Archive, Boxes, ChevronRight, ClipboardList, Coffee, Database, Layers3, LayoutDashboard, LogOut, Menu, Moon, ShieldCheck, Sun, Users } from 'lucide-react'
import { toast, Toaster } from 'sonner'
import { MotionConfig } from 'framer-motion'
import { useAppData } from '@/hooks/useAppData'
import { updateSettings } from '@/persistence/actions'
import { useMoySkladRefresh } from '@/hooks/useMoySkladRefresh'
import { useSheetRefresh } from '@/hooks/useSheetRefresh'
import { isCalendarDate } from '@/domain/calendar'
import { AdminProvider, useAdmin } from '@/ui/AdminContext'
import { AppDataProvider } from '@/ui/AppDataProvider'
import { Badge, Button, Loading, Modal } from '@/ui/components'
import { WarningsDropdown } from '@/ui/WarningsDropdown'
import { QuickViews } from '@/ui/QuickViews'
import './App.css'

const DashboardPage = lazy(() => import('@/pages/DashboardPage'))
const InventoryPage = lazy(() => import('@/pages/InventoryPage'))
const CompositionsPage = lazy(() => import('@/pages/CompositionsPage'))
const AssemblyPage = lazy(() => import('@/pages/AssemblyPage'))
const ReportsPage = lazy(() => import('@/pages/ReportsPage'))
const EmployeesPage = lazy(() => import('@/pages/EmployeesPage'))
const AdminPage = lazy(() => import('@/pages/AdminPage'))

const productionNavigation = [
  { to: '/today', label: 'Сегодня', icon: LayoutDashboard },
  { to: '/inventory', label: 'Сток', icon: Boxes },
  { to: '/assembly', label: 'Сборка', icon: ClipboardList },
]
const managementNavigation = [
  { to: '/compositions', label: 'Составы', icon: Layers3 },
  { to: '/reports', label: 'Отчёты', icon: Archive },
  { to: '/employees', label: 'Сотрудники', icon: Users, adminOnly: true },
  { to: '/admin', label: 'Админка', icon: ShieldCheck, adminOnly: true },
]
const mobileNavigation = [...productionNavigation]
const browserThemeKey = 'drip-girl-theme'

// Старые закладки производства и корня ведут на «Сегодня» с окном
// «Производство дрипов» и нужным вложенным диалогом.
function legacyProductionTarget(params: URLSearchParams, forceProduction = false) {
  const next = new URLSearchParams()
  const task = params.get('task')
  if (task) {
    next.set('task', task)
    if (params.get('action') === 'produce') next.set('action', 'produce')
  }
  const lot = params.get('lot')
  if (lot) next.set('lot', lot)
  if (params.has('new')) next.set('new', '1')
  if (!next.size && !forceProduction) return '/today'
  return `/today?production=1${next.size ? `&${next}` : ''}`
}

function RootRedirect() {
  const [params] = useSearchParams()
  return <Navigate to={legacyProductionTarget(params)} replace />
}

function LegacyProductionRedirect() {
  const [params] = useSearchParams()
  return <Navigate to={legacyProductionTarget(params, true)} replace />
}

function LegacyCalendarRedirect() {
  const [params] = useSearchParams()
  const date = params.get('date')
  return <Navigate to={`/today?calendar=${date && isCalendarDate(date) ? date : ''}`} replace />
}

function Shell() {
  const data = useAppData(); const location = useLocation(); const navigate = useNavigate(); const { unlocked, loggingOut, logout } = useAdmin()
  const isServer = serverMode()
  const [browserTheme, setBrowserTheme] = useState(() => {
    if (!isServer) return undefined
    try {
      const saved = localStorage.getItem(browserThemeKey)
      return saved === 'light' || saved === 'dark' ? saved : undefined
    } catch { return undefined }
  })
  const currentTheme = browserTheme ?? data.settings.theme
  const [mobileMenu, setMobileMenu] = useState(false)
  const unread = unlocked ? data.warnings.filter((item) => !item.read).length : 0
  const visibleManagement = managementNavigation.filter((item) => unlocked || !item.adminOnly)
  const activeSection = productionNavigation.find((item) => item.to === location.pathname)
  const activePage = activeSection ?? visibleManagement.find((item) => item.to === location.pathname)
  const inMobileMenu = !!activePage && !mobileNavigation.some((item) => item.to === activePage.to)
  useEffect(() => { document.documentElement.classList.toggle('dark', currentTheme === 'dark'); document.documentElement.style.colorScheme = currentTheme }, [currentTheme])
  useSheetRefresh(data.sheetConnections)
  useMoySkladRefresh()
  const toggleTheme = () => {
    const theme = currentTheme === 'dark' ? 'light' : 'dark'
    const style = document.createElement('style')
    style.append(document.createTextNode('*,*::before,*::after{transition:none !important}'))
    document.head.append(style)
    document.documentElement.classList.toggle('dark', theme === 'dark')
    document.documentElement.style.colorScheme = theme
    void document.body.offsetHeight
    requestAnimationFrame(() => requestAnimationFrame(() => style.remove()))
    if (isServer) {
      setBrowserTheme(theme)
      try { localStorage.setItem(browserThemeKey, theme) } catch { /* Выбор действует до выхода или перезагрузки. */ }
      return
    }
    void updateSettings({ theme }).catch(() => {
      document.documentElement.classList.toggle('dark', data.settings.theme === 'dark')
      document.documentElement.style.colorScheme = data.settings.theme
      toast.error('Не удалось сохранить тему')
    })
  }
  const navItems = (items: typeof productionNavigation) => items.map(({ to, label, icon: Icon }) => <NavLink key={to} to={to} end={to === '/'}><Icon size={18} aria-hidden="true" /><span>{label}</span>{to === '/admin' && unread > 0 && <b aria-label={`Непрочитанных предупреждений: ${unread}`}>{unread}</b>}</NavLink>)
  return <div className="app-shell">
    <a className="skip-link" href="#main-content" onClick={(event) => {
      event.preventDefault()
      document.getElementById('main-content')?.focus()
    }}>К содержанию</a>
    <aside className="sidebar">
      <button className="brand" type="button" onClick={() => navigate('/today')}><span className="brand-mark"><Coffee size={23} aria-hidden="true" /></span><strong>Дриповщица</strong></button>
      <div className="nav-section">Рабочая смена</div><nav className="side-nav" aria-label="Производственная навигация">{navItems(productionNavigation)}</nav>
      <div className="nav-section">Управление</div><nav className="side-nav" aria-label="Навигация управления">{navItems(visibleManagement)}</nav>
      <div className="sidebar-note"><Database size={16} aria-hidden="true" />{serverMode() ? 'Серверное хранение' : 'Локальное хранение'}</div>
    </aside>
    <div className="main-column">
      <header className="topbar">
        <button className="brand mobile-brand" type="button" onClick={() => navigate('/today')}><span className="brand-mark"><Coffee size={19} aria-hidden="true" /></span><strong>Дриповщица</strong></button>
        <div className="topbar-context">{activePage && <><span>{activeSection ? 'Рабочая смена' : 'Управление'}</span><ChevronRight size={14} aria-hidden="true" /><strong>{activePage.label}</strong></>}</div>
        <div className="topbar-actions">
          <button className="icon-button topbar-icon" type="button" disabled={data.loading} onClick={toggleTheme} aria-label={currentTheme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}>{currentTheme === 'dark' ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}</button>
          {unlocked && <WarningsDropdown key={location.key} warnings={data.warnings} unread={unread} />}
        </div>
        <div className="topbar-role">
          <span className="role-status" aria-live="polite" aria-atomic="true">
            <span className="sr-only">Текущая роль: </span>
            <Badge tone={unlocked ? 'accent' : 'neutral'}>{unlocked ? <>Админ<span className="role-suffix">истратор</span></> : 'Оператор'}</Badge>
          </span>
          <Button className="logout-button" variant="secondary" size="sm" disabled={data.loading || loggingOut}
            onClick={() => { void logout().catch(() => undefined) }}><LogOut size={16} aria-hidden="true" />{loggingOut ? 'Выходим…' : 'Выйти'}</Button>
        </div>
      </header>
      <main className="content" id="main-content" tabIndex={-1}>
        <Suspense key={`${location.pathname}:${unlocked}`} fallback={<Loading />}>
          {data.loading ? <Loading /> : <QuickViews><Routes>
            <Route path="/today" element={<DashboardPage />} />
            <Route path="/" element={<RootRedirect />} />
            <Route path="/calendar" element={<LegacyCalendarRedirect />} />
            <Route path="/production" element={<LegacyProductionRedirect />} />
            <Route path="/inventory" element={<InventoryPage />} />
            <Route path="/compositions" element={<CompositionsPage />} />
            <Route path="/assembly" element={<AssemblyPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/employees" element={unlocked ? <EmployeesPage /> : <Navigate to="/today" replace />} />
            <Route path="/admin" element={unlocked ? <AdminPage /> : <Navigate to="/today" replace />} />
            <Route path="*" element={<Navigate to="/today" replace />} />
          </Routes></QuickViews>}
        </Suspense>
      </main>
    </div>
    <nav className="bottom-nav" aria-label="Мобильная навигация">{navItems(mobileNavigation)}<button type="button" className={inMobileMenu ? 'active' : undefined} aria-haspopup="dialog" aria-expanded={mobileMenu} onClick={() => setMobileMenu(true)}><Menu size={20} aria-hidden="true" /><span>Ещё</span></button></nav>
    {mobileMenu && <Modal title="Все разделы" onClose={() => setMobileMenu(false)}><div className="mobile-menu-grid">{visibleManagement.map(({ to, label, icon: Icon }) => <button type="button" key={to} aria-current={to === location.pathname ? 'page' : undefined} onClick={() => { navigate(to); setMobileMenu(false) }}><Icon size={21} aria-hidden="true" /><span>{label}</span></button>)}</div></Modal>}
    <div data-modal-announcements><Toaster position="top-right" richColors closeButton /></div>
  </div>
}

export default function App() { return <MotionConfig reducedMotion="user"><AppDataProvider><AdminProvider><Shell /></AdminProvider></AppDataProvider></MotionConfig> }
