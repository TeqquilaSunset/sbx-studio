// Единая точка смены оформления (FR-APP-01): тема, акцент, язык применяются
// сразу и сохраняются в настройках ядра одним PATCH-запросом. Локального
// несохранённого состояния нет: после перезагрузки значения приходят с сервера.

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { useAccent, useTheme } from '@/shared/lib/theme-context'
import { useLanguage, type SupportedLanguage } from '@/shared/lib/language'

/** Смена оформления с сохранением; ошибки PATCH не отменяют применение */
export function useAppearanceActions(): {
  setTheme: (theme: Settings['theme']) => void
  setAccent: (accent: Settings['accent']) => void
  setLanguage: (language: SupportedLanguage) => void
  /** Ошибка сохранения последнего изменения; null — ошибок нет */
  error: Error | null
  /** Сбросить ошибку после показа */
  resetError: () => void
} {
  const { setTheme: applyTheme } = useTheme()
  const { setAccent: applyAccent } = useAccent()
  const { setLanguage: applyLanguage } = useLanguage()
  const update = useUpdateSettings()

  return {
    setTheme(theme) {
      applyTheme(theme)
      update.mutate({ theme })
    },
    setAccent(accent) {
      applyAccent(accent)
      update.mutate({ accent })
    },
    setLanguage(language) {
      applyLanguage(language)
      update.mutate({ language })
    },
    error: update.error,
    resetError: () => {
      update.reset()
    },
  }
}
