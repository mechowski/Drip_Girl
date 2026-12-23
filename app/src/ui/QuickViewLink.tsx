import { useContext, type ComponentProps } from 'react'
import { Link, useLocation } from 'react-router'
import { QuickViewContext, type QuickView } from './QuickViewContext'

function getQuickView(to: string): QuickView | undefined {
  const base = new URL(to, 'https://local.invalid')
  const params = base.searchParams
  const productionPath = base.pathname === '/today' && params.get('production') === '1'
  // Старые адреса разбираем до редиректа, чтобы обычный клик тоже открывал окно поверх страницы.
  const legacyPath = base.pathname === '/' || base.pathname === '/production'
  if ((productionPath || legacyPath) && params.get('task')) {
    return { kind: 'production', id: params.get('task')!, mode: params.get('action') === 'produce' ? 'release' : 'details' }
  }
  if (base.pathname === '/assembly') {
    const match = /^#(task|plan)-(.+)$/.exec(base.hash)
    if (match) return { kind: match[1] === 'task' ? 'assembly' : 'plan', id: decodeURIComponent(match[2]) }
  }
  if ((productionPath || legacyPath) && params.has('new')) return { kind: 'new-lot', id: 'new' }
  if ((productionPath || legacyPath) && params.get('lot')) return { kind: 'lot', id: params.get('lot')! }
  if (base.pathname === '/compositions' && params.get('composition')) return { kind: 'composition', id: params.get('composition')! }
}

export function QuickViewLink({ to, onClick, ...props }: Omit<ComponentProps<typeof Link>, 'to'> & { to: string }) {
  const open = useContext(QuickViewContext)
  const location = useLocation()
  // В открытом окне производства вложенные параметры (task, action=produce, lot,
  // new) сами открывают диалог поверх окна, поэтому клик должен менять адрес.
  const inProductionWindow = location.pathname === '/today' && new URLSearchParams(location.search).get('production') === '1'
  const view = getQuickView(to)
  return <Link {...props} to={to} onClick={(event) => {
    onClick?.(event)
    if (!open || !view || inProductionWindow || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || props.target) return
    event.preventDefault()
    open(view, event.currentTarget)
  }} />
}
