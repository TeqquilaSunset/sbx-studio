// Перевод кодов ошибок и предупреждений ядра в тексты пользователя.
// Коды лежат в словарях network и images плоскими ключами верхнего уровня
// (код содержит точки, поэтому поиск идёт с keySeparator: false); тексты
// параметров подставляются i18next. Неизвестный код — нейтральная строка.

import type { i18n as I18nInstance } from 'i18next'

import type { ErrorDetail } from '@/shared/api/contracts'

const PLACE_KEYS = ['file', 'key', 'line', 'column'] as const

/** Текст одной подробности по коду и параметрам */
export function issueText(
  i18n: I18nInstance,
  issue: Pick<ErrorDetail, 'code' | 'params'>,
  namespaces: string[] = ['network'],
): string {
  const params: Record<string, unknown> = { ...(issue.params ?? {}) }
  for (const key of PLACE_KEYS) {
    const value = (issue as ErrorDetail)[key]
    if (value != null && params[key] === undefined) {
      params[key] = value
    }
  }
  // Запасные слои: operations (коды действий ядра: sbx.*, image.*, …), затем
  // common (каркасные коды и прочие переводы)
  for (const ns of [...namespaces, 'operations', 'common']) {
    if (i18n.exists(issue.code, { ns, keySeparator: false, ...params })) {
      return i18n.t(issue.code, { ns, keySeparator: false, ...params })
    }
  }
  // Заглушка ищется в словарях экрана, затем в common: в skills/volumes/
  // sandboxes собственного unknownCode нет, и без common вышел бы ключ
  for (const ns of [...namespaces, 'common']) {
    if (i18n.exists('unknownCode', { ns, keySeparator: false })) {
      return i18n.t('unknownCode', {
        ns,
        keySeparator: false,
        code: issue.code,
      })
    }
  }
  return issue.code
}

/** Текст подсказки подробности; неизвестный код — нейтральная строка */
export function issueHintText(
  i18n: I18nInstance,
  hint: string,
  namespace: string = 'network',
): string {
  // Запасные слои: operations, затем common (включая cli.*.action)
  for (const ns of [namespace, 'operations', 'common']) {
    if (i18n.exists(hint, { ns, keySeparator: false })) {
      return i18n.t(hint, { ns, keySeparator: false })
    }
  }
  for (const ns of [namespace, 'common']) {
    if (i18n.exists('unknownHint', { ns, keySeparator: false })) {
      return i18n.t('unknownHint', { ns, keySeparator: false, code: hint })
    }
  }
  return hint
}
