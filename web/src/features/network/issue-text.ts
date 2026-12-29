// Перевод кодов ошибок и предупреждений ядра в тексты пользователя.
// Коды лежат в словарях network и images плоскими ключами верхнего уровня
// (код содержит точки, поэтому поиск идёт с keySeparator: false); тексты
// параметров подставляются i18next. Неизвестный код — нейтральная строка.

import type { i18n as I18nInstance } from 'i18next'

import type { ErrorDetail } from '@/shared/api/contracts'

const PLACE_KEYS = ['file', 'key', 'line', 'column'] as const

/** Коды причины сбоя учётных данных хранилища: `store.credential_reason.<reason>` */
const CREDENTIAL_REASONS: readonly string[] = [
  'os_store_unavailable',
  'sbx_unavailable',
  'access_denied',
  'unknown',
]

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

/** Текст причины сбоя учётных данных хранилища отдельной строкой; нет причины — null */
export function issueReasonText(
  i18n: I18nInstance,
  issue: Pick<ErrorDetail, 'code' | 'params'>,
  namespaces: string[] = ['network'],
): string | null {
  if (issue.code !== 'store.credential_failed') return null
  const raw = issue.params?.reason
  const reason =
    typeof raw === 'string' && CREDENTIAL_REASONS.includes(raw)
      ? raw
      : 'unknown'
  const key = `store.credential_reason.${reason}`
  for (const ns of [...namespaces, 'common']) {
    if (i18n.exists(key, { ns, keySeparator: false })) {
      return i18n.t(key, { ns, keySeparator: false })
    }
  }
  return null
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
