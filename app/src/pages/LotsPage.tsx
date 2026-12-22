import { LotHistory } from '@/ui/LotHistory'
import { useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { format, parseISO } from 'date-fns'
import { useSearchParams } from 'react-router'
import { useAppData } from '@/hooks/useAppData'
import { createLot, deleteLot, updateLot } from '@/persistence/actions'
import { distributeAllocationWeights, formatNumber, lotHasProductionActivity, matchesTaskAllocation, plannedOutput, purposesForFormat, validateAllocations } from '@/domain/calculations'
import type { CoffeeLot, FormatId, ProductionTask } from '@/domain/types'
import { useAdmin } from '@/ui/AdminContext'
import { purposeName } from '@/domain/purposes'
import { ProductSelector } from '@/ui/ProductSelector'
import { Badge, Button, Empty, Field, Input, Modal, PageHeader, Textarea } from '@/ui/components'
import { QuickViewLink } from '@/ui/QuickViewLink'
import { LotCard } from '@/ui/LotCard'
import { ProductionTaskCard } from '@/ui/ProductionWork'
import { groupForTask } from '@/ui/productionGroup'
import { ProductionReceiptNotice, ProductionTaskDialog, type ProductionDialogMode, type ProductionReceipt } from '@/ui/ProductionTaskDialog'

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

export default function LotsPage({ quickLot, onQuickClose }: {
  quickLot?: { id: string } | 'new'
  onQuickClose?: () => void
} = {}) {
  const data = useAppData()
  const { unlocked } = useAdmin()
  const [params, setParams] = useSearchParams()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const fromDashboard = quickLot === 'new' || (!quickLot && params.has('new'))
  const closeForm = () => {
    setOpen(false)
    if (editing) {
      setEditing(false)
      setForm(blankForm())
      setAllocations([blankAllocation()])
    }
    if (quickLot === 'new') onQuickClose?.()
    else if (fromDashboard) setParams({}, { replace: true })
  }
  const selected = quickLot === 'new' ? null : quickLot?.id ?? params.get('lot')
  const setSelected = (id: string | null) => {
    if (quickLot && !id) {
      onQuickClose?.()
      return
    }
    setParams((current) => {
      const next = new URLSearchParams(current)
      if (id) next.set('lot', id)
      else next.delete('lot')
      return next
    }, { replace: true })
  }
  const [busy, setBusy] = useState(false)
  const [purpose, setPurpose] = useState('')
  const [sort, setSort] = useState('newest')
  const [taskState, setTaskState] = useState('all')
  const [readiness, setReadiness] = useState('')
  const [formatId, setFormatId] = useState('')
  const [taskReceipt, setTaskReceipt] = useState<ProductionReceipt>()
  const [form, setForm] = useState(blankForm)
  const catalog = data.settings.moySkladCatalog
  const excludedProducts = data.settings.moySkladExcludedProducts ?? []

  const [allocations, setAllocations] = useState([blankAllocation()])
  const [formError, setFormError] = useState('')
  const selectedLot = data.lots.find((lot) => lot.id === selected)
  const selectedAllocations = data.allocations.filter((item) => item.lotId === selected).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))

  const selectedTasks = data.productionTasks.filter((task) => task.lotId === selected)
  const hasActivity = lotHasProductionActivity(selectedTasks,
    data.productionEntries.some((entry) => entry.lotId === selected),
    data.inventory.some((item) => item.sourceLotId === selected))
  const linkedComposition = selectedLot && [...data.manualCompositions, ...data.importedCompositions]
    .find(({ items }) => items.some((item) => item.inventoryLotId === selectedLot.id))

  const openForm = () => { setFormError(''); setOpen(true) }
  const openEdit = () => {
    if (!selectedLot) return
    setFormError('')
    const { country, name, roastDate, weightKg, degassingDays, responsibleId, comment } = selectedLot
    setForm({ country, name, moySkladProductId: selectedLot.moySkladProductId ?? '', roastDate, weightKg: String(weightKg), degassingDays, responsibleId: responsibleId ?? '', comment: comment ?? '' })
    setAllocations(selectedAllocations.map((item) => ({
      formatId: item.formatId, purpose: item.purpose, weightKg: String(item.weightKg),
      degassingDays: String(item.degassingDays ?? ''), comment: item.comment ?? '',
    })))
    setEditing(true)
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!unlocked || busy || (!editing && !form.moySkladProductId)) return
    setBusy(true)
    setFormError('')
    try {
      const input = {
        ...form,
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
        setForm({ ...form, country: '', name: '', moySkladProductId: '', comment: '', weightKg: '12.5' })
        setAllocations([blankAllocation('12.5')])
      }
      closeForm()
    } catch (error) {
      const message = errorMessage(error, 'Не удалось сохранить лот')
      setFormError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }
  const producedSummary = selectedTasks.filter((task) => task.producedQuantity > 0 || task.writtenOffKg > 0).map((task) => {
    const formatName = data.settings.formats.find((item) => item.id === task.formatId)?.name ?? task.formatId
    return `${formatName} · ${task.purpose ? purposeName(data.settings.purposes, task.purpose) : 'без назначения'}: выпущено ${task.producedQuantity} шт.${task.writtenOffKg > 0 ? `, списано ${formatNumber(task.writtenOffKg)} кг` : ''}`
  }).join('; ')
  const remove = async () => {
    if (!unlocked || !selectedLot || busy) return
    setBusy(true)
    try {
      await deleteLot(selectedLot.id)
      setDeleteOpen(false)
      setSelected(null)
      toast.success('Лот удалён')
    } catch (error) {
      toast.error(errorMessage(error, 'Не удалось удалить лот'))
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
  const today = format(new Date(), 'yyyy-MM-dd')
  const taskFilterActive = taskState !== 'all' || formatId !== ''
  const matchesTask = (task: ProductionTask) => {
    if (formatId && task.formatId !== formatId) return false
    if (taskState === 'all') return true
    if (taskState === 'completed') return groupForTask(task, today) === 'completed'
    return task.status === 'open' && (!readiness || groupForTask(task, today) === readiness)
  }
  const visibleLots = data.lots
    .filter((lot) => !purpose || data.allocations.some((item) => item.lotId === lot.id && item.purpose === purpose))
    .filter((lot) => !taskFilterActive || data.productionTasks.some((task) => task.lotId === lot.id && matchesTask(task)))
    .sort((a, b) => sort === 'oldest' ? a.createdAt.localeCompare(b.createdAt) : sort === 'weight' ? b.weightKg - a.weightKg : b.createdAt.localeCompare(a.createdAt))
  const totalWeight = data.lots.reduce((sum, lot) => sum + lot.weightKg, 0)
  const taskParam = params.get('task')
  const taskMode: ProductionDialogMode = params.get('action') === 'produce' ? 'release' : 'details'
  const closeTaskDialog = () => {
    setParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('task')
      next.delete('action')
      return next
    }, { replace: true })
  }
  const startEdit = (lot: CoffeeLot) => {
    setSelected(lot.id)
    setFormError('')
    const { country, name, roastDate, weightKg, degassingDays, responsibleId, comment } = lot
    setForm({ country, name, moySkladProductId: lot.moySkladProductId ?? '', roastDate, weightKg: String(weightKg), degassingDays, responsibleId: responsibleId ?? '', comment: comment ?? '' })
    setAllocations(data.allocations.filter((item) => item.lotId === lot.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((item) => ({
      formatId: item.formatId, purpose: item.purpose, weightKg: String(item.weightKg),
      degassingDays: String(item.degassingDays ?? ''), comment: item.comment ?? '',
    })))
    setEditing(true)
  }

  const newLotButton = unlocked && <Button onClick={openForm}><Plus size={18} />Новый лот</Button>

  return <>
    {!quickLot && <>
    <PageHeader title="Лоты кофе" description={`${data.lots.length} лотов · всего ${formatNumber(totalWeight)} кг после обжарки`} action={data.lots.length > 0 && newLotButton} />
    {data.lots.length > 0 && <div className="lot-toolbar">
      <div className="filter-pills" role="group" aria-label="Фильтры лотов">
        {[{ key: '', name: 'Все' }, ...data.settings.purposes].map((item) => <button type="button" key={item.key} className={purpose === item.key ? 'active' : ''} aria-pressed={purpose === item.key} onClick={() => setPurpose(item.key)}>{item.name}</button>)}
      </div>
      <div className="production-toolbar">
        <div className="tabs production-tabs" role="group" aria-label="Показать задачи">
          {[['all', 'Все задачи'], ['active', 'Открытые'], ['completed', 'Завершённые']].map(([value, label]) => <button type="button" key={value} className={taskState === value ? 'active' : ''} aria-pressed={taskState === value} onClick={() => { setTaskState(value); if (value !== 'active') setReadiness('') }}>{label}</button>)}
        </div>
        <div className="production-filters">
          {taskState === 'active' && <label>Готовность<select className="field-control compact" aria-label="Готовность задач" value={readiness} onChange={(event) => setReadiness(event.target.value)}>
            <option value="">Все открытые</option><option value="ready">Готовые</option><option value="waiting">Ожидающие</option>
          </select></label>}
          <label>Формат<select className="field-control compact" aria-label="Формат задач" value={formatId} onChange={(event) => setFormatId(event.target.value)}>
            <option value="">Все форматы</option>{data.settings.formats.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>Сортировка<select className="field-control compact" aria-label="Сортировка лотов" value={sort} onChange={(event) => setSort(event.target.value)}><option value="newest">Сначала новые</option><option value="oldest">Сначала старые</option><option value="weight">По убыванию веса</option></select></label>
        </div>
      </div>
    </div>}
    {data.lots.length === 0 ? <Empty headingLevel={2} title="Пока нет лотов" text={unlocked ? "Зарегистрируйте первый обжаренный лот — система рассчитает выход и производственные даты." : "Первый лот добавит администратор."} action={newLotButton} /> : visibleLots.length === 0 ? <Empty headingLevel={2} title="Ничего не найдено" text="Измените назначение или фильтры задач, чтобы увидеть доступные лоты." action={<Button variant="secondary" onClick={() => { setPurpose(''); setTaskState('all'); setReadiness(''); setFormatId('') }}>Показать все</Button>} /> :
      <div className="lot-panel-list">{visibleLots.map((lot) => {
        const purposes = [...new Set(data.allocations.filter((item) => item.lotId === lot.id).map((item) => item.purpose))]
        const lotAllocations = data.allocations.filter((item) => item.lotId === lot.id)
        const lotTasks = data.productionTasks.filter((task) => task.lotId === lot.id && matchesTask(task))
          .sort((a, b) => a.plannedDate.localeCompare(b.plannedDate))
        return <LotCard key={lot.id} lotId={lot.id} openAriaLabel={`Открыть лот ${lot.country} ${lot.name}`} title={`${lot.country} / ${lot.name}`}
          subtitle={`Обжарка ${format(parseISO(lot.roastDate), 'dd.MM.yyyy')} · ${formatNumber(lot.weightKg)} кг · дегазация ${lot.degassingDays} дн.`}>
          <div className="lot-card-meta">
            <div className="lot-purpose-list">{purposes.length ? purposes.map((item) => <Badge key={item}>{purposeName(data.settings.purposes, item)}</Badge>) : <span className="text-sm text-muted">Без назначений</span>}</div>
            {lot.comment && <p className="text-sm text-muted">{lot.comment}</p>}
            {unlocked && <Button size="sm" variant="secondary" aria-label={`Редактировать лот ${lot.country} ${lot.name}`} onClick={() => startEdit(lot)}>Редактировать лот</Button>}
          </div>
          {lotTasks.length ? lotTasks.map((task) => <ProductionTaskCard key={task.id} task={task} lotAllocations={lotAllocations} today={today} unlocked={unlocked} onReceipt={setTaskReceipt} />)
            : <p className="text-sm text-muted">Подходящих задач производства нет.</p>}
        </LotCard>
      })}</div>}
    </>}
    {unlocked && (open || fromDashboard || editing) && <Modal title={editing ? "Редактировать лот" : "Новый лот"} onClose={() => { if (!busy) closeForm() }} wide>
      <form onSubmit={submit} className="grid gap-5">
        {editing && hasActivity && <p className="notice">Лот уже участвует в производстве. Правка изменит распределение и будущий план, но не прошлые операции: выпуски, списания, сток и история сохранятся.</p>}
        {editing && producedSummary && <p className="text-sm text-muted">Факты по лоту: {producedSummary}.</p>}
        <div className="form-grid">
          {editing && selectedLot?.moySkladProductId && <Field label="Товар МоегоСклада">
            <Input readOnly value={catalog?.products.find(product => product.id === selectedLot.moySkladProductId)?.name ?? selectedLot.moySkladProductName ?? selectedLot.name} />
          </Field>}
          {catalog && (!editing || !selectedLot?.moySkladProductId) && <ProductSelector
            label="Товар МоегоСклада"
            products={catalog.products}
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
          {!catalog && !selectedLot?.moySkladProductId &&
            <p className="text-sm text-muted">Словарь дрипов не загружен. Обновите его в админпанели МоегоСклада.</p>}

          <Field label="Дата обжарки"><Input type="date" required value={form.roastDate} onChange={(e) => setForm({ ...form, roastDate: e.target.value })} /></Field>
          <Field label="Вес после обжарки, кг"><Input type="text" inputMode="decimal" pattern="[0-9]+([.][0-9]+)?" required value={form.weightKg} onChange={(e) => { const value = e.target.value.replace(',', '.'); if (/^\d*\.?\d*$/.test(value)) updateLotWeight(value) }} /></Field>
          <Field label="Дегазация, дней"><Input type="number" min="1" max="5" step="1" required value={form.degassingDays} onChange={(e) => setForm({ ...form, degassingDays: Number(e.target.value) })} /></Field>
          <Field label="Ответственный"><select className="field-control" value={form.responsibleId} onChange={(e) => setForm({ ...form, responsibleId: e.target.value })}><option value="">Не выбран</option>{data.employees.filter((item) => item.active).map((employee) => <option key={employee.id} value={employee.id}>{employee.lastName} {employee.firstName}</option>)}</select></Field>
        </div>
        <Field label="Комментарий"><Textarea value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} /></Field>
        <div>
          <div className="mb-1 flex items-center justify-between gap-3"><h3 className="font-semibold">Дробление по назначениям</h3><Button type="button" variant="ghost" size="sm" onClick={() => setAllocations((current) => rebalance(form.weightKg, [...current, blankAllocation()]))}><Plus size={16} />Добавить назначение</Button></div>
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
              <label className="grid content-start gap-1.5 text-xs font-medium text-muted"><span>Вес, кг</span><Input aria-label={`Вес ${index + 1}`} type="text" inputMode="decimal" pattern="[0-9]+([.][0-9]+)?" required value={allocation.weightKg} onChange={(e) => { const value = e.target.value.replace(',', '.'); if (/^\d*\.?\d*$/.test(value)) updateAllocationWeight(index, value) }} /></label>
              <label className="grid content-start gap-1.5 text-xs font-medium text-muted"><span>Дегазация, дней</span><Input aria-label={`Дегазация ${index + 1}`} type="number" min="1" max="5" step="1" placeholder={String(form.degassingDays)} value={allocation.degassingDays} onChange={(e) => setAllocations(allocations.map((item, i) => i === index ? { ...item, degassingDays: e.target.value } : item))} /></label>
              <div className="allocation-output"><span>План выпуска</span><strong>≈ {formatNumber(plannedOutput(Number(allocation.weightKg), coefficient))} шт.</strong><small>{formatNumber(coefficient * 1000)} г/шт.</small></div>
              <button type="button" className="icon-button self-center" aria-label="Удалить назначение" disabled={allocations.length === 1} onClick={() => setAllocations((current) => rebalance(form.weightKg, current.filter((_, i) => i !== index)))}><Trash2 size={17} /></button>
              <label className="col-span-full grid gap-1.5 text-xs font-medium text-muted"><span>Комментарий к назначению</span><Input aria-label={`Комментарий к назначению ${index + 1}`} value={allocation.comment} onChange={(e) => setAllocations(allocations.map((item, i) => i === index ? { ...item, comment: e.target.value } : item))} /></label>
            </div>
          })}</div>
          <p className="mt-3 text-xs text-muted">План выпуска = вес назначения ÷ вес одной единицы, с округлением вниз.</p>
          <div className="detail-line"><span>Распределено</span><strong>{formatNumber(allocatedWeight)} кг</strong></div>
          <div className="detail-line"><span>{weightDifference < -1e-9 ? 'Превышение веса' : 'Осталось распределить'}</span><strong>{formatNumber(Math.abs(weightDifference))} кг</strong></div>
          {weightError && <p className="text-sm text-danger" role="status">{weightError}</p>}
        </div>
        {formError && <p className="notice text-sm text-danger" role="alert">{formError}</p>}
        <div className="modal-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={closeForm}>Отмена</Button>
          <Button disabled={busy || Boolean(weightError) || (!editing && !form.moySkladProductId)}>{busy ? 'Сохраняем…' : editing ? 'Сохранить изменения' : 'Создать лот и задачи'}</Button>
        </div>
      </form>
    </Modal>}
    {selectedLot && !editing && !deleteOpen && <Modal title={`${selectedLot.country} / ${selectedLot.name}`} onClose={() => setSelected(null)}>
      <div className="grid gap-4">
        <div className="detail-line"><span>Дата обжарки</span><time dateTime={selectedLot.roastDate}>{format(parseISO(selectedLot.roastDate), 'dd.MM.yyyy')}</time></div>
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
            <QuickViewLink className="button button-secondary button-sm" to={`/?task=${task.id}`}>{[data.settings.formats.find((item) => item.id === task.formatId)?.name ?? 'Задача производства', task.purpose ? purposeName(data.settings.purposes, task.purpose) : undefined].filter(Boolean).join(' / ')}</QuickViewLink>
            {task.inBU && <Badge tone="warning">Находится в Б/у</Badge>}
            <time dateTime={task.plannedDate}>{format(parseISO(task.plannedDate), 'dd.MM.yyyy')}</time>
          </div>)}
        </section>
        <details><summary className="cursor-pointer font-semibold">История лота</summary>
          <div className="mt-3"><LotHistory lotId={selectedLot.id} data={data} /></div>
        </details>
        {unlocked && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={openEdit}>Редактировать лот</Button>
          <Button variant="danger" disabled={hasActivity || Boolean(linkedComposition)} onClick={() => setDeleteOpen(true)}>Удалить лот</Button>
        </div>}
        {unlocked && hasActivity && <p className="text-sm text-muted">Удаление недоступно: у лота есть производственные операции или партии на стоке.</p>}
        {unlocked && !hasActivity && linkedComposition && <p className="text-sm text-muted">Для удаления сначала замените лот в составе «{linkedComposition.name}».</p>}
      </div>
    </Modal>}
    {unlocked && selectedLot && deleteOpen && <Modal title="Удалить лот?" onClose={() => { if (!busy) setDeleteOpen(false) }}>
      <p className="mb-4">Будут удалены лот «{selectedLot.country} / {selectedLot.name}», его назначения и задачи производства.</p>
      <div className="modal-actions"><Button variant="ghost" disabled={busy} onClick={() => setDeleteOpen(false)}>Отмена</Button>
        <Button variant="danger" disabled={busy} onClick={remove}>Удалить лот</Button></div>
    </Modal>}
    {taskParam && !quickLot && <ProductionTaskDialog key={`${taskParam}-${taskMode}`} taskId={taskParam} initialMode={taskMode} onClose={closeTaskDialog} onReceipt={setTaskReceipt} />}
    {taskReceipt && !quickLot && <ProductionReceiptNotice receipt={taskReceipt} />}
  </>
}
