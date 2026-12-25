import { Fragment, useId, type ReactNode } from 'react'
import type { CompositionGroupKey } from '@/domain/compositionGroups'

export interface AssemblyGroupSection<T> {
  kind: CompositionGroupKey
  label: string
  tasks: T[]
}

interface AssemblyGroupListProps<T> {
  groups: ReadonlyArray<AssemblyGroupSection<T>>
  cancelled?: ReadonlyArray<T>
  renderItem: (item: T) => ReactNode
  itemKey: (item: T) => string
  cancelledLabel?: string
}

// Общий список групп для «Заданий» и «Плана»: порядок групп и счётчики
// приходят из domain/assemblyGroups, отменённые идут отдельным блоком внизу
// и не попадают в счётчики активных групп.
export function AssemblyGroupList<T>({ groups, cancelled = [], renderItem, itemKey, cancelledLabel = 'Отменено' }: AssemblyGroupListProps<T>) {
  const baseId = useId()
  return <div className="grid gap-6">
    {groups.map((group) => {
      const headingId = `${baseId}-${group.kind}`
      return <section key={group.kind} aria-labelledby={headingId} className="grid gap-3">
        <h3 id={headingId} className="m-0 text-lg font-bold leading-tight tracking-tight">{group.label} · {group.tasks.length}</h3>
        <div className="grid gap-4">
          {group.tasks.map((item) => <Fragment key={itemKey(item)}>{renderItem(item)}</Fragment>)}
        </div>
      </section>
    })}
    {cancelled.length > 0 && <section aria-labelledby={`${baseId}-cancelled`} className="grid gap-3">
      <h3 id={`${baseId}-cancelled`} className="m-0 text-base font-semibold leading-tight text-muted">{cancelledLabel} · {cancelled.length}</h3>
      <div className="grid gap-4">
        {cancelled.map((item) => <Fragment key={itemKey(item)}>{renderItem(item)}</Fragment>)}
      </div>
    </section>}
  </div>
}
