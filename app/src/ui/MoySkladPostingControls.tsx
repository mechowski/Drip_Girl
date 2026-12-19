import { Button, Field, Input } from './components'

export function PostingCheckbox({ checked, disabled, onChange }: {
  checked: boolean; disabled: boolean; onChange: (checked: boolean) => void
}) {
  return <label className="check-filter min-h-9">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
    Проведено в МС
  </label>
}

export function PostingQuantityButton({ onClick }: { onClick: () => void }) {
  return <Button type="button" variant="ghost" size="sm" onClick={onClick}>Указать проведённое количество</Button>
}

export function PostingLink({ href, onEdit }: { href: string; onEdit?: () => void }) {
  const safeHref = /^https?:\/\//i.test(href) ? href : ''
  return <>
    {safeHref && <a className="text-sm underline" href={safeHref} target="_blank" rel="noreferrer">Техоперация в МоемСкладе</a>}
    {onEdit && <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={onEdit}>
      {href ? 'Изменить ссылку' : 'Добавить ссылку на техоперацию'}
    </Button>}
  </>
}

export function PostingEditor({ draft, quantity, onChange, onSave, onCancel, busy, saveLabel = 'Сохранить', fullWidth, buttonSave, cancelDisabled }: {
  draft: string; quantity?: { max: number; unit: string }; onChange: (value: string) => void
  onSave: () => void; onCancel: () => void; busy: boolean; saveLabel?: string
  fullWidth?: boolean; buttonSave?: boolean; cancelDisabled?: boolean
}) {
  const Container = buttonSave ? 'div' : 'form'
  return <Container className={fullWidth ? 'grid basis-full gap-2' : 'grid gap-2'} onSubmit={event => {
    event.preventDefault()
    onSave()
  }}>
    {quantity
      ? <Field label={`Проведено, ${quantity.unit}`}><Input type="number" min={0} max={quantity.max} step={1} required value={draft} onChange={event => onChange(event.target.value)} /></Field>
      : <Field label="Ссылка на техоперацию"><Input type="url" value={draft} onChange={event => onChange(event.target.value)} /></Field>}
    <div className={buttonSave ? 'flex flex-wrap gap-2' : 'flex gap-2'}>
      <Button type={buttonSave ? 'button' : 'submit'} variant={buttonSave ? 'secondary' : 'primary'}
        size={buttonSave ? 'sm' : undefined} disabled={busy} onClick={buttonSave ? onSave : undefined}>{saveLabel}</Button>
      <Button type="button" variant="ghost" size={buttonSave ? 'sm' : undefined} disabled={cancelDisabled} onClick={onCancel}>Отмена</Button>
    </div>
  </Container>
}
