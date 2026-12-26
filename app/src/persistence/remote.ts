import { ProductionCorrectionConflict } from './productionCorrection'
import type { AppSettings } from '@/domain/types'
import type { readAppSnapshot } from './snapshot'

export function serverMode() {
  return typeof document !== 'undefined' && document.querySelector('meta[name="drip-girl-storage"]')?.getAttribute('content') === 'server'
}

export function passwordlessServer() {
  return serverMode() && document.querySelector('meta[name="drip-girl-passwordless"]')?.getAttribute('content') === 'enabled'
}

export class ServerError extends Error {
  readonly status: number
  constructor(message: string, status: number) { super(message); this.status = status }
}

export const storageChanged = 'drip-storage-changed'

async function request<T>(path: string, body?: unknown, key?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/repository/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => undefined)
    if (response.status === 409 && Array.isArray(payload?.taskIds) && Array.isArray(payload?.reportIds)) {
      throw new ProductionCorrectionConflict(payload.error, payload.taskIds, payload.reportIds)
    }
    throw new ServerError(payload?.error ?? 'Не удалось связаться с сервером', response.status)
  }
  return response.status === 204 ? undefined as T : response.json()
}

export type ServerRole = 'operator' | 'admin'
export const loginServer = (role: ServerRole, password?: string, signal?: AbortSignal) =>
  request<{ role: ServerRole }>('login', { role, password }, undefined, signal)
export const logoutServer = () => request<void>('logout', {})
export const readServerSetForecast = <T>(refresh: boolean, signal: AbortSignal) =>
  request<T>(refresh ? 'set-forecast?refresh=1' : 'set-forecast', undefined, undefined, signal)

export async function readServerSnapshot(signal?: AbortSignal) {
  const snapshot = await request<Awaited<ReturnType<typeof readAppSnapshot>> & { role: ServerRole }>('snapshot', undefined, undefined, signal)
  return { ...snapshot, settings: { ...snapshot.settings, adminPassword: '' } as AppSettings }
}

const pendingAssemblyReports = new Map<string, string>()

export async function serverCommand<T>(name: string, args: unknown[]): Promise<T> {
  const report = name === 'reportAssembly' ? JSON.stringify(args) : undefined
  const key = (report && pendingAssemblyReports.get(report)) || crypto.randomUUID()
  if (report) pendingAssemblyReports.set(report, key)
  const clearReport = () => {
    if (report && pendingAssemblyReports.get(report) === key) pendingAssemblyReports.delete(report)
  }
  const send = () => request<T>('command/' + name, args, key)
  try {
    const result = await send().catch(error => {
      if (error instanceof TypeError) return send()
      throw error
    })
    clearReport()
    window.dispatchEvent(new Event(storageChanged))
    return result
  } catch (error) {
    if (error instanceof ServerError && [400, 409, 422].includes(error.status)) clearReport()
    throw error
  }
}

export function routed<Args extends unknown[], Result>(name: string, local: (...args: Args) => Promise<Result>) {
  return (...args: Args) => serverMode() ? serverCommand<Result>(name, args) : local(...args)
}
