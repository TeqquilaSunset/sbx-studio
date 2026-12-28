// Описания настроек sbx на языке интерфейса (FR-SET-01, T-3.12.31): ключ
// настройки переводится в ключ словаря settings; для неизвестного ключа
// (будущие версии sbx) показывается описание из API как есть.

import i18next from 'i18next'
import type { TFunction } from 'i18next'

/** Ключ словаря для описания настройки: точки и прочие знаки, кроме букв, цифр,
 *  `_` и `-`, заменяются на `_` (i18next трактует точку как вложенность) */
export function settingDescriptionKey(key: string): string {
  return `sbxSettings.descriptions.${key.replace(/[^A-Za-z0-9_-]/g, '_')}`
}

/** Перевод описания настройки; нет перевода — описание из API как есть */
export function settingDescription(
  t: TFunction<'settings'>,
  key: string,
  fallback: string,
): string {
  const dictionaryKey = settingDescriptionKey(key)
  return i18next.exists(dictionaryKey, { ns: 'settings' })
    ? t(dictionaryKey, { ns: 'settings' })
    : fallback
}

/** Короткая подпись настройки для переключателя; нет — описание целиком */
export function settingLabel(
  t: TFunction<'settings'>,
  key: string,
  fallback: string,
): string {
  const dictionaryKey = `sbxSettings.settingLabel.${key.replace(/[^A-Za-z0-9_-]/g, '_')}`
  if (i18next.exists(dictionaryKey, { ns: 'settings' })) {
    return t(dictionaryKey, { ns: 'settings' })
  }
  return settingDescription(t, key, fallback)
}
