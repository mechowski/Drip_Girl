import { useId, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { normalizeCoffeeName } from '@/domain/calculations'

export interface ComboboxOption {
  value: string
  label: string
  /** Дополнительный текст для поиска (дата обжарки, источник и т. п.). */
  search?: string
}

interface ComboboxProps {
  ariaLabel: string
  value: string
  options: ComboboxOption[]
  onChange: (value: string) => void
  placeholder?: string
  emptyText?: string
  disabled?: boolean
}

// Общее поле со списком и поиском: пользователь сразу печатает в поле, список
// раскрывается и фильтруется по названию и стране. Выбор — мышью, стрелками
// и Enter, закрытие — Escape без закрытия родительского окна, после выбора
// фокус возвращается в поле.
export function Combobox({ ariaLabel, value, options, onChange, placeholder = 'Название или страна', emptyText = 'Ничего не найдено. Уточните название или страну.', disabled = false }: ComboboxProps) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const blurTimer = useRef<number | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const selected = options.find((option) => option.value === value)
  const normalized = normalizeCoffeeName(query.trim())
  const filtered = normalized
    ? options.filter((option) => normalizeCoffeeName(`${option.label} ${option.search ?? ''}`).includes(normalized))
    : options
  const shown = open
  const activeOption = filtered[Math.min(active, Math.max(0, filtered.length - 1))]

  const choose = (option: ComboboxOption) => {
    onChange(option.value)
    setQuery('')
    setOpen(false)
    setActive(0)
    inputRef.current?.focus()
  }

  return <div className="product-selector combobox">
    <input
      ref={inputRef}
      className="field-control"
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={shown}
      aria-controls={shown ? listId : undefined}
      aria-activedescendant={shown && activeOption ? `${listId}-${activeOption.value}` : undefined}
      aria-label={ariaLabel}
      placeholder={placeholder}
      title={!shown && selected ? selected.label : undefined}
      disabled={disabled}
      value={shown ? query : selected?.label ?? ''}
      onChange={(event) => {
        setQuery(event.target.value)
        setOpen(true)
        setActive(0)
      }}
      onFocus={() => {
        window.clearTimeout(blurTimer.current)
        if (!disabled) { setOpen(true); setQuery(''); setActive(0) }
      }}
      onBlur={() => {
        // Откладываем закрытие, чтобы клик по пункту успел сработать.
        blurTimer.current = window.setTimeout(() => { setOpen(false); setQuery(''); setActive(0) }, 120)
      }}
      onClick={() => { if (!disabled) setOpen(true) }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          const next = shown && filtered.length ? (active + step + filtered.length) % filtered.length : 0
          setOpen(true)
          setActive(next)
          listRef.current?.children.item(next)?.scrollIntoView({ block: 'nearest' })
        } else if (event.key === 'Enter') {
          if (!shown) return
          event.preventDefault()
          if (activeOption) choose(activeOption)
        } else if (event.key === 'Escape') {
          if (!shown) return
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          setQuery('')
          setActive(0)
        }
      }}
    />
    <ChevronDown size={16} aria-hidden="true" className="product-selector-caret" />
    {shown && <ul ref={listRef} id={listId} role="listbox" aria-label={ariaLabel} className="product-selector-list">
      {filtered.map((option, index) => <li key={option.value} id={`${listId}-${option.value}`} role="option" aria-selected={option.value === value}
        className={index === active ? 'active' : ''}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => choose(option)}
        onMouseEnter={() => setActive(index)}>
        {option.label}
      </li>)}
      {!filtered.length && <li role="status" className="product-selector-empty">{emptyText}</li>}
    </ul>}
  </div>
}
