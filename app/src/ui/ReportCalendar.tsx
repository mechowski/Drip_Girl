import { useState } from 'react'
import { parseISO } from 'date-fns'
import { DayPicker } from 'react-day-picker'
import { ru } from 'react-day-picker/locale'
import 'react-day-picker/style.css'
import { dayKey } from '@/domain/calendar'
import { formatDateRangeRu } from '@/domain/dateFormat'
import { Button } from './components'

export function ReportCalendar({ from, to, today, onChange }: {
  from: string; to: string; today: string; onChange: (from: string, to: string) => void
}) {
  const [month, setMonth] = useState(() => parseISO(from))
  const [anchor, setAnchor] = useState<string>()
  const [preview, setPreview] = useState<string>()
  const pending = anchor === from && from === to
  const [start, end] = pending && preview ? [from, preview].sort() : [from, to]

  function select(date: Date) {
    const next = dayKey(date)
    setPreview(undefined)
    setAnchor(pending ? undefined : next)
    const [first, last] = pending ? [from, next].sort() : [next, next]
    onChange(first, last)
  }

  return <div className="report-calendar">
    <div className="flex items-center justify-between gap-2">
      <strong>Период</strong>
      <Button size="sm" variant="secondary" onClick={() => {
        setAnchor(undefined)
        setPreview(undefined)
        setMonth(parseISO(today))
        onChange(today, today)
      }}>Сегодня</Button>
    </div>
    <DayPicker locale={ru} mode="range" month={month} onMonthChange={setMonth} today={parseISO(today)}
      selected={{ from: parseISO(start), to: parseISO(end) }}
      onSelect={(_, date) => select(date)}
      onDayMouseEnter={date => setPreview(dayKey(date))} onDayMouseLeave={() => setPreview(undefined)}
      onDayFocus={date => setPreview(dayKey(date))} onDayBlur={() => setPreview(undefined)}
      footer={pending ? `${formatDateRangeRu(start, end)} · Выберите конец` : formatDateRangeRu(from, to)} />
  </div>
}
