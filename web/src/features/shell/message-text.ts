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
  const params = { ...message.params }
  // Класс очереди ядро присылает кодом («render», «sandbox:<имя>») — переводим
  if (typeof params.queueClass === 'string') {
    params.queueClass = queueLabel(i18next, params.queueClass)
  }
  // Адрес агента может быть неизвестен (null): тогда называем песочницу
  if (message.code === 'launch.server_not_ready') {
    const address = params.address
    if (typeof address !== 'string' || address === '') {
      return i18next.t('launch.server_not_ready_sandbox', {
        ns: 'common',
        keySeparator: false as const,
        ...params,
      })
    }
  }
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

/**
 * Подпись класса очереди: базовый класс — из словаря (`queueNames`), объект
 * после двоеточия — как есть (`sandbox:<имя>`); неизвестный класс — его код.
 */
export function queueLabel(i18next: I18nInstance, queueClass: string): string {
  const separator = queueClass.indexOf(':')
  const name = separator === -1 ? queueClass : queueClass.slice(0, separator)
  const object = separator === -1 ? '' : queueClass.slice(separator + 1)
  const key = `queueNames.${name}`
  const label = i18next.exists(key, { ns: OPERATIONS_NS })
    ? i18next.t(key, { ns: OPERATIONS_NS })
    : name
  return object === '' ? label : `${label}: ${object}`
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
export function hintText(
  i18next: I18nInstance,
  code: string,
  params: Record<string, unknown> = {},
): string {
  for (const ns of [OPERATIONS_NS, 'common']) {
    if (i18next.exists(code, { ns, keySeparator: false })) {
      return i18next.t(code, { ns, keySeparator: false, ...params })
    }
  }
  return i18next.t('error.unknownHint', {
    ns: OPERATIONS_NS,
    keySeparator: false,
    code,
  })
}
