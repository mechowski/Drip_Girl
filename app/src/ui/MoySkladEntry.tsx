import { moySkladAppliedQuantity, moySkladPostedQuantity } from '@/domain/moySkladPosting'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import type { ProductionEntry } from '@/domain/types'
import { refreshMoySklad, updateMoySkladEntry } from '@/persistence/actions'
import { useAdmin } from './AdminContext'
import { Button, Field, Input, Modal } from './components'

export function MoySkladEntry({ entry, onRefresh, onSave, compact = false }: {
  entry: ProductionEntry; onRefresh?: () => Promise<void>; onSave?: () => Promise<void>; compact?: boolean
}) {
  const { unlocked } = useAdmin()
  const [quantityDraft, setQuantityDraft] = useState<string>()
  const postedQuantity = moySkladPostedQuantity(entry)
  const [editLink, setEditLink] = useState(false)
  const [link, setLink] = useState(entry.moySkladLink ?? '')
  const [busy, setBusy] = useState(false)
  const [showRefresh, setShowRefresh] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')

  async function save(posted: boolean | number, href: string) {
    if (busy) return
    setBusy(true)
    try {
      const last = await updateMoySkladEntry(entry.id, posted, href)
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
    {unlocked && <label className="check-filter min-h-9">
      <input type="checkbox" checked={entry.quantity > 0 && postedQuantity === entry.quantity} disabled={busy}
        onChange={(event) => void save(event.target.checked, entry.moySkladLink ?? '')} />
      Проведено в МС
    </label>}
    {!compact && unlocked && postedQuantity !== moySkladAppliedQuantity(entry) && <p className="text-sm text-muted">Отметка применится после обновления стока.</p>}
    {unlocked && <div className={compact && quantityDraft !== undefined ? 'basis-full' : 'grid gap-2'}>
      {!compact && <p className="text-sm text-muted">Изготовлено: {entry.quantity} · проведено: {postedQuantity} · осталось: {entry.quantity - postedQuantity} шт.</p>}
      {quantityDraft === undefined ? <div><Button variant="ghost" size="sm" onClick={() => setQuantityDraft(String(postedQuantity))}>Указать проведённое количество</Button></div>
        : <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void save(Number(quantityDraft), entry.moySkladLink ?? '') }}>
          <Field label="Проведено, шт."><Input required type="number" min={0} max={entry.quantity} step={1} value={quantityDraft}
            onChange={event => setQuantityDraft(event.target.value)} /></Field>
          <div className="flex gap-2"><Button disabled={busy}>Сохранить количество</Button>
            <Button type="button" variant="ghost" onClick={() => setQuantityDraft(undefined)}>Отмена</Button></div>
        </form>}
    </div>}
    {entry.moySkladLink && <a className="text-sm underline" href={entry.moySkladLink} target="_blank" rel="noreferrer">Техоперация в МоемСкладе</a>}
    {unlocked && (editLink ? <div className="grid basis-full gap-2">
      <Field label="Ссылка на техоперацию"><Input type="url" value={link} onChange={(event) => setLink(event.target.value)} /></Field>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void save(postedQuantity, link)}>Сохранить ссылку</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setEditLink(false)}>Отмена</Button>
      </div>
    </div> : <div><Button type="button" variant="ghost" size="sm" onClick={() => { setLink(entry.moySkladLink ?? ''); setEditLink(true) }}>
      {entry.moySkladLink ? 'Изменить ссылку' : 'Добавить ссылку на техоперацию'}
    </Button></div>)}
    {showRefresh && createPortal(<Modal title="Обновите остатки" onClose={() => { if (!refreshing) setShowRefresh(false) }}>
      <div className="grid gap-4">
        <p>Свежий снимок применит отметки проведённых партий.</p>
        {refreshError && <p className="notice" role="alert">{refreshError}</p>}
        <Button disabled={refreshing} onClick={() => void refresh()}>{refreshing ? 'Обновляем…' : 'Обновить сток'}</Button>
      </div>
    </Modal>, document.body)}
  </div>
}
