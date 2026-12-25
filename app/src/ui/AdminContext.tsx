import { logoutServer, passwordlessServer, serverMode, storageChanged } from '@/persistence/remote'
import { createContext, useContext, useState, type ReactNode } from 'react'
import { toast } from 'sonner'

import { logoutLocal } from '@/domain/authSession'
import { hasAdminSession } from '@/domain/adminSession'
import { useAppData } from '@/hooks/useAppData'
import { useLocalSession } from './useLocalSession'

interface AdminContextValue {
  unlocked: boolean
  switchingRole: boolean
  loggingOut: boolean
  logout: () => Promise<void>
  loginOpen: boolean
  setLoginOpen: (open: boolean) => void
}
const AdminContext = createContext<AdminContextValue | null>(null)

export function AdminProvider({ children }: { children: ReactNode }) {
  const { serverRole } = useAppData()
  const localRole = useLocalSession()
  const [switchingRole] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [loginOpen, setLoginOpen] = useState(false)
  const passwordMode = serverMode() && !passwordlessServer()
  const unlocked = passwordMode ? serverRole === 'admin' : localRole === 'admin' || (!serverMode() && hasAdminSession())

  const logout = async () => {
    if (loggingOut) return
    setLoggingOut(true)
    try {
      if (serverMode()) await logoutServer()
      logoutLocal()
      window.dispatchEvent(new Event(storageChanged))
    } catch (error) {
      const retry = () => { void logout().catch(() => undefined) }
      toast.error(error instanceof Error ? `Не удалось выйти: ${error.message}` : 'Не удалось выйти', {
        action: { label: 'Повторить', onClick: retry },
      })
      throw error
    } finally {
      setLoggingOut(false)
    }
  }
  return <AdminContext.Provider value={{ unlocked, switchingRole, loggingOut, logout, loginOpen, setLoginOpen }}>{children}</AdminContext.Provider>
}

export function useAdmin() {
  const value = useContext(AdminContext)
  if (!value) throw new Error('AdminProvider отсутствует')
  return value
}
