import { db } from './db'
import { uid } from '@/domain/calculations'
import { workshopToday } from '@/domain/workshopDay'
import { DEFAULT_SETTINGS, type AppSettings } from '@/domain/types'

export const allTables = () => db.tables
export const today = () => workshopToday()

export async function audit(action: string, entityType: string, entityId: string, description: string, isDemo = false) {
  await db.auditEvents.add({ id: uid(), action, entityType, entityId, description, createdAt: new Date().toISOString(), isDemo })
}

export async function warn(type: import('@/domain/types').WarningType, message: string, ids: { lotId?: string; taskId?: string; reportId?: string } = {}, isDemo = false) {
  await db.warnings.add({ id: uid(), type, message, read: false, createdAt: new Date().toISOString(), ...ids, isDemo })
}

export async function getSettings(): Promise<AppSettings> {
  return (await db.settings.get('settings')) ?? DEFAULT_SETTINGS
}
