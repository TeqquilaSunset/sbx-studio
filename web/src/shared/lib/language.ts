/*
   Язык интерфейса (T-1.7.5, FR-APP-01). Реактивность даёт react-i18next:
   компоненты с useTranslation перерисовываются на languageChanged. Атрибут
   lang на html обновляется при смене (12.12.5).
*/
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import {
  changeLanguage,
  DEFAULT_LANGUAGE,
  type SupportedLanguage,
} from '@/app/i18n'

export type { SupportedLanguage }

export function useLanguage(): {
  language: SupportedLanguage
  setLanguage: (language: SupportedLanguage) => void
} {
  const { i18n } = useTranslation()
  const language = (i18n.resolvedLanguage ??
    DEFAULT_LANGUAGE) as SupportedLanguage
  const setLanguage = useCallback((next: SupportedLanguage) => {
    void changeLanguage(next)
  }, [])
  return { language, setLanguage }
}

/** Локаль активного интерфейса — для Intl-форматеров shared/lib/format */
export function useLocale(): string {
  const { i18n } = useTranslation()
  return i18n.language
}
