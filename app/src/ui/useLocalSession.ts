import { useSyncExternalStore } from 'react'
import { readLocalSession, subscribeLocalSession, type LocalRole } from '@/domain/authSession'

export function useLocalSession(): LocalRole | null {
  return useSyncExternalStore(subscribeLocalSession, readLocalSession, () => 'operator')
}
