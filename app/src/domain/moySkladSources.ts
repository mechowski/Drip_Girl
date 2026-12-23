import type { MoySkladSource, MoySkladSourceKind, MoySkladSources } from './types'

export const MOYSKLAD_SOURCE_KINDS: readonly MoySkladSourceKind[] = ['drips', 'sets', 'smols']

export const MOYSKLAD_SOURCE_LABELS: Record<MoySkladSourceKind, string> = {
  drips: 'Дрипы',
  sets: 'Готовые наборы',
  smols: 'Смолы',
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

// Старые сохранения содержат только две категории. Дополняем их третьей,
// чтобы миграция и интерфейс работали с полным набором источников.
export function completeMoySkladSources(sources?: Partial<MoySkladSources>): MoySkladSources {
  return {
    drips: sources?.drips ?? emptyMoySkladSource(),
    sets: sources?.sets ?? emptyMoySkladSource(),
    smols: sources?.smols ?? emptyMoySkladSource(),
  }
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
