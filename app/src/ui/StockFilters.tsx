import { useId, useState, type ReactNode } from 'react'
import { Button } from './components'

export function StockFilters({ label, search, count, onReset, children }: {
  label: string
  search: ReactNode
  count: number
  onReset?: () => void
  children: ReactNode
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return <div className="filters stock-filters" role="group" aria-label={label}>
    {search}
    <Button className="filter-toggle" variant="secondary" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      Фильтры{count > 0 && ` · ${count}`}
    </Button>
    <div id={id} className={open ? 'stock-options expanded' : 'stock-options'}>
      {children}
      {onReset && <Button variant="ghost" className="reset-stock" onClick={onReset}>Сбросить фильтры</Button>}
    </div>
  </div>
}
