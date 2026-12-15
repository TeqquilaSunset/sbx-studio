/*
   Дата и время через Intl (NFR-L10N-04, 12.6.3): 24-часовое время,
   в русской локали дата «14.12.2026»; между датой и временем —
   неразрывный пробел. Давность — Intl.RelativeTimeFormat.
*/

interface DateTimeOptions {
  lang?: string
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

function dateFormatter(lang: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(lang, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

function timeFormatter(
  lang: string,
  withSeconds: boolean,
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(lang, {
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hourCycle: 'h23',
  })
}

/** Дата: «14.12.2026» в ru, «12/14/2026» в en */
export function formatDate(date: Date, options: DateTimeOptions = {}): string {
  const { lang = 'ru' } = options
  return dateFormatter(lang).format(date)
}

/** Время: «14:05» или «14:05:09», всегда 24-часовое */
export function formatTime(
  date: Date,
  options: DateTimeOptions & { seconds?: boolean } = {},
): string {
  const { lang = 'ru', seconds = false } = options
  return timeFormatter(lang, seconds).format(date)
}

/** Дата и время одной строкой: «14.12.2026 14:05» */
export function formatDateTime(
  date: Date,
  options: DateTimeOptions = {},
): string {
  const { lang = 'ru' } = options
  return `${formatDate(date, { lang })}\u00A0${formatTime(date, { lang })}`
}

const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>()

function relativeFormatter(lang: string): Intl.RelativeTimeFormat {
  let formatter = relativeFormatters.get(lang)
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' })
    relativeFormatters.set(lang, formatter)
  }
  return formatter
}

/** Давность: «12 секунд назад», «2 часа назад»; старше недели — дата */
export function formatRelativeTime(
  date: Date,
  options: DateTimeOptions & { now?: Date } = {},
): string {
  const { lang = 'ru', now = new Date() } = options
  const elapsed = now.getTime() - date.getTime()
  const formatter = relativeFormatter(lang)
  if (elapsed < MINUTE) {
    return formatter.format(-Math.round(elapsed / SECOND), 'second')
  }
  if (elapsed < HOUR) {
    return formatter.format(-Math.round(elapsed / MINUTE), 'minute')
  }
  if (elapsed < DAY) {
    return formatter.format(-Math.round(elapsed / HOUR), 'hour')
  }
  if (elapsed < WEEK) {
    return formatter.format(-Math.round(elapsed / DAY), 'day')
  }
  return formatDate(date, { lang })
}
