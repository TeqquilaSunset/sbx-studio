// Перевод кодов ошибок и предупреждений ядра в тексты пользователя.
// Коды лежат в словарях network и images плоскими ключами верхнего уровня
// (код содержит точки, поэтому поиск идёт с keySeparator: false); тексты
// параметров подставляются i18next. Неизвестный код — нейтральная строка.

import type { i18n as I18nInstance } from 'i18next'

import type { LibraryIssue } from '@/features/images/api-types'

const PARAM_KEYS = ['file', 'key', 'line', 'column'] as const

/** Текст одной подробности по коду и параметрам */
export function issueText(
  i18n: I18nInstance,
  issue: Pick<LibraryIssue, 'code' | 'params'>,
  namespaces: string[] = ['network'],
): string {
  const params: Record<string, string | number> = { ...(issue.params ?? {}) }
  for (const key of PARAM_KEYS) {
    const value = (issue as LibraryIssue)[key]
    if (value !== undefined && value !== null && params[key] === undefined) {
      params[key] = value
    }
  }
  for (const ns of namespaces) {
    if (i18n.exists(issue.code, { ns, keySeparator: false, ...params })) {
      return i18n.t(issue.code, { ns, keySeparator: false, ...params })
    }
  }
  return i18n.t('errors.unknownCode', {
    ns: namespaces[0],
    keySeparator: false,
    code: issue.code,
  })
}

/** Текст подсказки подробности; неизвестный код — нейтральная строка */
export function issueHintText(
  i18n: I18nInstance,
  hint: string,
  namespace: string = 'network',
): string {
  if (!i18n.exists(hint, { ns: namespace, keySeparator: false })) {
    return i18n.t('errors.unknownHint', {
      ns: namespace,
      keySeparator: false,
      code: hint,
    })
  }
  return i18n.t(hint, { ns: namespace, keySeparator: false })
}
