// Форматирование через Intl по правилам языка (10.10.3). Числа, даты
// и длительности нигде не собираются конкатенацией.

import { useTranslation } from 'react-i18next'

const durationParts = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return { hours, minutes, seconds }
}

const two = new Intl.NumberFormat('en-US', {
  minimumIntegerDigits: 2,
  useGrouping: false,
})

/** Длительность «м:ss» или «ч:мм:ss» — моноширинно с табличными цифрами */
export function formatDuration(ms: number): string {
  const { hours, minutes, seconds } = durationParts(ms)
  if (hours > 0) return `${hours}:${two.format(minutes)}:${two.format(seconds)}`
  return `${minutes}:${two.format(seconds)}`
}

/** Число для скорости — единица подставляется из словаря рядом */
export function formatRateValue(rate: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
    rate,
  )
}

/** Локаль активного интерфейса */
export function useLocale(): string {
  const { i18n } = useTranslation()
  return i18n.language
}

export function formatDateTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(iso))
}

export function formatTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: 'medium' }).format(
    new Date(iso),
  )
}

export function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value)
}

/** Подписи единиц размера — из словаря, не из кода */
export interface ByteUnits {
  byte: string
  kb: string
  mb: string
  gb: string
}

/** Размер файла «1,2 МБ» — по правилам языка */
export function formatBytes(
  bytes: number,
  locale: string,
  units: ByteUnits,
): string {
  if (bytes < 1024) return `${formatNumber(bytes, locale)} ${units.byte}`
  const names = [units.kb, units.mb, units.gb]
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < names.length - 1) {
    value /= 1024
    unit += 1
  }
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  }).format(value)
  return `${formatted} ${names[unit]}`
}
