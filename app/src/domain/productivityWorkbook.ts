import { buildXlsx, type XlsxCell } from '@/lib/xlsx'
import type { ProductivitySummary } from './productivity'

export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Подпись периода выработки: календарные границы и часовой пояс */
export function productivityPeriodLabel(summary: ProductivitySummary): string {
  return `${summary.period.from} — ${summary.period.to} · Europe/Moscow`
}

/** Имя файла выгрузки содержит границы периода */
export function productivityFileName(summary: ProductivitySummary): string {
  return `productivity-${summary.period.from}_${summary.period.to}.xlsx`
}

/**
 * Книга Excel по тому же сводному результату, что показан на экране:
 * один сотрудник — одна строка, числа записаны числовыми ячейками
 * (доли наборов и дрипов сохраняют дробную часть), имена — обычным текстом.
 */
export function buildProductivityWorkbook(summary: ProductivitySummary): Uint8Array<ArrayBuffer> {
  const rows: XlsxCell[][] = [
    [`Выработка сотрудников · ${productivityPeriodLabel(summary)}`],
    ['Сотрудник', 'Изготовлено дрипов, шт.', 'Собрано наборов, шт.', 'Дрипов в наборах, шт.'],
    ...summary.employees.map((row): XlsxCell[] => [
      row.name ?? 'Неизвестный сотрудник',
      row.producedDrips,
      row.assembledSets,
      row.assembledDrips,
    ]),
    ['Итого', summary.totals.producedDrips, summary.totals.assembledSets, summary.totals.assembledDrips],
  ]
  return buildXlsx({ name: 'Выработка', rows, columnWidths: [32, 24, 24, 24] })
}
