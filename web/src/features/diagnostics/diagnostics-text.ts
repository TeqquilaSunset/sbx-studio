// Тексты сообщений ядра в пространстве diagnostics (12.13): коды health.* и
// diagnose.* лежат в словаре diagnostics плоскими ключами; запасные слои —
// operations и common, где переведены коды ядра других доменов.

import type { i18n as I18nInstance } from 'i18next'

import type { MessageCode } from '@/shared/api/contracts'

const NAMESPACES = ['diagnostics', 'operations', 'common'] as const

/**
 * Текст сообщения ядра по коду; неизвестный код — нейтральная заглушка.
 */
export function diagnosticsText(
  i18next: I18nInstance,
  message: MessageCode,
  overrideParams?: Record<string, string | number>,
): string {
  const params = { ...message.params, ...overrideParams }
  for (const ns of NAMESPACES) {
    const options = { ns, keySeparator: false as const, ...params }
    if (i18next.exists(message.code, options)) {
      return i18next.t(message.code, options)
    }
  }
  return i18next.t('message.unknown', {
    ns: 'operations',
    keySeparator: false,
    code: message.code,
  })
}

/**
 * Текст сообщения проверки «Доктора»: версия sbx новее проверенной
 * (params.kind === 'newer') показывается отдельным предупреждением с
 * диапазоном проверенных версий, а не общим «вне диапазона»
 */
export function healthMessageText(
  i18next: I18nInstance,
  message: MessageCode,
  overrideParams?: Record<string, string | number>,
): string {
  if (message.params?.kind === 'newer') {
    return diagnosticsText(
      i18next,
      { code: 'health.problem.sbx_version_newer', params: message.params },
      overrideParams,
    )
  }
  return diagnosticsText(i18next, message, overrideParams)
}
