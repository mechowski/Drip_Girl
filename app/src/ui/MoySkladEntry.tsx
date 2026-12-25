import { moySkladAppliedQuantity, moySkladPostedQuantity } from '@/domain/moySkladPosting'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import type { ProductionEntry } from '@/domain/types'
import { refreshMoySklad, updateMoySkladEntry } from '@/persistence/actions'
import { useAdmin } from './AdminContext'
import { Button, Modal } from './components'
import { PostingCheckbox, PostingEditor, PostingLink, PostingQuantityButton } from './MoySkladPostingControls'

export function MoySkladEntry({ entry, onRefresh, onSave, compact = false }: {
  entry: ProductionEntry; onRefresh?: () => Promise<void>; onSave?: () => Promise<void>; compact?: boolean
}) {
  const { unlocked } = useAdmin()
  const [quantityDraft, setQuantityDraft] = useState<string>()
  const postedQuantity = moySkladPostedQuantity(entry)
  const [editLink, setEditLink] = useState(false)
  const href = entry.moySkladLink ?? ''
  const [link, setLink] = useState(href)
  const [busy, setBusy] = useState(false)
  const [showRefresh, setShowRefresh] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')

  async function save(posted: boolean | number, operationLink: string) {
    if (busy) return
    setBusy(true)
    try {
      const last = await updateMoySkladEntry(entry.id, posted, operationLink)
      if (last && !compact) { setRefreshError(''); setShowRefresh(true) }
      setEditLink(false)
      setQuantityDraft(undefined)
      await onSave?.()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Не удалось сохранить отметку')
    } finally { setBusy(false) }
  }

  async function refresh() {
    setRefreshing(true)
    setRefreshError('')
    try {
      if (onRefresh) await onRefresh()
      else await refreshMoySklad(true)
      setShowRefresh(false)
      toast.success('Остатки обновлены')
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : 'Не удалось обновить остатки')
    } finally { setRefreshing(false) }
  }

  return <div className={compact ? 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1' : 'grid gap-2'}>
    {unlocked && <PostingCheckbox checked={entry.quantity > 0 && postedQuantity === entry.quantity} disabled={busy}
      onChange={checked => void save(checked, href)} />}
    {!compact && unlocked && postedQuantity !== moySkladAppliedQuantity(entry) && <p className="text-sm text-muted">Отметка сразу меняет добавку Дриповщицы. Сверка со снимком произойдёт после его обновления.</p>}
    {unlocked && <div className={compact && quantityDraft !== undefined ? 'basis-full' : 'grid gap-2'}>
      {!compact && <p className="text-sm text-muted">Изготовлено: {entry.quantity} · проведено: {postedQuantity} · осталось: {entry.quantity - postedQuantity} шт.</p>}
      {quantityDraft === undefined
        ? <div><PostingQuantityButton onClick={() => setQuantityDraft(String(postedQuantity))} /></div>
        : <PostingEditor draft={quantityDraft} quantity={{ max: entry.quantity, unit: 'шт.' }} busy={busy} saveLabel="Сохранить количество"
          onChange={setQuantityDraft} onSave={() => void save(Number(quantityDraft), href)} onCancel={() => setQuantityDraft(undefined)} />}
    </div>}
    <PostingLink href={href} onEdit={unlocked && !editLink ? () => { setLink(href); setEditLink(true) } : undefined} />
    {unlocked && editLink && <PostingEditor draft={link} busy={busy} fullWidth buttonSave cancelDisabled={busy} saveLabel="Сохранить ссылку"
      onChange={setLink} onSave={() => void save(postedQuantity, link)} onCancel={() => setEditLink(false)} />}
    {showRefresh && createPortal(<Modal title="Обновите остатки" onClose={() => { if (!refreshing) setShowRefresh(false) }}>
      <div className="grid gap-4">
        <p>Свежий снимок применит отметки проведённых партий.</p>
        {refreshError && <p className="notice" role="alert">{refreshError}</p>}
        <Button disabled={refreshing} onClick={() => void refresh()}>{refreshing ? 'Обновляем…' : 'Обновить сток'}</Button>
      </div>
    </Modal>, document.body)}
  </div>
}
