import { PriorityField } from '@/ui/PriorityField'
import { displayLot } from '@/ui/lotLabel'
import { LotHistory } from '@/ui/LotHistory'
import { useId, useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { useAppData } from '@/hooks/useAppData'
import { createLot, deleteLot, updateLot } from '@/persistence/actions'
import { serverMode } from '@/persistence/remote'
import { formatDateRu, isIsoDate } from '@/domain/dateFormat'
import { hasLotCatalog } from '@/domain/moySkladSources'
import { distributeAllocationWeights, formatNumber, lotHasProductionActivity, matchesTaskAllocation, plannedOutput, purposesForFormat, validateAllocations } from '@/domain/calculations'
import type { CoffeeLot, FormatId } from '@/domain/types'
import { useAdmin } from '@/ui/AdminContext'
import { purposeName } from '@/domain/purposes'
import { ProductSelector } from '@/ui/ProductSelector'
import { DateField } from '@/ui/DateField'
import { Badge, Button, Field, Input, Modal, Textarea } from '@/ui/components'
import { QuickViewLink } from '@/ui/QuickViewLink'

interface AllocationDraft {
  formatId: FormatId
  purpose: string
  weightKg: string
  degassingDays: string
  comment: string
  manualWeight?: string
}

const blankAllocation = (weightKg = '12.5'): AllocationDraft => ({ formatId: 'drip', purpose: 'x16', weightKg, degassingDays: '', comment: '' })
const blankForm = () => ({ country: '', name: '', moySkladProductId: '', roastDate: format(new Date(), 'yyyy-MM-dd'), weightKg: '12.5', degassingDays: 3, responsibleId: '', comment: '' })
const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback

function rebalance(weight: string, items: AllocationDraft[]) {
  const amounts = distributeAllocationWeights(weight, items.map((item) => item.manualWeight))
  return items.map((item, index) => ({ ...item, weightKg: amounts[index], manualWeight: items.length > 1 ? item.manualWeight : undefined }))
}

function formFromLot(lot: CoffeeLot) {
  const { country, name, roastDate, weightKg, degassingDays, responsibleId, comment } = lot
  return { country, name, moySkladProductId: lot.moySkladProductId ?? '', roastDate, weightKg: String(weightKg), degassingDays, responsibleId: responsibleId ?? '', comment: comment ?? '' }
}

// Форма создания и редактирования лота. После сохранения закрывается через
// onClose: в окне производства возвращает к списку, в быстром окне — закрывает его.
export function LotFormDialog({ lotId, onClose }: { lotId?: string; onClose: () => void }) {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const [priority, setPriority] = useState(5)
  const editing = Boolean(lotId)
  const selectedLot = data.lots.find((lot) => lot.id === lotId)
  const selectedAllocations = data.allocations.filter((item) => item.lotId === lotId).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState(() => editing && selectedLot ? formFromLot(selectedLot) : blankForm())
  const [allocations, setAllocations] = useState<AllocationDraft[]>(() => selectedAllocations.length
    ? selectedAllocations.map((item) => ({
      formatId: item.formatId, purpose: item.purpose, weightKg: String(item.weightKg),
      degassingDays: String(item.degassingDays ?? ''), comment: item.comment ?? '',
    }))
    : [blankAllocation()])
  const [formError, setFormError] = useState('')
  const ids = useId()
  const catalog = data.settings.moySkladCatalog
  const excludedProducts = data.settings.moySkladExcludedProducts ?? []

  if (editing && !selectedLot) return null

  const catalogProducts = catalog?.products ?? []
  const catalogReady = hasLotCatalog(catalog)
  const isServer = serverMode()
  const showCatalogNotice = !catalogReady && (!editing || !selectedLot?.moySkladProductId)
  const creationBlocked = !editing && (!catalogReady || !form.moySkladProductId)
  const createReasonId = `${ids}-create-reason`
  const weightErrorId = `${ids}-weight-error`

  const selectedTasks = data.productionTasks.filter((task) => task.lotId === lotId)
  const hasActivity = lotHasProductionActivity(selectedTasks,
    data.productionEntries.some((entry) => entry.lotId === lotId),
    data.inventory.some((item) => item.sourceLotId === lotId))
  const producedSummary = selectedTasks.filter((task) => task.producedQuantity > 0 || task.writtenOffKg > 0).map((task) => {
    const formatName = data.settings.formats.find((item) => item.id === task.formatId)?.name ?? task.formatId
    return `${formatName} · ${task.purpose ? purposeName(data.settings.purposes, task.purpose) : 'без назначения'}: выпущено ${task.producedQuantity} шт.${task.writtenOffKg > 0 ? `, списано ${formatNumber(task.writtenOffKg)} кг` : ''}`
  }).join('; ')

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!unlocked || busy) return
    if (!isIsoDate(form.roastDate)) return
    if (!editing && (!catalogReady || !form.moySkladProductId)) return
    setBusy(true)
    setFormError('')
    try {
      const input = {
        ...form,
        priority: editing ? undefined : priority,
        weightKg: Number(form.weightKg),
        responsibleId: form.responsibleId || undefined,
        allocations: allocations.map(({ formatId, purpose, weightKg, degassingDays, comment }) => ({
          formatId, purpose, weightKg: Number(weightKg), degassingDays: degassingDays ? Number(degassingDays) : undefined, comment,
        })),
      }
      if (editing) {
        if (!selectedLot) throw new Error('Лот не найден')
        await updateLot(selectedLot.id, input)
        toast.success('Изменения лота сохранены')
      } else {
        await createLot(input)
        toast.success('Лот и задачи изготовления созданы')
      }
      onClose()
    } catch (error) {
      const message = errorMessage(error, 'Не удалось сохранить лот')
      setFormError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  const allocatedWeight = allocations.reduce((sum, item) => sum + (Number(item.weightKg) || 0), 0)
  const weightDifference = (Number(form.weightKg) || 0) - allocatedWeight
  const weightError = validateAllocations(Number(form.weightKg), allocations.map((item) => ({ weightKg: Number(item.weightKg) })))
  const updateLotWeight = (weightKg: string) => {
    setForm({ ...form, weightKg })
    setAllocations((current) => rebalance(weightKg, current))
  }
  const updateAllocationWeight = (index: number, weight: string) => {
    if (allocations.length === 1) {
      updateLotWeight(weight)
      return
    }
    setAllocations((current) => {
      const updated = current.map((item, i) => i === index ? { ...item, manualWeight: weight } : item)
      if (updated.every((item) => item.manualWeight !== undefined)) {
        const balanceIndex = index === updated.length - 1 ? index - 1 : updated.length - 1
        updated[balanceIndex] = { ...updated[balanceIndex], manualWeight: undefined }
      }
      return rebalance(form.weightKg, updated)
    })
  }

  return <Modal title={editing ? 'Редактировать лот' : 'Новый лот'} onClose={() => { if (!busy) onClose() }} wide>
    <form onSubmit={submit} className="grid gap-5">
      {editing && hasActivity && <p className="notice">Лот уже участвует в производстве. Правка изменит распределение и будущий план, но не прошлые операции: выпуски, списания, сток и история сохранятся.</p>}
      {editing && producedSummary && <p className="text-sm text-muted">Факты по лоту: {producedSummary}.</p>}
      {showCatalogNotice && <div className="notice catalog-missing">
        {isServer
          ? <>Словарь МоегоСклада не загружен. Загрузите его в разделе «Админка → МойСклад»: <Link to="/admin?section=moysklad" className="underline">Открыть МойСклад</Link>. {editing ? 'После загрузки словаря можно будет привязать товар к лоту.' : 'После загрузки словаря можно будет выбрать товар и создать лот.'}</>
          : editing
            ? <>Словарь МоегоСклада в локальном режиме не загружается, поэтому привязать товар к лоту нельзя. Остальные поля можно сохранить.</>
            : <>Словарь МоегоСклада в локальном режиме не загружается, поэтому создать лот здесь нельзя. Создание лота доступно в серверном режиме.</>}
      </div>}
      <div className="form-grid">
        {editing && selectedLot?.moySkladProductId && <Field label="Товар МоегоСклада">
          <Input readOnly value={catalog?.products.find(product => product.id === selectedLot.moySkladProductId)?.name ?? selectedLot.moySkladProductName ?? selectedLot.name} />
        </Field>}
        {catalogReady && (!editing || !selectedLot?.moySkladProductId) && <ProductSelector
          label="Товар МоегоСклада"
          products={catalogProducts}
          category="drips"
          value={form.moySkladProductId || undefined}
          excluded={editing ? undefined : excludedProducts}
          allowClear
          onChange={(product) => setForm(current => ({
            ...current,
            moySkladProductId: product?.id ?? '',
            ...(!editing && { country: product ? 'МойСклад' : '', name: product?.name ?? '' }),
          }))}
        />}

        <Field label="Вес после обжарки, кг"><Input aria-describedby={weightError ? weightErrorId : undefined} type="text" inputMode="decimal" pattern="[0-9]+([.][0-9]+)?" required value={form.weightKg} onChange={(e) => { const value = e.target.value.replace(',', '.'); if (/^\d*\.?\d*$/.test(value)) updateLotWeight(value) }} /></Field>
        <DateField label="Дата обжарки" required value={form.roastDate} onChange={(roastDate) => setForm((current) => ({ ...current, roastDate }))} />
        <Field label="Дегазация, дней"><Input type="number" min="1" max="5" step="1" required value={form.degassingDays} onChange={(e) => setForm({ ...form, degassingDays: Number(e.target.value) })} /></Field>
        <Field label="Ответственный"><select className="field-control" value={form.responsibleId} onChange={(e) => setForm({ ...form, responsibleId: e.target.value })}><option value="">Не выбран</option>{data.employees.filter((item) => item.active).map((employee) => <option key={employee.id} value={employee.id}>{employee.lastName} {employee.firstName}</option>)}</select></Field>
      </div>
      {!editing && <PriorityField label="Приоритет задач" value={priority} onChange={setPriority} />}
      <Field label="Комментарий"><Textarea value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} /></Field>
      <div>
        <div className="allocation-head"><h3 className="font-semibold">Дробление по назначениям</h3><Button type="button" variant="ghost" size="sm" onClick={() => setAllocations((current) => rebalance(form.weightKg, [...current, blankAllocation()]))}><Plus size={16} />Добавить назначение</Button></div>
        <p className="mb-4 text-xs text-muted">Вес поровну делится между назначениями. При ручном вводе остаток перераспределяется между остальными.</p>
        <div className="grid gap-4">{allocations.map((allocation, index) => {
          const coefficient = data.settings.formats.find((item) => item.id === allocation.formatId)?.coefficient ?? 1
          return <div className="allocation-row" key={index}>
            <label className="grid content-start gap-1.5 text-xs font-medium text-muted"><span>Формат / тара</span><select aria-label={`Формат ${index + 1}`} className="field-control" value={allocation.formatId} onChange={(e) => {
              const formatId = e.target.value as FormatId
              const purposes = purposesForFormat(formatId, data.settings.purposes)
              const purpose = formatId === 'mega' && purposes.includes('mega') ? 'mega' : purposes.includes(allocation.purpose) ? allocation.purpose : purposes[0]
              setAllocations(allocations.map((item, i) => i === index ? { ...item, formatId, purpose } : item))
            }}>{data.settings.formats.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label className="grid content-start gap-1.5 text-xs font-medium text-muted"><span>Назначение</span><select aria-label={`Назначение ${index + 1}`} className="field-control" value={allocation.purpose} onChange={(e) => setAllocations(allocations.map((item, i) => i === index ? { ...item, purpose: e.target.value } : item))}>{purposesForFormat(allocation.formatId, data.settings.purposes).map((item) => <option key={item} value={item}>{purposeName(data.settings.purposes, item)}</option>)}</select></label>
            <label className="grid content-start gap-1.5 text-xs font-medium text-muted"><span>Вес, кг</span><Input aria-label={`Вес ${index + 1}`} aria-describedby={weightError ? weightErrorId : undefined} type="text" inputMode="decimal" pattern="[0-9]+([.][0-9]+)?" required value={allocation.weightKg} onChange={(e) => { const value = e.target.value.replace(',', '.'); if (/^\d*\.?\d*$/.test(value)) updateAllocationWeight(index, value) }} /></label>
            <label className="grid content-start gap-1.5 text-xs font-medium text-muted"><span>Дегазация, дней</span><Input aria-label={`Дегазация ${index + 1}`} type="number" min="1" max="5" step="1" placeholder={String(form.degassingDays)} value={allocation.degassingDays} onChange={(e) => setAllocations(allocations.map((item, i) => i === index ? { ...item, degassingDays: e.target.value } : item))} /></label>
            <div className="allocation-output"><span>План выпуска</span><strong>≈ {formatNumber(plannedOutput(Number(allocation.weightKg), coefficient))} шт.</strong><small>{formatNumber(coefficient * 1000)} г/шт.</small></div>
            <button type="button" className="icon-button self-center" aria-label="Удалить назначение" disabled={allocations.length === 1} onClick={() => setAllocations((current) => rebalance(form.weightKg, current.filter((_, i) => i !== index)))}><Trash2 size={17} /></button>
            <label className="col-span-full grid gap-1.5 text-xs font-medium text-muted"><span>Комментарий к назначению</span><Input aria-label={`Комментарий к назначению ${index + 1}`} value={allocation.comment} onChange={(e) => setAllocations(allocations.map((item, i) => i === index ? { ...item, comment: e.target.value } : item))} /></label>
          </div>
        })}</div>
        <p className="mt-3 text-xs text-muted">План выпуска = вес назначения ÷ вес одной единицы, с округлением вниз.</p>
        <div className="detail-line"><span>Распределено</span><strong>{formatNumber(allocatedWeight)} кг</strong></div>
        <div className="detail-line"><span>{weightDifference < -1e-9 ? 'Превышение веса' : 'Осталось распределить'}</span><strong>{formatNumber(Math.abs(weightDifference))} кг</strong></div>
        {weightError && <p id={weightErrorId} className="text-sm text-danger" role="status">{weightError}</p>}
      </div>
      {formError && <p className="notice text-sm text-danger" role="alert">{formError}</p>}
      {creationBlocked && <p id={createReasonId} className="text-sm text-muted">
        {!catalogReady
          ? (isServer
            ? <>Создать лот нельзя: словарь МоегоСклада не загружен. Загрузите его в «Админка → МойСклад»: <Link to="/admin?section=moysklad" className="underline">Открыть МойСклад</Link>.</>
            : 'Создать лот нельзя: словарь МоегоСклада не загружается в локальном режиме. Создание лота доступно в серверном режиме.')
          : 'Выберите товар МоегоСклада, чтобы создать лот.'}
      </p>}
      <div className="modal-actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Отмена</Button>
        <Button disabled={busy || Boolean(weightError) || creationBlocked}
          aria-describedby={[creationBlocked ? createReasonId : '', weightError ? weightErrorId : ''].filter(Boolean).join(' ') || undefined}>
          {busy ? 'Сохраняем…' : editing ? 'Сохранить изменения' : 'Создать лот и задачи'}
        </Button>
      </div>
    </form>
  </Modal>
}

// Диалоги лота: детали, история, редактирование и удаление. Используется в окне
// производства и в быстрых окнах из ссылок на лот.
export function LotDetailsDialog({ lotId, onClose }: { lotId: string; onClose: () => void }) {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const [editing, setEditing] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const selectedLot = data.lots.find((lot) => lot.id === lotId)

  if (!selectedLot) return null

  const selectedAllocations = data.allocations.filter((item) => item.lotId === selectedLot.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  const selectedTasks = data.productionTasks.filter((task) => task.lotId === selectedLot.id)
  const hasActivity = lotHasProductionActivity(selectedTasks,
    data.productionEntries.some((entry) => entry.lotId === selectedLot.id),
    data.inventory.some((item) => item.sourceLotId === selectedLot.id))
  const remove = async () => {
    if (!unlocked || !selectedLot || busy) return
    setBusy(true)
    try {
      await deleteLot(selectedLot.id)
      setDeleteOpen(false)
      toast.success('Лот удалён')
      onClose()
    } catch (error) {
      toast.error(errorMessage(error, 'Не удалось удалить лот'))
    } finally {
      setBusy(false)
    }
  }

  if (editing) return <LotFormDialog key={selectedLot.id} lotId={selectedLot.id} onClose={() => setEditing(false)} />

  return <>
    {!deleteOpen && <Modal title={displayLot(selectedLot.country, selectedLot.name)} onClose={onClose}>
      <div className="grid gap-4">
        <div className="detail-line"><span>Дата обжарки</span><time dateTime={selectedLot.roastDate}>{formatDateRu(selectedLot.roastDate)}</time></div>
        <div className="detail-line"><span>Срок дегазации лота</span><strong>{selectedLot.degassingDays} дн.</strong></div>
        {selectedLot.comment && <p className="text-muted">{selectedLot.comment}</p>}
        {selectedAllocations.map((item) => {
          const formatItem = data.settings.formats.find(({ id }) => id === item.formatId)
          const task = data.productionTasks.find((task) => task.lotId === selectedLot.id && matchesTaskAllocation(task, item))
          const coefficient = task?.coefficientSnapshot ?? formatItem?.coefficient ?? 0
          return <div className="detail-line" key={item.id}>
            <div>
              <strong>{formatItem?.name}</strong>
              <p className="text-sm text-muted">{purposeName(data.settings.purposes, item.purpose)} · дегазация {item.degassingDays ?? selectedLot.degassingDays} дн.</p>
              {item.comment && <p className="text-sm text-muted">{item.comment}</p>}
            </div>
            <span>{formatNumber(item.weightKg)} кг · ≈ {formatNumber(plannedOutput(item.weightKg, coefficient))} шт.</span>
          </div>
        })}
        <div className="detail-line"><span>Нераспределённый остаток</span><strong>{formatNumber(Math.max(0, selectedLot.weightKg - selectedAllocations.reduce((sum, item) => sum + item.weightKg, 0)))} кг</strong></div>
        <section>
          <h3 className="mb-2 font-semibold">Связанные задачи</h3>
          {data.productionTasks.filter((task) => task.lotId === selectedLot.id).map((task) => <div className="detail-line" key={task.id}>
            <QuickViewLink className="button button-secondary button-sm" to={`/today?production=1&task=${encodeURIComponent(task.id)}`}>{[data.settings.formats.find((item) => item.id === task.formatId)?.name ?? 'Задача производства', task.purpose ? purposeName(data.settings.purposes, task.purpose) : undefined].filter(Boolean).join(' / ')}</QuickViewLink>
            {task.inBU && <Badge tone="warning">Находится в Б/у</Badge>}
            <time dateTime={task.plannedDate}>{formatDateRu(task.plannedDate)}</time>
          </div>)}
        </section>
        <details><summary className="cursor-pointer font-semibold">История лота</summary>
          <div className="mt-3"><LotHistory lotId={selectedLot.id} data={data} /></div>
        </details>
        {unlocked && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)}>Редактировать лот</Button>
          <Button variant="danger" disabled={hasActivity} onClick={() => setDeleteOpen(true)}>Удалить лот</Button>
        </div>}
        {unlocked && hasActivity && <p className="text-sm text-muted">Удаление недоступно: у лота есть производственные операции или партии на стоке.</p>}
      </div>
    </Modal>}
    {unlocked && deleteOpen && <Modal title="Удалить лот?" onClose={() => { if (!busy) setDeleteOpen(false) }}>
      <p className="mb-4">Будут удалены лот «{displayLot(selectedLot.country, selectedLot.name)}», его назначения и задачи производства.</p>
      <div className="modal-actions"><Button variant="ghost" disabled={busy} onClick={() => setDeleteOpen(false)}>Отмена</Button>
        <Button variant="danger" disabled={busy} onClick={remove}>Удалить лот</Button></div>
    </Modal>}
  </>
}
