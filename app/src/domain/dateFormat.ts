// Чистые функции для дат в интерфейсе: русский формат дд.мм.гггг, диапазоны,
// маска поля ввода и разбор текста. Не зависят от локали браузера и ОС.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATE_LOOSE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/
const RU_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/

const MOSCOW_DATE_TIME = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

/** Строго ли это существующая календарная дата в формате ГГГГ-ММ-ДД */
export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** ISO → 23.12.2026; для пустой или некорректной ISO-даты — пустая строка */
export function formatDateRu(iso: string): string {
  if (!isIsoDate(iso)) return ''
  const [year, month, day] = iso.split('-')
  return `${day}.${month}.${year}`
}

/**
 * Русский диапазон дат: один день — 23.12.2026, тот же месяц и год —
 * 23–29.11.2026, разные месяцы/годы — 30.11.2026 — 06.12.2026.
 */
export function formatDateRangeRu(from: string, to: string): string {
  const start = formatDateRu(from)
  const end = formatDateRu(to)
  if (!start || !end) return start || end
  if (from === to) return start
  if (from.slice(0, 7) === to.slice(0, 7)) return `${from.slice(8, 10)}–${to.slice(8, 10)}.${from.slice(5, 7)}.${from.slice(0, 4)}`
  return `${start} — ${end}`
}

/** Момент времени в московских сутках: 23.12.2026, 21:04 (без привязки к локали) */
export function formatDateTimeRu(timestamp: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const parts: Record<string, string> = {}
  for (const { type, value } of MOSCOW_DATE_TIME.formatToParts(date)) parts[type] = value
  return `${parts.day.padStart(2, '0')}.${parts.month.padStart(2, '0')}.${parts.year}, ${parts.hour.padStart(2, '0')}:${parts.minute.padStart(2, '0')}`
}

function maskDateDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8)
  if (digits.length <= 2) return digits
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`
}

/**
 * Маска поля даты: цифры вводятся как дд.мм.гггг (точки ставятся сами),
 * вставка/автозаполнение ISO `2025-10-06` и русской даты нормализуются
 * к отображению `06.10.2025`. Неполный текст сохраняется как есть.
 */
export function formatDateInput(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  const iso = ISO_DATE_LOOSE.exec(value)
  if (iso) {
    const [, year, month, day] = iso
    return `${day.padStart(2, '0')}.${month.padStart(2, '0')}.${year}`
  }
  const isoPartial = /^(\d{4})-(\d{0,2})(?:-(\d{0,2}))?$/.exec(value)
  if (isoPartial) {
    const [, year, month, day] = isoPartial
    return day !== undefined ? `${year}-${month}-${day}` : `${year}-${month}`
  }
  // «20.25-»: пользователь после маски начал вводить ISO вручную.
  const isoAfterRuMask = /^(\d{2})\.(\d{2})-$/.exec(value)
  if (isoAfterRuMask) return `${isoAfterRuMask[1]}${isoAfterRuMask[2]}-`
  return maskDateDigits(value)
}

export interface ParsedDateText {
  /** ISO yyyy-MM-dd, если введена полная корректная дата; иначе '' */
  iso: string
  /** Поле пустое */
  empty: boolean
  /** Полная существующая календарная дата */
  valid: boolean
  /** Введено достаточно символов для полной даты */
  complete: boolean
}

/** Разбор текста поля даты (дд.мм.гггг, ISO, 8 цифр) в ISO или пустую строку */
export function parseDateText(text: string): ParsedDateText {
  const value = text.trim()
  if (!value) return { iso: '', empty: true, valid: false, complete: false }
  const digits = value.replace(/\D/g, '')
  const iso = ISO_DATE_LOOSE.exec(value)
  const ru = RU_DATE.exec(value)
  let candidate = ''
  if (iso) candidate = `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`
  else if (ru) candidate = `${ru[3]}-${ru[2].padStart(2, '0')}-${ru[1].padStart(2, '0')}`
  else if (/^\d{8}$/.test(value)) candidate = `${value.slice(4, 8)}-${value.slice(2, 4)}-${value.slice(0, 2)}`
  const valid = candidate !== '' && isIsoDate(candidate)
  return { iso: valid ? candidate : '', empty: false, valid, complete: valid || digits.length >= 8 }
}
