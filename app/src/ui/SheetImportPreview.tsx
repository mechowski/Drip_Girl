import { displayLot } from '@/ui/lotLabel'
import { productOptionLabel } from '@/domain/catalog'
import { moySkladItemCategory } from '@/domain/moySkladMatching'
import type { CsvImportChoice } from '@/domain/compositions'
import type { CompositionItem, ImportedComposition, MoySkladProduct } from '@/domain/types'
import { Field, Modal, Button } from './components'
import { ProductSelector } from './ProductSelector'

export interface SheetImportRelease {
  column: number
  name: string
  barcode?: string
  items: CompositionItem[]
  // Текущая или автоподобранная привязка готового набора и кандидаты для выбора.
  moySkladProductId?: string
  setCandidates?: MoySkladProduct[]
  // Кандидаты по id позиции: показываем их администратору вместо общего списка дрипов.
  itemCandidates?: Record<string, MoySkladProduct[]>
}

export interface SheetImportPreviewData {
  releases: SheetImportRelease[]
  issues: Array<{ column?: number; row?: number; message: string }>
  duplicateBarcodes: Array<{ barcode: string; columns: number[] }>
}

function matchStatus(selected: string | undefined, candidates: MoySkladProduct[]): string {
  if (selected) return 'Товар подобран'
  if (candidates.length > 1) return 'Найдено несколько — выберите'
  if (!candidates.length) return 'В МоёмСкладе не найдено'
  return 'Товар не выбран — выберите найденный'
}

function CandidateChoices({ label, candidates, onChoose }: {
  label: string
  candidates: MoySkladProduct[]
  onChoose: (productId: string) => void
}) {
  if (!candidates.length) return null
  return <div role="group" aria-label={label} className="flex flex-wrap gap-2">
    {candidates.map((candidate) => <Button key={candidate.id} type="button" size="sm" variant="secondary"
      onClick={() => onChoose(candidate.id)}>{productOptionLabel(candidate)}</Button>)}
  </div>
}

export function SheetImportPreview({ title, preview, products, saving, onSelect, onSelectSet, onConfirm, onClose, csv }: {
  title: string
  preview: SheetImportPreviewData
  products: MoySkladProduct[]
  saving: boolean
  onSelect: (column: number, index: number, productId: string) => void
  onSelectSet: (column: number, productId: string) => void
  onConfirm: () => void
  onClose: () => void
  csv?: {
    candidates: Record<number, ImportedComposition[]>
    choices: Record<number, CsvImportChoice>
    onChange: (column: number, choice: CsvImportChoice) => void
  }
}) {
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
        const disabled = saving || choice?.action === 'skip'
        const setCandidates = release.setCandidates ?? []
        return <section key={release.column} className="grid gap-3 rounded-md border p-3">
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
          <div className="grid gap-2">
            <p role="status" className={`text-sm ${release.moySkladProductId ? 'text-muted' : 'text-danger'}`}>{matchStatus(release.moySkladProductId, setCandidates)}</p>
            <ProductSelector label="Готовый набор в МоёмСкладе" category="sets" products={products}
              value={release.moySkladProductId} disabled={disabled}
              onChange={(product) => onSelectSet(release.column, product?.id ?? '')} />
            {!release.moySkladProductId && <CandidateChoices label={`Кандидаты готового набора для «${release.name}»`}
              candidates={setCandidates} onChoose={(productId) => onSelectSet(release.column, productId)} />}
          </div>
          <div className="grid gap-3">
            {release.items.map((item, index) => {
              const candidates = release.itemCandidates?.[item.id] ?? []
              const label = `${displayLot(item.country, item.coffeeName)} · ${item.quantityPerSet} шт.`
              return <div key={item.id} className="grid gap-2">
                <p className="font-medium">{label}</p>
                <p role="status" className={`text-sm ${item.moySkladProductId ? 'text-muted' : 'text-danger'}`}>{matchStatus(item.moySkladProductId, candidates)}</p>
                <ProductSelector label={`Товар Моего склада: ${item.coffeeName}`} category={moySkladItemCategory(item.formatId, products)} products={products}
                  value={item.moySkladProductId} disabled={disabled}
                  onChange={(product) => onSelect(release.column, index, product?.id ?? '')} />
                {!item.moySkladProductId && <CandidateChoices label={`Кандидаты товара для «${item.coffeeName}»`}
                  candidates={candidates} onChoose={(productId) => onSelect(release.column, index, productId)} />}
              </div>
            })}
          </div>
        </section>
      })}
      <div className="modal-actions">
        <Button variant="secondary" disabled={saving} onClick={onClose}>Отмена</Button>
        <Button disabled={saving || Boolean(preview.issues.length) || !preview.releases.length || Boolean(missingTarget)} onClick={onConfirm}>{saving ? 'Импортируем…' : 'Подтвердить импорт'}</Button>
      </div>
    </div>
  </Modal>
}
