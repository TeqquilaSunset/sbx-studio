// Заголовок шага операции хранилища: код из operations/common, иначе id шага
// (незнакомый id не ломает экран — показываем его как есть).

import type { i18n as I18nInstance } from 'i18next'

import type { OperationStep } from '@/shared/api/contracts'

export function storeStepTitle(
  step: OperationStep,
  i18n: I18nInstance,
): string {
  const title = step.title
  if (title?.code) {
    const params = title.params ?? {}
    for (const ns of ['operations', 'common']) {
      if (i18n.exists(title.code, { ns, keySeparator: false, ...params })) {
        return i18n.t(title.code, { ns, keySeparator: false, ...params })
      }
    }
  }
  return step.id
}
