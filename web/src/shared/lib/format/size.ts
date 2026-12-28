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

/** Единицы записи размера тома sbx («2g», «512mb», «1.5 GB») — двоичные, как у formatSize */
const VOLUME_UNITS: Record<string, number> = {
  b: 1,
  k: BASE,
  kb: BASE,
  m: BASE ** 2,
  mb: BASE ** 2,
  g: BASE ** 3,
  gb: BASE ** 3,
  t: BASE ** 4,
  tb: BASE ** 4,
}

const VOLUME_SIZE_RE = /^(\d+(?:[.,]\d+)?)\s*(b|kb|k|mb|m|gb|g|tb|t)$/i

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

/** Разбор размера тома в записи sbx («2g», «512mb», «1.5 GB») в байты; неразборное — null */
export function parseVolumeSize(value: string): number | null {
  const match = VOLUME_SIZE_RE.exec(value.trim())
  if (!match) {
    return null
  }
  const amount = Number((match[1] ?? '').replace(',', '.'))
  const multiplier = VOLUME_UNITS[(match[2] ?? '').toLowerCase()]
  if (!Number.isFinite(amount) || multiplier === undefined) {
    return null
  }
  return amount * multiplier
}

/** Размер тома по языку интерфейса, как размеры файлов; неразборное значение — как есть */
export function formatVolumeSize(
  value: string,
  options: { lang?: string } = {},
): string {
  const bytes = parseVolumeSize(value)
  return bytes === null ? value : formatSize(bytes, options)
}
