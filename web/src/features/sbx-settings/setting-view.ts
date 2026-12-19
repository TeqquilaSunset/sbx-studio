// Представление значений и подписей таблицы настроек sbx (FR-SET-01):
// bool — «да/нет», числа — Intl по языку интерфейса, строка — как есть
// (значение с маской показывается маской), json — компактная запись.
// Подписи типов и источников — словарь с запасным текстом по коду.

import type { TFunction } from 'i18next'

import type { SbxSetting } from '@/shared/api/domains/sbx-settings'

/** Маска учётных данных, которую ядро подставляет вместо пароля (FR-SET-05) */
export const CREDENTIALS_MASK = '••••••'

/** Учётные данные в адресе: scheme://user:password@… (в том числе внутри JSON) */
export const CREDENTIALS_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^/@\s]+:[^/@\s]+@/i

/** Карточки, значения которых sbx хранит на диске в открытом виде */
export const PLAINTEXT_CARDS = new Set(['proxy', 'proxy_exclusions'])

/** Текст значения для таблицы; json — компактная запись одной строкой */
export function settingValueText(
  setting: SbxSetting,
  t: TFunction,
  locale: string,
): string {
  const value = setting.value
  switch (setting.type) {
    case 'bool':
      return value === true
        ? t('sbxSettings.valueYes')
        : t('sbxSettings.valueNo')
    case 'int':
    case 'float': {
      if (typeof value !== 'number') return valueText(value)
      return new Intl.NumberFormat(locale).format(value)
    }
    default:
      return valueText(value)
  }
}

/** Текст произвольного значения: json — компактно, пустое — тире */
export function valueText(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (typeof value === 'string') return value === '' ? '—' : value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value)
}

/** Значение в виде текста для поля диалога: json — с отступами */
export function draftText(setting: SbxSetting): string {
  const value = setting.value
  if (setting.type === 'json') {
    return value === undefined || value === null
      ? ''
      : JSON.stringify(value, null, 2)
  }
  if (value === undefined || value === null) return ''
  return String(value)
}

/** Подпись типа настройки: словарь, неизвестный тип — его код */
export function typeLabel(type: SbxSetting['type'], t: TFunction): string {
  const key = `sbxSettings.type.${type}`
  if (t(key, { ns: 'settings' }) !== key) {
    return t(key, { ns: 'settings' })
  }
  return t('sbxSettings.typeFallback', { ns: 'settings', type })
}

/** Подпись источника значения: словарь, неизвестный источник — его код */
export function sourceLabel(source: string, t: TFunction): string {
  const key = `sbxSettings.source.${source}`
  if (t(key, { ns: 'settings' }) !== key) {
    return t(key, { ns: 'settings' })
  }
  return t('sbxSettings.sourceFallback', { ns: 'settings', source })
}

/** Чей это источник для пояснения заблокированной настройки */
export function lockedHint(setting: SbxSetting, t: TFunction): string {
  if (setting.envVar) {
    return t('sbxSettings.lockedHintEnv', {
      ns: 'settings',
      envVar: setting.envVar,
    })
  }
  return t('sbxSettings.lockedHint', {
    ns: 'settings',
    source: sourceLabel(setting.source, t),
  })
}

/** Есть ли в значении (в любой форме) учётные данные или маска */
export function containsCredentials(serialized: string): boolean {
  return (
    CREDENTIALS_PATTERN.test(serialized) ||
    serialized.includes(CREDENTIALS_MASK)
  )
}
