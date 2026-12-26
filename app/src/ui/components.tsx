import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ChevronDown, PackageOpen, X } from 'lucide-react'

export function Button({ children, variant = 'primary', size = 'md', className = '', ...props }: ComponentPropsWithRef<'button'> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' }) {
  return <button className={`button button-${variant} button-${size} ${className}`} {...props}>{children}</button>
}

export function Input({ autoFocus, ...props }: ComponentPropsWithRef<'input'>) {
  return <input className="field-control" data-autofocus={autoFocus || undefined} {...props} />
}

export function Textarea({ autoFocus, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className="field-control min-h-20 resize-y" data-autofocus={autoFocus || undefined} {...props} />
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-sm font-medium"><span>{label}</span>{children}{hint && <span className="text-xs font-normal text-muted">{hint}</span>}{error && <span role="alert" className="text-sm text-danger">{error}</span>}</label>
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'accent' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`surface ${className}`}>{children}</div>
}

// Горизонтальный ряд вкладок: на узком экране он прокручивается, а активная
// вкладка после переключения или перехода по адресу подкручивается в видимую зону.
export function Tabs({ label, children, className = '', as: Tag = 'div' }: { label: string; children: ReactNode; className?: string; as?: 'div' | 'nav' }) {
  const ref = useRef<HTMLElement | null>(null)
  const [options, setOptions] = useState<string[]>([])
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () => {
      const labels = node.scrollWidth > (node.parentElement?.clientWidth ?? node.clientWidth) + 1
        ? Array.from(node.querySelectorAll('button'), button => button.innerText) : []
      setOptions(prev => prev.join('|') === labels.join('|') ? prev : labels)
    }
    const observer = new ResizeObserver(measure)
    if (node.parentElement) observer.observe(node.parentElement)
    observer.observe(node)
    for (const child of node.children) observer.observe(child)
    measure()
    return () => observer.disconnect()
  }, [children])
  function choose(index: number) {
    const tab = ref.current?.querySelectorAll('button')[index]
    tab?.focus()
    tab?.click()
  }
  useEffect(() => {
    const container = ref.current
    if (!container) return
    const active = container.querySelector<HTMLElement>('button[aria-pressed="true"], button.active, button[aria-selected="true"]')
    if (!active) return
    const left = active.offsetLeft - (container.clientWidth - active.offsetWidth) / 2
    const target = Math.max(0, Math.min(left, container.scrollWidth - container.clientWidth))
    if (Math.abs(container.scrollLeft - target) < 1) return
    container.scrollTo({ left: target, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  })
  return <div className={`tab-strip ${className}`}>
    <Tag ref={(node) => { ref.current = node }} className="tabs" role="group" aria-label={label}>{children}</Tag>
    {options.length > 0 && <label className="tab-picker">
      <ChevronDown size={18} aria-hidden="true" />
      <select aria-label={`Все вкладки · ${label}`} value="" onChange={event => choose(Number(event.target.value))}>
        <option value="" disabled>{label}</option>
        {options.map((name, index) => <option key={index} value={index}>{name}</option>)}
      </select>
    </label>}
  </div>
}

export function Empty({ title, text, action, headingLevel = 3 }: { title: string; text: string; action?: ReactNode; headingLevel?: 2 | 3 }) {
  return <div className="empty-state"><div className="empty-mark" aria-hidden="true"><PackageOpen size={22} strokeWidth={1.5} absoluteStrokeWidth /></div>{headingLevel === 2 ? <h2>{title}</h2> : <h3>{title}</h3>}<p>{text}</p>{action}</div>
}

const modalLayers = new Set<HTMLElement>()
const maskedModalBackground = new Set<HTMLElement>()
let modalObserver: MutationObserver | undefined

function activeModal() {
  return Array.from(document.querySelectorAll<HTMLElement>('.modal')).filter(element => modalLayers.has(element)).at(-1)
}

function syncModalBackground() {
  const mask = new Set<HTMLElement>()
  for (let branch = activeModal()?.parentElement; branch && branch !== document.body; branch = branch.parentElement) {
    for (const sibling of branch.parentElement?.children ?? []) {
      if (sibling instanceof HTMLElement && sibling !== branch && !sibling.hasAttribute('data-modal-announcements')) mask.add(sibling)
    }
  }
  for (const element of maskedModalBackground) {
    if (mask.has(element)) continue
    element.inert = false
    maskedModalBackground.delete(element)
  }
  for (const element of mask) {
    if (element.inert) continue
    element.inert = true
    maskedModalBackground.add(element)
  }
}

export function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const dialog = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    const previous = document.activeElement
    modalLayers.add(element)
    syncModalBackground()
    if (activeModal() === element && !element.contains(previous)) {
      const initialControl = element.querySelector<HTMLElement>('[data-autofocus]:not(:disabled)') ?? element
      initialControl.focus()
    }
    if (!modalObserver) {
      modalObserver = new MutationObserver(syncModalBackground)
      modalObserver.observe(document.body, { childList: true, subtree: true })
    }
    return () => {
      modalLayers.delete(element)
      syncModalBackground()
      if (!modalLayers.size) {
        modalObserver?.disconnect()
        modalObserver = undefined
      }
      requestAnimationFrame(() => {
        if (modalLayers.has(element)) return
        const top = activeModal()
        if (top?.contains(document.activeElement)) return
        if (previous instanceof HTMLElement && previous.isConnected && !previous.closest('[inert]') && (!top || top.contains(previous))) {
          previous.focus()
        } else if (document.activeElement === document.body || top) {
          (top ?? document.getElementById('main-content'))?.focus()
        }
      })
    }
  }, [])
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const element = dialog.current
      if (!element || activeModal() !== element) return
      if (event.key === 'Escape') onClose()
      if (event.key !== 'Tab') return
      const controls = Array.from(element.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], details > summary:first-child, [tabindex="0"]',
      )).filter((control) => control.tabIndex >= 0 && control.getClientRects().length)
      const active = document.activeElement
      const first = controls[0]
      const last = controls.at(-1)
      if (!controls.includes(active as HTMLElement) || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault()
        const next = event.shiftKey ? last : first
        next?.focus()
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  return <AnimatePresence><motion.div className="modal-backdrop" initial={reduceMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={reduceMotion ? undefined : { opacity: 0 }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><motion.section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={`modal ${wide ? 'modal-wide' : ''}`} initial={reduceMotion ? false : { opacity: 0, scale: 0.96, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={reduceMotion ? undefined : { opacity: 0, scale: 0.98 }} transition={reduceMotion ? { duration: 0 } : { duration: 0.18 }}><header className="modal-header"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="Закрыть"><X size={20} /></button></header><div className="modal-body">{children}</div></motion.section></motion.div></AnimatePresence>
}

export function PageHeader({ title, description, action }: { title: string; description: ReactNode; action?: ReactNode }) {
  return <div className="page-header"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</div>
}

export function Loading() {
  return <div className="grid gap-4" aria-label="Загрузка"><div className="skeleton h-24" /><div className="skeleton h-56" /></div>
}
