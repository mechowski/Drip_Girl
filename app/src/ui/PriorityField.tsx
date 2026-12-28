import { Field } from './components'

export function PriorityField({ value = 5, onChange, disabled, label = 'Приоритет' }: {
  value?: number
  onChange: (value: number) => void
  disabled?: boolean
  label?: string
}) {
  return <Field label={label}>
    <select className="field-control" disabled={disabled} value={value} onChange={event => onChange(Number(event.target.value))}>
      {Array.from({ length: 10 }, (_, i) => <option key={i} value={10 - i}>{10 - i}{i === 0 ? ' — высший' : i === 9 ? ' — низший' : ''}</option>)}
    </select>
  </Field>
}
