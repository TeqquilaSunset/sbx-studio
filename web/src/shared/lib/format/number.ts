/*
   Числа через Intl (NFR-L10N-04, 12.6.3): в русской локали дробная часть —
   запятая; группы разрядов по умолчанию не разделяются (порты, счётчики,
   технические значения). Для крупных количеств группировку включают явно.
*/

export interface FormatNumberOptions {
  lang?: string
  minimumFractionDigits?: number
  maximumFractionDigits?: number
  /** Группы разрядов; по умолчанию выключены (12.6.3, п. 4) */
  grouping?: boolean
}

const formatters = new Map<string, Intl.NumberFormat>()

function getFormatter(
  lang: string,
  options: FormatNumberOptions,
): Intl.NumberFormat {
  const { grouping, minimumFractionDigits, maximumFractionDigits } = options
  const key = [
    lang,
    grouping === true ? 'g' : '0',
    minimumFractionDigits ?? '',
    maximumFractionDigits ?? '',
  ].join('|')
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(lang, {
      useGrouping: grouping === true,
      ...(minimumFractionDigits === undefined ? {} : { minimumFractionDigits }),
      ...(maximumFractionDigits === undefined ? {} : { maximumFractionDigits }),
    })
    formatters.set(key, formatter)
  }
  return formatter
}

export function formatNumber(
  value: number,
  options: FormatNumberOptions = {},
): string {
  const { lang = 'ru' } = options
  if (!Number.isFinite(value)) {
    return ''
  }
  return getFormatter(lang, options).format(value)
}

export function formatPercent(
  value: number,
  options: { lang?: string } = {},
): string {
  const { lang = 'ru' } = options
  const whole = Math.round(value * 100)
  return `${formatNumber(whole, { lang, grouping: false })}%`
}
