import { useId, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { catalogOptions, productOptionLabel, type CatalogCategory } from '@/domain/catalog'
import type { MoySkladProduct } from '@/domain/types'
import { Field } from './components'

interface ProductSelectorProps {
  label: string
  products: MoySkladProduct[]
  category: CatalogCategory
  value?: string
  onChange: (product: MoySkladProduct | undefined) => void
  excluded?: readonly string[]
  loading?: boolean
  error?: string
  hint?: string
  disabled?: boolean
  allowClear?: boolean
}

// Единый поисковый селектор товара МоегоСклада. Фильтрует уже загруженный полный
// словарь синхронно, поэтому последний введённый символ всегда определяет список.
export function ProductSelector({ label, products, category, value, onChange, excluded = [], loading = false, error, hint, disabled = false, allowClear = false }: ProductSelectorProps) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const blurTimer = useRef<number | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const selected = products.find((product) => product.id === value)
  const options = catalogOptions(products, category, query, excluded, value)
  const shown = open || query !== ''

  const choose = (product: MoySkladProduct) => {
    onChange(product)
    setQuery('')
    setOpen(false)
    setActive(0)
    inputRef.current?.focus()
  }

  return <Field label={label} hint={hint}>
    <div className="product-selector">
      <input
        ref={inputRef}
        className="field-control"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown && !loading && !error}
        aria-controls={shown && !loading && !error ? listId : undefined}
        aria-activedescendant={shown && !loading && !error && options[active] ? `${listId}-${options[active].id}` : undefined}
        aria-label={`${label}, поиск`}
        placeholder="Название или артикул"
        title={!shown && selected ? productOptionLabel(selected) : undefined}
        disabled={disabled || loading}
        value={shown ? query : selected ? productOptionLabel(selected) : ''}
        onChange={(event) => {
          // Каждый ввод пересчитывает список синхронно: побеждает последний ввод.
          setQuery(event.target.value)
          setOpen(true)
          setActive(0)
        }}
        onFocus={() => {
          window.clearTimeout(blurTimer.current)
          if (!loading && !error) setOpen(true)
        }}
        onBlur={() => {
          // Откладываем закрытие, чтобы клик по пункту успел сработать.
          blurTimer.current = window.setTimeout(() => { setOpen(false); setQuery(''); setActive(0) }, 120)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const step = event.key === 'ArrowDown' ? 1 : -1
            const next = shown && options.length ? (active + step + options.length) % options.length : 0
            setOpen(true)
            setActive(next)
            listRef.current?.children.item(next)?.scrollIntoView({ block: 'nearest' })
          } else if (event.key === 'Enter' && shown && options[active]) {
            event.preventDefault()
            choose(options[active])
          } else if (event.key === 'Escape' && shown) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
            setQuery('')
          }
        }}
      />
      {(!selected || shown || !allowClear) && <ChevronDown size={16} aria-hidden="true" className="product-selector-caret" />}
      {selected && !shown && allowClear && !disabled && <button type="button" className="product-selector-clear" aria-label={`Снять выбор: ${productOptionLabel(selected)}`} onClick={() => onChange(undefined)}><X size={15} /></button>}
      {loading && <p className="text-xs text-muted" role="status">Загружаем словарь товаров…</p>}
      {!loading && error && <p className="text-xs text-danger" role="alert">{error}</p>}
      {!loading && !error && shown && <ul ref={listRef} id={listId} role="listbox" aria-label={label} className="product-selector-list">
        {options.map((product, index) => <li key={product.id} id={`${listId}-${product.id}`} role="option" aria-selected={product.id === value}
          className={index === active ? 'active' : ''}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(product)}
          onMouseEnter={() => setActive(index)}>
          {productOptionLabel(product)}{!product.active ? ' · снят с продажи' : ''}
        </li>)}
        {!options.length && <li role="status" className="product-selector-empty">Ничего не найдено. Уточните название или артикул.</li>}
      </ul>}
    </div>
  </Field>
}
