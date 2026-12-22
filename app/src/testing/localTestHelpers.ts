import { clearDemoData, seedDemoData } from '@/persistence/repository'

declare global {
  interface Window {
    __dripTestHelpers?: {
      seedDemoData: () => Promise<void>
      clearDemoData: () => Promise<void>
    }
  }
}

// Отдельный от пользовательского интерфейса тестовый помощник локального
// режима: браузерные тесты наполняют базу без кнопок в админпанели.
export function installLocalTestHelpers() {
  window.__dripTestHelpers = { seedDemoData, clearDemoData }
}
