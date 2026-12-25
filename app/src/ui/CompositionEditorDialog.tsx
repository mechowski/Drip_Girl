import { useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { AppData } from '@/hooks/useAppData'
import { addManualComposition, updateImportedComposition, updateManualComposition } from '@/persistence/actions'
import { uid } from '@/domain/calculations'
import {
  canEditCompositionItemFormat, compositionItemFormatIds, compositionKindLabel,
  hasVariableCompositionItems, MANUAL_COMPOSITION_KINDS,
} from '@/domain/compositions'
import { moySkladItemCategory } from '@/domain/moySkladMatching'
import type { CompositionItem, FormatId, ImportedComposition, ManualComposition } from '@/domain/types'
import { useAdmin } from '@/ui/AdminContext'
import { ProductSelector } from '@/ui/ProductSelector'
import { Button, Field, Input, Modal } from '@/ui/components'

export type EditableComposition = ManualComposition | ImportedComposition

const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback

function newItems(kind: ManualComposition['kind']): CompositionItem[] {
  const length = kind === 'subscription' ? 6 : kind === 'smolAssorti6' ? 2 : 1
  const quantity = kind === 'subscription' ? 5 : kind === 'smolAssorti6' ? 3 : kind === 'limit' ? 1 : 6
  const formatId = compositionItemFormatIds(kind)[0] ?? 'drip'
  return Array.from({ length }, () => ({
    id: uid(), country: '', coffeeName: '', formatId, quantityPerSet: quantity,
  }))
}

function extraItem(kind: ManualComposition['kind'], previous?: CompositionItem): CompositionItem {
  return {
    id: uid(), country: '', coffeeName: '',
    formatId: kind === 'smolAssorti6' ? previous?.formatId ?? 'smol30' : 'drip',
    quantityPerSet: 1,
  }
}

const manualHelp: Record<ManualComposition['kind'], string> = {
  x6: 'Шесть обычных дрипов одного лота.',
  mega6: 'Шесть пакетов Мега одного лота.',
  subscription: 'Шесть разных лотов по пять обычных дрипов.',
  limit: 'Выберите позиции и количество.',
  smol6: 'Шесть пакетов СМОЛ одного лота по 30 или 60 г.',
  smolAssorti6: 'Выберите несколько позиций СМОЛ на шесть пакетов в сумме.',
}

// Создание и редактирование состава в диалоге. Открывается из карточки
// состава или кнопкой «Новый состав»; отдельной вкладки «Редактор» больше нет.
export function CompositionEditorDialog({ composition, data, onClose }: {
  composition?: EditableComposition
  data: AppData
  onClose: (saved?: boolean) => void
}) {
  const { unlocked } = useAdmin()
  const catalog = data.settings.moySkladCatalog
  const [productId, setProductId] = useState<string>()
  const imported = composition && 'sheetConnectionId' in composition ? composition : undefined
  const [kind, setKind] = useState<ManualComposition['kind']>(composition && !('sheetConnectionId' in composition) ? composition.kind : 'x6')
  const [items, setItems] = useState(() => composition?.items ?? newItems('x6'))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const variableItems = !imported && hasVariableCompositionItems(kind)
  const formatEditable = !imported && canEditCompositionItemFormat(kind)
  const allowedFormatIds: readonly FormatId[] = imported ? ['drip', 'mega'] : compositionItemFormatIds(kind)
  const totalQuantity = items.reduce((sum, item) => sum + (Number.isInteger(item.quantityPerSet) && item.quantityPerSet > 0 ? item.quantityPerSet : 0), 0)
  const totalMatchesKind = imported || kind !== 'smolAssorti6' || (items.length > 0 && totalQuantity === 6)

  const products = catalog?.products ?? []
  const requiresProducts = !composition
  const productMatchesFormat = (productId: string | undefined, formatId: FormatId) => Boolean(productId
    && products.some((product) => product.id === productId && product.categories.includes(moySkladItemCategory(formatId, products))))
  // Новый ручной состав сохраняется только с товаром МС у каждой позиции.
  // Импортированный или ранее сохранённый неполный состав сохранить можно.
  const itemsValid = items.length > 0 && items.every((item) => allowedFormatIds.includes(item.formatId)
    && Number.isSafeInteger(item.quantityPerSet) && item.quantityPerSet > 0
    && (!requiresProducts || Boolean(item.moySkladProductId)))
  const canSaveItems = totalMatchesKind && itemsValid

  function updateItem(id: string, patch: Partial<CompositionItem>) {
    setItems((entries) => entries.map((item) => item.id === id ? { ...item, ...patch } : item))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!unlocked || saving || !canSaveItems) return
    if (!imported && !composition && !productId) return
    setSaving(true)
    setError('')
    try {
      if (imported) await updateImportedComposition(imported.id, items)
      else if (composition) await updateManualComposition(composition.id, kind, items)
      else await addManualComposition(kind, items, productId!)
      toast.success('Состав сохранён')
      onClose(true)
    } catch (cause) {
      setError(errorMessage(cause, 'Не удалось сохранить состав'))
    } finally {
      setSaving(false)
    }
  }

  return <Modal title={composition ? 'Редактирование состава' : 'Новый ручной состав'} onClose={() => { if (!saving) onClose() }} wide>
    <form onSubmit={submit} className="grid gap-4">
      <div className="form-grid">
        {imported ? <Field label="Тип"><Input readOnly value={compositionKindLabel(imported.kind, data.settings)} /></Field> : <Field label="Тип"><select className="field-control" value={kind} onChange={(event) => {
          const next = event.target.value as ManualComposition['kind']
          setKind(next)
          setItems(newItems(next))
        }}>{MANUAL_COMPOSITION_KINDS.map((value) => <option key={value} value={value}>{compositionKindLabel(value, data.settings)}</option>)}</select></Field>}
      </div>
      {!imported && <p className="text-sm text-muted">{manualHelp[kind]}</p>}
      {!composition && catalog && <ProductSelector label="Готовый набор в МоёмСкладе" products={catalog.products}
        category="sets" value={productId} onChange={(product) => setProductId(product?.id)} allowClear disabled={saving} />}
      {!composition && !catalog &&
        <p className="text-sm text-muted">Словарь наборов не загружен. Обновите его в админке МоегоСклада.</p>}
      {imported && <p className="text-sm text-muted">Изменения сохранятся в Дриповщице при обновлении таблицы.</p>}
      <div className="grid gap-3">{items.map((item, index) => {
        const formatCategory = moySkladItemCategory(item.formatId, products)
        return <div key={item.id}>
          <div className="manual-item">
            <div className="manual-item-stock grid min-w-0 gap-2">
              <ProductSelector label={`Товар Моего склада для позиции ${index + 1}`} category={formatCategory} products={products}
                value={item.moySkladProductId} disabled={saving || !catalog}
                onChange={(product) => {
                  if (!product) return
                  updateItem(item.id, { moySkladProductId: product.id, country: 'МойСклад', coffeeName: product.name })
                }} />
            </div>
            <select aria-label={`Формат состава ${index + 1}`} className="field-control" disabled={!formatEditable} value={item.formatId} onChange={(event) => {
              const formatId = event.target.value as FormatId
              updateItem(item.id, productMatchesFormat(item.moySkladProductId, formatId)
                ? { formatId }
                : { formatId, moySkladProductId: undefined, country: '', coffeeName: '' })
            }}>
              {data.settings.formats.filter((entry) => allowedFormatIds.includes(entry.id) || entry.id === item.formatId).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
            <Input aria-label={`Пакетов в наборе ${index + 1}`} type="number" min="1" step="1" required disabled={!variableItems} value={item.quantityPerSet || ''} onChange={(event) => updateItem(item.id, { quantityPerSet: Number(event.target.value) })} />
            {variableItems && <button type="button" className="icon-button" aria-label={`Удалить позицию ${index + 1}`} onClick={() => setItems(items.filter((entry) => entry.id !== item.id))}><Trash2 size={17} /></button>}
          </div>
        </div>
      })}</div>
      {variableItems && <Button type="button" variant="ghost" onClick={() => setItems([...items, extraItem(kind, items.at(-1))])}><Plus size={16} />Добавить позицию</Button>}
      {!imported && kind === 'smolAssorti6' && <p className={`text-sm ${totalMatchesKind ? 'text-muted' : 'text-danger'}`} role="status" aria-live="polite">В наборе {totalQuantity} из 6 пакетов{totalMatchesKind ? '' : ' — измените количество в позициях, чтобы получилось 6'}</p>}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      <Button disabled={saving || !canSaveItems || (!imported && !composition && !productId)}>{saving ? 'Сохранение…' : 'Сохранить состав'}</Button>
    </form>
  </Modal>
}
