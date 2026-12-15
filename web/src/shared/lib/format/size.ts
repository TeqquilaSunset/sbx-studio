/*
   Размеры — двоичные (1 КБ = 1024), единицы принятые в sbx (12.6.3):
   Б, КБ, МБ, ГБ, ТБ; между числом и единицей — неразрывный пробел.
*/
import { formatNumber } from '@/shared/lib/format/number'

const BASE = 1024

const UNITS: Record<string, readonly string[]> = {
  ru: ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'],
  en: ['B', 'KB', 'MB', 'GB', 'TB'],
}

export function formatSize(
  bytes: number,
  options: { lang?: string } = {},
): string {
  const { lang = 'ru' } = options
  if (!Number.isFinite(bytes) || bytes < 0) {
    return ''
  }
  const units = UNITS[lang] ?? UNITS.en ?? []
  let value = bytes
  let unitIndex = 0
  while (value >= BASE && unitIndex < units.length - 1) {
    value /= BASE
    unitIndex += 1
  }
  const maximumFractionDigits = value >= 100 ? 0 : 1
  return `${formatNumber(value, { lang, maximumFractionDigits })}\u00A0${units[unitIndex] ?? ''}`
}
