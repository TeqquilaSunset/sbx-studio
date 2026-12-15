// Проверенная версия sbx (FR-GEN-12, T-2.1.14): при версии вне проверенного
// диапазона часть функций скрыта и перечислена по ссылке. Хук читает
// состояние окружения и отдаёт признаки для сокрытия кнопок в других пакетах.

import { useHealth } from '@/features/diagnostics/use-health'

/** Функция, скрытая при версии sbx вне проверенного диапазона */
export interface VersionFeature {
  id: string
  /** Ключ подписи в словаре shell */
  labelKey: string
}

/** Что скрыто для версии 0.1: сборка китов v3 и импорт таров */
export const UNVERIFIED_HIDDEN_FEATURES: readonly VersionFeature[] = [
  { id: 'kit-build-v3', labelKey: 'versionFeatures.kitBuildV3' },
  { id: 'tar-import', labelKey: 'versionFeatures.tarImport' },
]

export interface VerifiedVersionState {
  /** Версия sbx в проверенном диапазоне (или ещё не известно — не скрываем) */
  verified: boolean
  version: string | null
  range: string | null
  /** Скрытые функции; пусто, когда версия проверена */
  hiddenFeatures: readonly VersionFeature[]
}

/** Признак проверенной версии sbx из состояния окружения */
export function useVerifiedVersion(): VerifiedVersionState {
  const health = useHealth()
  const sbx = health.data?.sbx ?? null
  const verified = sbx?.verified !== false
  return {
    verified,
    version: sbx?.clientVersion ?? null,
    range: sbx?.verifiedRange ?? null,
    hiddenFeatures: verified ? [] : UNVERIFIED_HIDDEN_FEATURES,
  }
}
