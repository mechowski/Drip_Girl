import type { MoySkladCatalog, MoySkladSource, MoySkladSourceKind, MoySkladSources } from './types'

export const MOYSKLAD_SOURCE_KINDS: readonly MoySkladSourceKind[] = ['drips', 'sets', 'smols', 'smolProducts']

export const MOYSKLAD_SOURCE_LABELS: Record<MoySkladSourceKind, string> = {
  drips: 'Дрипы',
  sets: 'Готовые наборы',
  smols: 'Смолы — полуфабрикат для сборки',
  smolProducts: 'Смолы — готовая продукция',
}

// Короткие подписи для плотных мест: вкладок, легенд и кнопок предпросмотра.
// Полное имя остаётся в aria-label/title и в заголовках разделов.
export const MOYSKLAD_SOURCE_SHORT_LABELS: Record<MoySkladSourceKind, string> = {
  drips: 'Дрипы',
  sets: 'Готовые наборы',
  smols: 'Смолы · полуфабрикат',
  smolProducts: 'Смолы · готовая продукция',
}

// В локальном режиме словарь МоегоСклада не загружается с сервера: новый лот
// можно предложить только когда словарь уже есть или доступен серверный режим.
export function hasLotCatalog(catalog?: MoySkladCatalog): boolean {
  return Boolean(catalog?.products.length)
}

export interface MoySkladDirectoryEntry {
  id: string
  name: string
  path: string
}

export interface MoySkladDirectoryNode {
  key: string
  label: string
  path: string
  id?: string
  children: MoySkladDirectoryNode[]
}

export function emptyMoySkladSource(): MoySkladSource {
  return { groups: [], storeIds: [] }
}

// Старые сохранения могут не содержать категорий смолов. Дополняем их
// пустыми источниками, чтобы миграция и интерфейс работали с полным набором.
export function completeMoySkladSources(sources?: Partial<MoySkladSources>): MoySkladSources {
  return {
    drips: sources?.drips ?? emptyMoySkladSource(),
    sets: sources?.sets ?? emptyMoySkladSource(),
    smols: sources?.smols ?? emptyMoySkladSource(),
    smolProducts: sources?.smolProducts ?? emptyMoySkladSource(),
  }
}

export interface MoySkladSourceGroupConflict {
  groupId: string
  kinds: MoySkladSourceKind[]
}

// Одна группа товаров не может одновременно относиться к двум категориям:
// иначе снимок остатков нельзя разложить по товарам без двойного учёта.
export function moySkladSourceGroupConflicts(sources?: Partial<MoySkladSources>): MoySkladSourceGroupConflict[] {
  const byGroup = new Map<string, MoySkladSourceKind[]>()
  for (const kind of MOYSKLAD_SOURCE_KINDS) {
    for (const group of sources?.[kind]?.groups ?? []) {
      const kinds = byGroup.get(group.id) ?? []
      if (!kinds.includes(kind)) kinds.push(kind)
      byGroup.set(group.id, kinds)
    }
  }
  return [...byGroup].filter(([, kinds]) => kinds.length > 1).map(([groupId, kinds]) => ({ groupId, kinds }))
}

// Справочник МоегоСклада приходит плоскими строками с путём вида
// «Готовая продукция/Наборы дрипов/х16». Собираем из путей дерево, сохраняя
// исходный id у конечного узла. Промежуточные узлы без товара нужны только
// для группировки.
export function buildMoySkladDirectoryTree(entries: readonly MoySkladDirectoryEntry[]): MoySkladDirectoryNode[] {
  const roots: MoySkladDirectoryNode[] = []

  const insert = (nodes: MoySkladDirectoryNode[], segments: string[], entry: MoySkladDirectoryEntry, index: number, parentKey: string) => {
    const segment = segments[index]
    const key = parentKey ? `${parentKey}/${segment}` : segment
    let node = nodes.find((item) => item.key === key)
    if (!node) {
      node = { key, label: segment, path: key, children: [] }
      nodes.push(node)
    }
    if (index === segments.length - 1) {
      if (!node.id || node.id === entry.id) {
        node.id = entry.id
        node.path = entry.path.trim() || entry.name
      } else {
        // Два элемента с одинаковым путём не должны затирать друг друга.
        nodes.push({ key: `${key}#${entry.id}`, label: segment, path: entry.path.trim() || entry.name, id: entry.id, children: [] })
      }
      return
    }
    insert(node.children, segments, entry, index + 1, key)
  }

  for (const entry of entries) {
    const path = (entry.path || entry.name).trim()
    const segments = path.split('/').map((part) => part.trim()).filter(Boolean)
    insert(roots, segments.length ? segments : [entry.name || entry.id], entry, 0, '')
  }

  return roots
}
