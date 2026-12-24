import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { formatDateInput, formatDateRu, isIsoDate, parseDateText } from '@/domain/dateFormat'
import { Field } from '@/ui/components'

const INVALID_MESSAGE = 'Укажите корректную дату в формате дд.мм.гггг'
const REQUIRED_MESSAGE = 'Укажите дату в формате дд.мм.гггг'

export interface DateFieldProps {
  label: string
  /** Значение формы: ISO yyyy-MM-dd или пустая строка */
  value: string
  onChange: (value: string) => void
  /**
   * true — поле можно сохранять: дата корректна или поле необязательное и пустое.
   * Позволяет родителю блокировать сохранение, пока дата невалидна/пуста.
   */
  onValidityChange?: (valid: boolean) => void
  required?: boolean
  hint?: string
  /** Внешняя ошибка, например «конец периода раньше начала» */
  error?: string
  disabled?: boolean
  autoFocus?: boolean
  name?: string
  className?: string
}

/**
 * Поле даты в едином русском формате: на экране дд.мм.гггг, наружу — ISO.
 * Текстовый input с цифровой маской (не нативный type="date"), поэтому вид
 * не зависит от локали браузера. Принимает вставку ISO и русской даты.
 */
export function DateField({ label, value, onChange, onValidityChange, required = false, hint, error, disabled, autoFocus, name, className }: DateFieldProps) {
  const [text, setText] = useState(() => formatDateRu(value))
  const [touched, setTouched] = useState(false)
  // lastValue — ISO, согласованное с родителем; previousValue — прошлый проп.
  const [lastValue, setLastValue] = useState(value)
  const [previousValue, setPreviousValue] = useState(value)
  const inputRef = useRef<HTMLInputElement>(null)
  const parsed = parseDateText(text)
  const invalidText = !parsed.empty && !parsed.valid
  const missing = parsed.empty && required
  // Непустой неверный или неполный текст показываем сразу; пустое обязательное —
  // после blur или попытки отправить форму (событие invalid у required-поля).
  const internalError = invalidText ? INVALID_MESSAGE : missing && touched ? REQUIRED_MESSAGE : undefined
  const shownError = error ?? internalError
  const constraintError = error ?? (invalidText ? INVALID_MESSAGE : missing ? REQUIRED_MESSAGE : '')
  const satisfied = !error && (parsed.empty ? !required : parsed.valid)

  // Родитель сбросил или заменил значение (например, после сохранения) — обновляем
  // текст. Эхо собственного onChange пропускаем, чтобы не стирать ввод пользователя.
  if (value !== previousValue) {
    setPreviousValue(value)
    if (value !== lastValue) {
      setLastValue(value)
      setText(isIsoDate(value) ? formatDateRu(value) : '')
      setTouched(false)
    }
  }

  // Нативный required + customValidity не дают форме отправиться с неверной датой,
  // а onInvalid ниже показывает нашу ошибку вместо браузерной подсказки.
  useEffect(() => {
    inputRef.current?.setCustomValidity(constraintError)
  }, [constraintError])

  useEffect(() => {
    onValidityChange?.(satisfied)
  }, [onValidityChange, satisfied])

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextText = formatDateInput(event.target.value)
    setText(nextText)
    const next = parseDateText(nextText)
    const nextIso = next.valid ? next.iso : ''
    if (nextIso !== lastValue) {
      setLastValue(nextIso)
      onChange(nextIso)
    }
  }

  return <Field label={label} hint={hint} error={shownError}>
    <input
      ref={inputRef}
      className={`field-control date-field ${className ?? ''}`.trim()}
      type="text"
      inputMode="numeric"
      placeholder="дд.мм.гггг"
      required={required}
      aria-required={required || undefined}
      aria-invalid={shownError ? true : undefined}
      autoComplete="off"
      disabled={disabled}
      data-autofocus={autoFocus || undefined}
      name={name}
      value={text}
      onChange={handleChange}
      onBlur={() => setTouched(true)}
      onInvalid={(event: FormEvent<HTMLInputElement>) => { event.preventDefault(); setTouched(true) }}
    />
  </Field>
}
