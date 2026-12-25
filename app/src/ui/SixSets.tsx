import { useState } from 'react'
import { toast } from 'sonner'
import { assemblyStock } from '@/domain/moySkladAssemblyStock'
import { matchComposition, uid } from '@/domain/calculations'
import { sixSets } from '@/domain/sixSets'
import type { AppData } from '@/hooks/useAppData'
import { addManualComposition } from '@/persistence/actions'
import { Button, Card, Empty } from './components'
import { ProductSelector } from './ProductSelector'

export function SixSets({ data }: { data: AppData }) {
  const [selected, setSelected] = useState<string[]>([])
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const { moySkladCatalog, moySkladExcludedProducts } = data.settings
  const inventory = assemblyStock(data)
  const rows = sixSets(moySkladCatalog?.products ?? [], [...data.manualCompositions, ...data.importedCompositions], moySkladExcludedProducts ?? [])
    .map(row => ({ ...row, lot: row.candidates.find(item => item.id === (choices[row.set.id] ?? row.match?.id)) }))
  const checked = rows.flatMap(({ set, kind, lot }) => {
    if (!selected.includes(set.id) || !lot) return []
    const item = {
      id: set.id, country: 'МойСклад', coffeeName: lot.name, moySkladProductId: lot.id,
      formatId: kind === 'mega6' ? 'mega' as const : 'drip' as const, quantityPerSet: 6,
    }
    const [match] = matchComposition([item], inventory)
    return [{ set, kind, item, available: match.available }]
  })

  async function save() {
    setSaving(true)
    let count = 0
    try {
      for (const { set, kind, item } of checked) {
        await addManualComposition(kind, [{ ...item, id: uid() }], set.id)
        count++
        setSelected(ids => ids.filter(id => id !== set.id))
      }
      toast.success(`Добавлено составов: ${count}`)
    } catch (error) {
      toast.error(`Добавлено: ${count}. ${error instanceof Error ? error.message : 'Ошибка сохранения'}`)
    } finally {
      setSaving(false)
    }
  }

  if (!rows.length) return <Empty title="Нет новых наборов х6" text="Проверьте группы х6 и х6 МЕГА в словаре МойСклад. Уже созданные составы скрыты." />
  return <Card>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="card-title">Новые наборы · {rows.length}</h2>
      <Button disabled={saving || !checked.length} onClick={save}>Добавить в составы ({checked.length})</Button>
    </div>
    {checked.filter(row => row.available < 6).map(({ set, available }) =>
      <p key={set.id} role="status" className="notice my-2">{set.name} · Не хватает дрипов для сборки. Доступно {available} из 6 шт.</p>)}
    {rows.map(({ set, kind, candidates, lot }) => <div key={set.id} className="grid items-center gap-2 py-2 md:grid-cols-2">
      <label className="check-filter min-h-11">
        <input type="checkbox" disabled={saving || !lot} checked={!!lot && selected.includes(set.id)}
          onChange={event => setSelected(event.target.checked ? [...selected, set.id] : selected.filter(id => id !== set.id))} />
        {set.name} · {kind === 'mega6' ? '×6 МЕГА' : '×6'}
      </label>
      <ProductSelector label={lot ? 'Лот · 6 шт.' : 'Выберите лот для ' + set.name} category="drips" products={candidates}
        disabled={saving} value={lot?.id} onChange={product => setChoices(current => ({ ...current, [set.id]: product?.id ?? '' }))} />
    </div>)}
  </Card>
}
