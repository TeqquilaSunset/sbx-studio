import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import en from '@/locales/en.json'
import enCommon from '@/locales/en/common.json'
import enUi from '@/locales/en/ui.json'
import ru from '@/locales/ru.json'
import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'

const SUPPORTED_LANGUAGES = ['ru', 'en'] as const
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number]
export const DEFAULT_LANGUAGE: SupportedLanguage = 'ru'

export const NAMESPACES = ['translation', 'common', 'ui'] as const

/**
   Язык по умолчанию — из <html lang> (NFR-L10N-01: оболочка ставит язык ОС).
   Инициализация синхронная: словари — статический импорт, без сети; вспышки
   непереведённого текста нет.
*/
function initialLanguage(): SupportedLanguage {
  const lang = document.documentElement.lang.slice(0, 2).toLowerCase()
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(lang)
    ? (lang as SupportedLanguage)
    : DEFAULT_LANGUAGE
}

void i18n.use(initReactI18next).init({
  resources: {
    ru: { translation: ru, common: ruCommon, ui: ruUi },
    en: { translation: en, common: enCommon, ui: enUi },
  },
  lng: initialLanguage(),
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: [...SUPPORTED_LANGUAGES],
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
})

/*
   Необязательные пространства имён других исполнителей (shell.json,
   operations.json…): подставляются, если файл появился в каталоге. Glob
   разрешается при сборке, сети нет.
*/
const optionalDictionaries = import.meta.glob<{
  default: Record<string, unknown>
}>('../locales/*/*.json', { eager: true })

for (const [path, dictionary] of Object.entries(optionalDictionaries)) {
  const match = /\/locales\/(ru|en)\/([a-z][a-z-]*)\.json$/.exec(path)
  if (!match) {
    continue
  }
  const [, language, namespace] = match
  if (!language || !namespace || namespace === 'common' || namespace === 'ui') {
    continue // общие словари уже подключены статическим импортом
  }
  i18n.addResourceBundle(language, namespace, dictionary.default, true, true)
}

/** Смена языка без перезагрузки; атрибут lang обновляется (12.12.5) */
export function changeLanguage(language: SupportedLanguage): Promise<void> {
  document.documentElement.lang = language
  return i18n.changeLanguage(language).then(() => undefined)
}

export { i18n }
