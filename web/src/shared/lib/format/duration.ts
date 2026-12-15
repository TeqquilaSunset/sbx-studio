/*
   Длительность и таймеры (12.6.3): доли секунды — десятыми («7,9 с»),
   целые части — через Intl.DurationFormat («4 ч 5 мин»); таймеры — циферблатом
   «01:32», отметки журнала — «00:12.9». Между числом и единицей —
   неразрывный пробел.
*/
import { formatNumber } from '@/shared/lib/format/number'

interface DurationLike {
  days?: number
  hours?: number
  minutes?: number
  seconds?: number
}

interface DurationFormatter {
  format(duration: DurationLike): string
}

const SECOND_UNIT: Record<string, string> = { ru: 'с', en: 'sec' }

const durationFormatters = new Map<string, DurationFormatter>()

function getDurationFormatter(lang: string): DurationFormatter | null {
  const ctor = (
    Intl as unknown as {
      DurationFormat?: new (lang: string) => DurationFormatter
    }
  ).DurationFormat
  if (!ctor) {
    return null
  }
  let formatter = durationFormatters.get(lang)
  if (!formatter) {
    formatter = new ctor(lang)
    durationFormatters.set(lang, formatter)
  }
  return formatter
}

function wholeDuration(parts: DurationLike, lang: string): string {
  const formatter = getDurationFormatter(lang)
  if (formatter) {
    // DurationFormat ставит обычный пробел; по 12.6.3 нужен неразрывный
    return formatter.format(parts).replace(/ /g, '\u00A0')
  }
  // Запасной путь без Intl.DurationFormat: те же единицы, что в 12.6.3
  const ru = lang.toLowerCase().startsWith('ru')
  const hour = ru ? 'ч' : 'hr'
  const minute = ru ? 'мин' : 'min'
  const segments: string[] = []
  if (parts.days) {
    segments.push(`${parts.days} ${ru ? 'дн.' : 'd'}`)
  }
  if (parts.hours) {
    segments.push(`${parts.hours}\u00A0${hour}`)
  }
  if (parts.minutes) {
    segments.push(`${parts.minutes}\u00A0${minute}`)
  }
  if (parts.seconds) {
    segments.push(`${parts.seconds}\u00A0${SECOND_UNIT[lang] ?? 's'}`)
  }
  return segments.join(' ')
}

function withUnit(value: string, lang: string): string {
  return `${value}\u00A0${SECOND_UNIT[lang] ?? 's'}`
}

/** Длительность: «0,1 с», «38 с», «1 мин 32 с», «4 ч 5 мин», «2 дн. 3 ч» */
export function formatDuration(
  seconds: number,
  options: { lang?: string } = {},
): string {
  const { lang = 'ru' } = options
  if (!Number.isFinite(seconds) || seconds < 0) {
    return ''
  }
  if (seconds < 10) {
    return withUnit(
      formatNumber(seconds, { lang, maximumFractionDigits: 1 }),
      lang,
    )
  }
  const total = Math.floor(seconds)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  if (days > 0) {
    return wholeDuration({ days, hours, minutes, seconds: rest }, lang)
  }
  if (hours > 0) {
    return wholeDuration({ hours, minutes, seconds: rest }, lang)
  }
  if (minutes > 0) {
    return wholeDuration({ minutes, seconds: rest }, lang)
  }
  return wholeDuration({ seconds: rest }, lang)
}

/** Таймер операции: «01:32», свыше часа — «1:02:03» */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return ''
  }
  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  const minutePart = String(minutes).padStart(2, '0')
  const secondPart = String(rest).padStart(2, '0')
  return hours > 0
    ? `${hours}:${minutePart}:${secondPart}`
    : `${minutePart}:${secondPart}`
}

/** Отметка строки журнала: «00:12.9» */
export function formatLogTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return ''
  }
  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  const tenth = Math.floor((seconds - total) * 10)
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}.${tenth}`
}
