import type { ReactNode } from 'react'
import { QuickViewLink } from './QuickViewLink'

export function LotCard({ title, subtitle, lotId, openAriaLabel, meta, children }: {
  title: string
  subtitle?: string
  lotId?: string
  openAriaLabel?: string
  meta?: ReactNode
  children: ReactNode
}) {
  return <article className="lot-panel">
    <header className="lot-panel-header">
      <div>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
        {meta && <div className="lot-panel-meta">{meta}</div>}
      </div>
      {lotId && <QuickViewLink aria-label={openAriaLabel} to={`/today?production=1&lot=${encodeURIComponent(lotId)}`}>Открыть лот</QuickViewLink>}
    </header>
    {children}
  </article>
}
