import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import {
  buildMoySkladDirectoryTree,
  type MoySkladDirectoryEntry,
  type MoySkladDirectoryNode,
} from '@/domain/moySkladSources'
import type { MoySkladSource } from '@/domain/types'

interface MoySkladSourceTreeProps {
  title: string
  source: MoySkladSource
  groups: readonly MoySkladDirectoryEntry[]
  stores: readonly MoySkladDirectoryEntry[]
  disabled?: boolean
  onChange: (source: MoySkladSource) => void
}

const branchesInit = { stores: true, groups: true }

// Выпадающее дерево источников остатков для одной категории МоегоСклада.
// Внутри две ветки: плоский список складов и дерево групп товаров по путям.
// Выбор групп сохраняет флаг «включить подгруппы», как и прежние списки.
export function MoySkladSourceTree({ title, source, groups, stores, disabled = false, onChange }: MoySkladSourceTreeProps) {
  const [open, setOpen] = useState(false)
  const [branches, setBranches] = useState(branchesInit)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pointerDownRef = useRef(false)
  const panelId = useId()
  const tree = useMemo(() => buildMoySkladDirectoryTree(groups), [groups])
  const shown = open && !disabled

  useEffect(() => {
    if (!shown) return
    // Закрываем по клику снаружи, а не по pointerdown: иначе панель исчезает
    // до отпускания кнопки, макет под курсором сдвигается и кнопка не получает click.
    const closeOutside = (event: MouseEvent) => {
      const root = rootRef.current
      // composedPath, а не contains(event.target): React может перерисовать кликнутую
      // иконку внутри дерева и отсоединить её до того, как click дойдёт до document.
      if (root && !event.composedPath().includes(root)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    const markPointerDown = () => { pointerDownRef.current = true }
    const clearPointerDown = () => { pointerDownRef.current = false }
    document.addEventListener('pointerdown', markPointerDown, true)
    document.addEventListener('pointerup', clearPointerDown, true)
    document.addEventListener('pointercancel', clearPointerDown, true)
    document.addEventListener('keydown', clearPointerDown, true)
    document.addEventListener('click', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    window.addEventListener('blur', clearPointerDown)
    return () => {
      document.removeEventListener('pointerdown', markPointerDown, true)
      document.removeEventListener('pointerup', clearPointerDown, true)
      document.removeEventListener('pointercancel', clearPointerDown, true)
      document.removeEventListener('keydown', clearPointerDown, true)
      document.removeEventListener('click', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
      window.removeEventListener('blur', clearPointerDown)
    }
  }, [shown])

  function toggleCollapsed(key: string) {
    setCollapsed(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleStore(id: string, checked: boolean) {
    onChange({
      ...source,
      storeIds: checked
        ? source.storeIds.includes(id) ? source.storeIds : [...source.storeIds, id]
        : source.storeIds.filter(storeId => storeId !== id),
    })
  }

  function toggleGroup(id: string, checked: boolean) {
    onChange({
      ...source,
      groups: checked
        ? source.groups.some(group => group.id === id) ? source.groups : [...source.groups, { id, includeSubgroups: false }]
        : source.groups.filter(group => group.id !== id),
    })
  }

  function setIncludeSubgroups(id: string, includeSubgroups: boolean) {
    onChange({
      ...source,
      groups: source.groups.map(group => group.id === id ? { ...group, includeSubgroups } : group),
    })
  }

  function closeWhenFocusLeaves(event: FocusEvent<HTMLDivElement>) {
    // При нажатии указателем фокус уходит на внешнюю кнопку раньше её click.
    // Не закрываем панель в этот момент, чтобы клик по кнопке не потерялся.
    if (pointerDownRef.current) return
    const next = event.relatedTarget
    if (next instanceof Node && !event.currentTarget.contains(next)) setOpen(false)
  }

  const renderGroup = (node: MoySkladDirectoryNode): ReactNode => {
    const key = `group:${node.key}`
    const hasChildren = node.children.length > 0
    const expanded = !collapsed.has(key)
    const selected = node.id ? source.groups.find(group => group.id === node.id) : undefined
    const branchTitle = node.path === node.label ? `«${node.label}»` : `«${node.label}» (${node.path})`
    return <li key={node.key}>
      <div className="source-tree-row">
        {hasChildren ? <button type="button" className="source-tree-toggle" aria-expanded={expanded}
          aria-label={`${expanded ? 'Свернуть' : 'Развернуть'} ветку ${branchTitle}`} onClick={() => toggleCollapsed(key)}>
          {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
        </button> : <span className="source-tree-spacer" aria-hidden="true" />}
        {node.id ? <label className="source-tree-check">
          <input type="checkbox" checked={Boolean(selected)}
            aria-label={node.path || node.label}
            onChange={event => toggleGroup(node.id!, event.target.checked)} />
          <span title={node.path}>{node.label}</span>
        </label> : <span className="source-tree-folder" title={node.path}>{node.label}</span>}
      </div>
      {selected && <div className="source-tree-option">
        <label className="source-tree-check">
          <input type="checkbox" checked={selected.includeSubgroups}
            onChange={event => setIncludeSubgroups(node.id!, event.target.checked)} />
          <span>Включить подгруппы</span>
        </label>
      </div>}
      {hasChildren && expanded && <ul className="source-tree-list source-tree-children" role="group"
        aria-label={`Вложенные группы «${node.label}»`}>{node.children.map(renderGroup)}</ul>}
    </li>
  }

  return <div ref={rootRef} className="source-tree-select" onBlur={closeWhenFocusLeaves}>
    <button ref={triggerRef} type="button" className="source-tree-trigger" disabled={disabled}
      aria-label={`${title}: склады ${source.storeIds.length}, группы ${source.groups.length}. Выбрать источники`}
      aria-expanded={shown} aria-controls={shown ? panelId : undefined}
      onClick={() => { setOpen(value => !value); setBranches(branchesInit) }}>
      <span>Склады: {source.storeIds.length} · Группы: {source.groups.length}</span>
      <ChevronDown size={16} className="source-tree-caret" aria-hidden="true" />
    </button>
    {shown && <div id={panelId} className="source-tree-panel" role="group" aria-label={`Склады и группы товаров · ${title}`}>
      <div className="source-tree-branch">
        <button type="button" className="source-tree-branch-toggle" aria-expanded={branches.stores}
          onClick={() => setBranches(current => ({ ...current, stores: !current.stores }))}>
          <ChevronDown size={15} aria-hidden="true" />
          <span>Склады</span>
          <span className="source-tree-count">{source.storeIds.length}</span>
        </button>
        {branches.stores && (stores.length ? <ul className="source-tree-list" role="group" aria-label="Склады">
          {stores.map(store => <li key={store.id}>
            <label className="source-tree-check">
              <input type="checkbox" checked={source.storeIds.includes(store.id)}
                aria-label={store.path || store.name}
                onChange={event => toggleStore(store.id, event.target.checked)} />
              <span title={store.path}>{store.name}</span>
            </label>
          </li>)}
        </ul> : <p className="source-tree-empty">Складов нет</p>)}
      </div>
      <div className="source-tree-branch">
        <button type="button" className="source-tree-branch-toggle" aria-expanded={branches.groups}
          onClick={() => setBranches(current => ({ ...current, groups: !current.groups }))}>
          <ChevronDown size={15} aria-hidden="true" />
          <span>Группы товаров</span>
          <span className="source-tree-count">{source.groups.length}</span>
        </button>
        {branches.groups && (tree.length ? <ul className="source-tree-list" role="group" aria-label="Группы товаров">
          {tree.map(renderGroup)}
        </ul> : <p className="source-tree-empty">Групп нет</p>)}
      </div>
    </div>}
  </div>
}
