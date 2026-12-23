import type { ReactNode } from 'react'
import { QuickViewLink } from './QuickViewLink'

export function LotCard({ title, subtitle, lotId, openAriaLabel, children }: {
  title: string
  subtitle?: string
  lotId?: string
  openAriaLabel?: string
  children: ReactNode
}) {
  return <article className="lot-panel">
    <header className="lot-panel-header">
      <div>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {lotId && <QuickViewLink aria-label={openAriaLabel} to={`/today?production=1&lot=${encodeURIComponent(lotId)}`}>Открыть лот</QuickViewLink>}
    </header>
    {children}
  </article>
}
