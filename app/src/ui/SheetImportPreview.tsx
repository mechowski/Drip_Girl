import type { CompositionItem, MoySkladProduct } from '@/domain/types'
import { Field, Modal, Button } from './components'

export interface SheetImportRelease {
  column: number
  name: string
  barcode?: string
  items: CompositionItem[]
}

export interface SheetImportPreviewData {
  releases: SheetImportRelease[]
  issues: Array<{ column?: number; row?: number; message: string }>
  duplicateBarcodes: Array<{ barcode: string; columns: number[] }>
}

export function SheetImportPreview({ title, preview, products, saving, onSelect, onConfirm, onClose }: {
  title: string
  preview: SheetImportPreviewData
  products: MoySkladProduct[]
  saving: boolean
  onSelect: (column: number, index: number, productId: string) => void
  onConfirm: () => void
  onClose: () => void
}) {
  const drips = products.filter(row => row.active && row.categories.includes('drips'))
  return <Modal title={title} wide onClose={onClose}>
    <div className="grid gap-4">
      {preview.issues.length > 0 && <ul className="grid gap-2" role="alert">{preview.issues.map(({ message, row, column }, index) =>
        <li key={index}>{[column && `Колонка ${column}`, row && `строка ${row}`, message].filter(Boolean).join(' · ')}</li>)}</ul>}
      {preview.duplicateBarcodes.map(row => <p key={row.barcode}>Штрихкод {row.barcode} повторяется в колонках {row.columns.join(', ')}. Выпуски показаны отдельно.</p>)}
      {!preview.releases.length && <p>Составы для импорта не найдены.</p>}
      {preview.releases.map(release => <section key={release.column} className="grid gap-2 rounded-md border p-3">
        <h3>{release.name}</h3><p className="text-sm text-muted">Колонка {release.column}{release.barcode ? ` · ${release.barcode}` : ''} · {release.items.reduce((sum, item) => sum + item.quantityPerSet, 0)} дрипов</p>
        {release.items.map((item, index) => <Field key={item.id} label={`${item.country} / ${item.coffeeName} · ${item.quantityPerSet} шт.`}>
          <select className="field-control" disabled={saving} value={item.moySkladProductId ?? ''} onChange={event => onSelect(release.column, index, event.target.value)}>
            <option value="">Товар не привязан</option>{drips.map(row => <option key={row.id} value={row.id}>{row.name}{row.article ? ` · ${row.article}` : ''}</option>)}
          </select>
        </Field>)}
      </section>)}
      <div className="modal-actions">
        <Button variant="secondary" disabled={saving} onClick={onClose}>Отмена</Button>
        <Button disabled={saving || Boolean(preview.issues.length) || !preview.releases.length} onClick={onConfirm}>{saving ? 'Импортируем…' : 'Подтвердить импорт'}</Button>
      </div>
    </div>
  </Modal>
}
