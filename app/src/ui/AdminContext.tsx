import { loginServer, logoutServer, passwordlessServer, serverMode, storageChanged } from '@/persistence/remote'
import { createContext, useContext, useState, type ReactNode } from 'react'
import { toast } from 'sonner'

import { adminSessionKey, hasAdminSession } from '@/domain/adminSession'
import { useAppData } from '@/hooks/useAppData'

interface AdminContextValue {
  unlocked: boolean
  switchingRole: boolean
  lock: () => void
  requestUnlock: () => void
  loginOpen: boolean
  setLoginOpen: (open: boolean) => void
}
const AdminContext = createContext<AdminContextValue | null>(null)

export function AdminProvider({ children }: { children: ReactNode }) {
  const { serverRole } = useAppData()
  const [localAdmin, setLocalAdmin] = useState(() => !serverMode() && hasAdminSession())
  const [switchingRole, setSwitchingRole] = useState(false)
  const [loginOpen, setLoginOpen] = useState(false)
  const unlocked = serverMode() ? serverRole === 'admin' : localAdmin

  const switchServerRole = async (role: 'operator' | 'admin') => {
    setSwitchingRole(true)
    try {
      if (role === 'admin') await loginServer('admin')
      else await logoutServer()
      window.dispatchEvent(new Event(storageChanged))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось переключить роль')
    } finally {
      setSwitchingRole(false)
    }
  }
  const lock = () => {
    if (passwordlessServer()) {
      void switchServerRole('operator')
    } else if (serverMode()) {
      void logoutServer().then(() => window.dispatchEvent(new Event(storageChanged))).catch(() => toast.error('Не удалось выйти'))
    } else {
      sessionStorage.removeItem(adminSessionKey)
      setLocalAdmin(false)
    }
  }
  const requestUnlock = () => {
    if (passwordlessServer()) {
      void switchServerRole('admin')
    } else if (serverMode()) {
      setLoginOpen(true)
    } else {
      sessionStorage.setItem(adminSessionKey, 'yes')
      setLocalAdmin(true)
    }
  }
  return <AdminContext.Provider value={{ unlocked, switchingRole, lock, requestUnlock, loginOpen, setLoginOpen }}>{children}</AdminContext.Provider>
}

export function useAdmin() {
  const value = useContext(AdminContext)
  if (!value) throw new Error('AdminProvider отсутствует')
  return value
}
