import { describe, expect, it } from 'vitest'

import {
  formatClock,
  formatDate,
  formatDateTime,
  formatDuration,
  formatLogTimestamp,
  formatNumber,
  formatPercent,
  formatPlural,
  formatRelativeTime,
  formatSize,
  formatTime,
  formatVolumeSize,
  parseVolumeSize,
} from '@/shared/lib/format'

// Неразрывный пробел — разделитель групп и между числом и единицей
const NBSP = '\u00A0'

describe('formatNumber', () => {
  it('русская локаль: запятая в дробях, группы разрядов не разделяются (12.6.3)', () => {
    expect(formatNumber(1234.5)).toBe('1234,5')
    expect(formatNumber(0.25)).toBe('0,25')
  })

  it('крупные количества — с неразрывным разделителем групп по явному запросу', () => {
    expect(formatNumber(1234.5, { grouping: true })).toBe(`1${NBSP}234,5`)
    expect(formatNumber(100000, { grouping: true })).toBe(`100${NBSP}000`)
  })

  it('английская локаль: точка в дробях, без групп', () => {
    expect(formatNumber(1234.5, { lang: 'en' })).toBe('1234.5')
    expect(formatNumber(1234.5, { lang: 'en', grouping: true })).toBe('1,234.5')
  })

  it('ограничение дробной части', () => {
    expect(formatNumber(7.94, { maximumFractionDigits: 1 })).toBe('7,9')
    expect(formatNumber(11, { maximumFractionDigits: 1 })).toBe('11')
  })

  it('не число — пустая строка', () => {
    expect(formatNumber(Number.NaN)).toBe('')
  })

  it('процент — число без групп и знак процента', () => {
    expect(formatPercent(0.543)).toBe('54%')
    expect(formatPercent(0.0543)).toBe('5%')
  })
})

describe('formatSize', () => {
  it('двоичные единицы: КБ, МБ, ГБ (12.6.3)', () => {
    expect(formatSize(0)).toBe(`0${NBSP}Б`)
    expect(formatSize(512)).toBe(`512${NBSP}Б`)
    expect(formatSize(3 * 1024)).toBe(`3${NBSP}КБ`)
    expect(formatSize(Math.round(11.9 * 1024 ** 3))).toBe(`11,9${NBSP}ГБ`)
    expect(formatSize(126 * 1024 ** 2)).toBe(`126${NBSP}МБ`)
    expect(formatSize(1024 ** 4)).toBe(`1${NBSP}ТБ`)
  })

  it('английские подписи единиц', () => {
    expect(formatSize(Math.round(11.9 * 1024 ** 3), { lang: 'en' })).toBe(
      `11.9${NBSP}GB`,
    )
  })

  it('отрицательное и нечисловое — пустая строка', () => {
    expect(formatSize(-1)).toBe('')
    expect(formatSize(Number.NaN)).toBe('')
  })
})

describe('parseVolumeSize, formatVolumeSize', () => {
  it('разбирает единицы sbx без учёта регистра и пробела между числом и единицей', () => {
    expect(parseVolumeSize('2g')).toBe(2 * 1024 ** 3)
    expect(parseVolumeSize('512mb')).toBe(512 * 1024 ** 2)
    expect(parseVolumeSize('1.5 GB')).toBe(1.5 * 1024 ** 3)
    expect(parseVolumeSize('2K')).toBe(2 * 1024)
    expect(parseVolumeSize('512b')).toBe(512)
    expect(parseVolumeSize('1T')).toBe(1024 ** 4)
    expect(parseVolumeSize('0,5g')).toBe(0.5 * 1024 ** 3)
  })

  it('неразборное значение — null и как есть', () => {
    expect(parseVolumeSize('')).toBeNull()
    expect(parseVolumeSize('big')).toBeNull()
    expect(parseVolumeSize('2x')).toBeNull()
    expect(parseVolumeSize('g2')).toBeNull()
    expect(formatVolumeSize('big')).toBe('big')
  })

  it('форматирует по языку интерфейса, как размеры файлов', () => {
    expect(formatVolumeSize('2g')).toBe(`2${NBSP}ГБ`)
    expect(formatVolumeSize('512mb')).toBe(`512${NBSP}МБ`)
    expect(formatVolumeSize('1.5 GB')).toBe(`1,5${NBSP}ГБ`)
    expect(formatVolumeSize('512b')).toBe(`512${NBSP}Б`)
    expect(formatVolumeSize('2g', { lang: 'en' })).toBe(`2${NBSP}GB`)
    expect(formatVolumeSize('512mb', { lang: 'en' })).toBe(`512${NBSP}MB`)
    expect(formatVolumeSize('1.5 GB', { lang: 'en' })).toBe(`1.5${NBSP}GB`)
  })
})

// Несколько единиц подряд Intl склеивает по списочному образцу, а он зависит от
// версии ICU сборки Node: Windows даёт «4 hr, 5 min», Ubuntu — «4 hr 5 min»;
// пробел перед второй единицей — то NBSP, то узкий NBSP. Сравниваются
// нормализованные строки: любые пробелы — обычные, запятые убраны.
function units(value: string): string {
  return value
    .replace(/[\u00A0\u202F\u2009]/g, ' ')
    .replace(/,\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

describe('formatDuration', () => {
  it('малые доли — десятыми секунды (как в макете)', () => {
    expect(formatDuration(0.1)).toBe(`0,1${NBSP}с`)
    expect(formatDuration(7.94)).toBe(`7,9${NBSP}с`)
    expect(formatDuration(7)).toBe(`7${NBSP}с`)
  })

  it('целые секунды и минуты через Intl.DurationFormat', () => {
    expect(formatDuration(38)).toBe(`38${NBSP}с`)
    expect(units(formatDuration(92))).toBe('1 мин 32 с')
    expect(units(formatDuration(245))).toBe('4 мин 5 с')
    expect(formatDuration(180)).toBe(`3${NBSP}мин`)
  })

  it('часы и сутки', () => {
    expect(units(formatDuration(14700))).toBe('4 ч 5 мин')
    expect(formatDuration(14400)).toBe(`4${NBSP}ч`)
    expect(units(formatDuration(2 * 86400 + 3 * 3600))).toBe('2 дн. 3 ч')
  })

  it('английские единицы', () => {
    expect(formatDuration(38, { lang: 'en' })).toBe(`38${NBSP}sec`)
    expect(units(formatDuration(14700, { lang: 'en' }))).toBe('4 hr 5 min')
  })

  it('отрицательное и нечисловое — пустая строка', () => {
    expect(formatDuration(-1)).toBe('')
    expect(formatDuration(Number.NaN)).toBe('')
  })
})

describe('formatClock', () => {
  it('таймер минуты:секунды', () => {
    expect(formatClock(0)).toBe('00:00')
    expect(formatClock(92)).toBe('01:32')
  })

  it('свыше часа — часы', () => {
    expect(formatClock(3723)).toBe('1:02:03')
  })
})

describe('formatLogTimestamp', () => {
  it('отметка журнала мм:сс,д', () => {
    expect(formatLogTimestamp(12.9)).toBe('00:12.9')
    expect(formatLogTimestamp(75.44)).toBe('01:15.4')
  })
})

describe('formatDate, formatTime, formatDateTime', () => {
  const date = new Date(2026, 11, 14, 14, 5, 9)

  it('русская локаль: 14.12.2026 и 24-часовое время', () => {
    expect(formatDate(date)).toBe('14.12.2026')
    expect(formatTime(date)).toBe('14:05')
    expect(formatTime(date, { seconds: true })).toBe('14:05:09')
    expect(formatDateTime(date)).toBe(`14.12.2026${NBSP}14:05`)
  })

  it('английская локаль — по правилам языка; время всегда 24-часовое', () => {
    expect(formatDate(date, { lang: 'en' })).toBe('12/14/2026')
    expect(formatTime(date, { lang: 'en' })).toBe('14:05')
  })
})

describe('formatRelativeTime', () => {
  const now = new Date(2026, 11, 14, 12, 0, 0)

  it('давность по правилам языка (Intl.RelativeTimeFormat)', () => {
    expect(
      formatRelativeTime(new Date(now.getTime() - 12 * 1000), { now }),
    ).toBe('12 секунд назад')
    expect(
      formatRelativeTime(new Date(now.getTime() - 2 * 3600 * 1000), { now }),
    ).toBe('2 часа назад')
    expect(
      formatRelativeTime(new Date(now.getTime() - 3 * 86400 * 1000), { now }),
    ).toBe('3 дня назад')
  })

  it('английская локаль', () => {
    expect(
      formatRelativeTime(new Date(now.getTime() - 2 * 3600 * 1000), {
        lang: 'en',
        now,
      }),
    ).toBe('2 hours ago')
  })

  it('старше недели — дата', () => {
    const old = new Date(now.getTime() - 10 * 86400 * 1000)
    expect(formatRelativeTime(old, { now })).toBe('04.12.2026')
  })
})

describe('formatPlural', () => {
  const fileRu = { one: 'файл', few: 'файла', many: 'файлов', other: 'файла' }

  it('русские формы: 1 файл, 2 файла, 5 файлов', () => {
    expect(formatPlural(1, fileRu)).toBe(`1${NBSP}файл`)
    expect(formatPlural(2, fileRu)).toBe(`2${NBSP}файла`)
    expect(formatPlural(5, fileRu)).toBe(`5${NBSP}файлов`)
    expect(formatPlural(21, fileRu)).toBe(`21${NBSP}файл`)
    expect(formatPlural(11, fileRu)).toBe(`11${NBSP}файлов`)
    expect(formatPlural(0, fileRu)).toBe(`0${NBSP}файлов`)
  })

  it('английские формы: 1 file, 2 files', () => {
    const fileEn = { one: 'file', other: 'files' }
    expect(formatPlural(1, fileEn, { lang: 'en' })).toBe(`1${NBSP}file`)
    expect(formatPlural(2, fileEn, { lang: 'en' })).toBe(`2${NBSP}files`)
  })

  it('проверки — как в 12.6.3: 1 проверка, 2 проверки, 5 проверок', () => {
    const check = {
      one: 'проверка',
      few: 'проверки',
      many: 'проверок',
      other: 'проверки',
    }
    expect(formatPlural(1, check)).toBe(`1${NBSP}проверка`)
    expect(formatPlural(2, check)).toBe(`2${NBSP}проверки`)
    expect(formatPlural(5, check)).toBe(`5${NBSP}проверок`)
    expect(formatPlural(19, check)).toBe(`19${NBSP}проверок`)
  })
})
