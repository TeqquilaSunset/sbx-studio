// Тексты сообщений ядра по коду (12.13): функции без компонентов — их
// используют карточки ошибок, списки операций и журналы. Коды лежат в
// operations плоскими ключами (в кодах есть точки), запасной слой — common,
// где переведены все коды ядра, включая каркасные.

import type { i18n as I18nInstance } from 'i18next'

import type { MessageCode, Params } from '@/shared/api/contracts'

const OPERATIONS_NS = 'operations'

/**
 * Текст сообщения ядра по коду; неизвестный код — нейтральная заглушка.
 */
export function messageText(
  i18next: I18nInstance,
  message: MessageCode,
): string {
  const params = message.params ?? {}
  for (const ns of [OPERATIONS_NS, 'common']) {
    const options = { ns, keySeparator: false as const, ...params }
    if (i18next.exists(message.code, options)) {
      return i18next.t(message.code, options)
    }
  }
  return i18next.t('message.unknown', {
    ns: OPERATIONS_NS,
    keySeparator: false,
    code: message.code,
  })
}

/** Текст параметров без кода (OperationStep.detail): «ключ: значение, …» */
export function paramsText(params: Params): string {
  return Object.entries(params)
    .map(([key, value]) =>
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
        ? `${key}: ${value}`
        : `${key}: ${JSON.stringify(value)}`,
    )
    .join(', ')
}

/** Текст подсказки по коду; неизвестный код — нейтральная заглушка */
export function hintText(i18next: I18nInstance, code: string): string {
  for (const ns of [OPERATIONS_NS, 'common']) {
    if (i18next.exists(code, { ns, keySeparator: false })) {
      return i18next.t(code, { ns, keySeparator: false })
    }
  }
  return i18next.t('error.unknownHint', {
    ns: OPERATIONS_NS,
    keySeparator: false,
    code,
  })
}
