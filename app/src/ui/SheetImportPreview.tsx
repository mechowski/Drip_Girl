import type { CsvImportChoice } from '@/domain/compositions'
import type { CompositionItem, ImportedComposition, MoySkladProduct } from '@/domain/types'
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

export function SheetImportPreview({ title, preview, products, saving, onSelect, onConfirm, onClose, csv }: {
  title: string
  preview: SheetImportPreviewData
  products: MoySkladProduct[]
  saving: boolean
  onSelect: (column: number, index: number, productId: string) => void
  onConfirm: () => void
  onClose: () => void
  csv?: {
    candidates: Record<number, ImportedComposition[]>
    choices: Record<number, CsvImportChoice>
    onChange: (column: number, choice: CsvImportChoice) => void
  }
}) {
  const drips = products.filter(row => row.active && row.categories.includes('drips'))
  const missingTarget = csv && Object.values(csv.choices).some(choice => choice.action === 'update' && !choice.targetId)
  return <Modal title={title} wide onClose={onClose}>
    <div className="grid gap-4">
      {preview.issues.length > 0 && <ul className="grid gap-2" role="alert">{preview.issues.map(({ message, row, column }, index) =>
        <li key={index}>{[column && `Колонка ${column}`, row && `строка ${row}`, message].filter(Boolean).join(' · ')}</li>)}</ul>}
      {preview.duplicateBarcodes.map(row => <p key={row.barcode}>Штрихкод {row.barcode} повторяется в колонках {row.columns.join(', ')}. Выпуски показаны отдельно.</p>)}
      {!preview.releases.length && <p>Составы для импорта не найдены.</p>}
      {preview.releases.map(release => {
        const choice = csv?.choices[release.column]
        const candidates = csv?.candidates[release.column] ?? []
        return <section key={release.column} className="grid gap-2 rounded-md border p-3">
          <h3 className="font-semibold">{release.name}</h3><p className="text-sm text-muted">Колонка {release.column}{release.barcode ? ` · ${release.barcode}` : ''} · {release.items.reduce((sum, item) => sum + item.quantityPerSet, 0)} дрипов</p>
          {csv && choice && <div className="grid gap-2">
            <Field label={`Действие для набора «${release.name}»`}><select className="field-control" disabled={saving} value={choice.action} onChange={event => {
              const action = event.target.value as CsvImportChoice['action']
              csv.onChange(release.column, action === 'update' ? { action, targetId: candidates.length === 1 ? candidates[0].id : '' } : { action })
            }}>
              <option value="add" disabled={candidates.length > 0}>Добавить</option>
              <option value="update" disabled={!candidates.length}>Обновить</option>
              <option value="skip">Пропустить</option>
            </select></Field>
            {choice.action === 'update' && candidates.length > 1 && <Field label="Набор для обновления" hint="Найдено несколько совпадений. Выберите нужный набор.">
              <select className="field-control" disabled={saving} value={choice.targetId} onChange={event => csv.onChange(release.column, { action: 'update', targetId: event.target.value })}>
                <option value="">Выберите набор</option>
                {candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · колонка {candidate.column} · {new Date(candidate.importedAt).toLocaleString('ru-RU')}</option>)}
              </select>
            </Field>}
          </div>}
          {release.items.map((item, index) => {
            const label = `${item.country} / ${item.coffeeName} · ${item.quantityPerSet} шт.`
            return csv && !drips.length ? <p key={item.id} className="text-sm">{label}</p> : <Field key={item.id} label={label}>
              <select className="field-control" disabled={saving || choice?.action === 'skip'} value={item.moySkladProductId ?? ''} onChange={event => onSelect(release.column, index, event.target.value)}>
                <option value="">Товар не привязан</option>{drips.map(row => <option key={row.id} value={row.id}>{row.name}{row.article ? ` · ${row.article}` : ''}</option>)}
              </select>
            </Field>
          })}
        </section>
      })}
      <div className="modal-actions">
        <Button variant="secondary" disabled={saving} onClick={onClose}>Отмена</Button>
        <Button disabled={saving || Boolean(preview.issues.length) || !preview.releases.length || Boolean(missingTarget)} onClick={onConfirm}>{saving ? 'Импортируем…' : 'Подтвердить импорт'}</Button>
      </div>
    </div>
  </Modal>
}
