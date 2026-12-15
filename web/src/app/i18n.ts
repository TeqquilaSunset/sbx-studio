import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import enCommon from '@/locales/en/common.json'
import enUi from '@/locales/en/ui.json'
import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'

const SUPPORTED_LANGUAGES = ['ru', 'en'] as const
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number]
export const DEFAULT_LANGUAGE: SupportedLanguage = 'ru'

export const NAMESPACES = ['common', 'ui'] as const

/**
   Язык ОС (NFR-L10N-01): интерфейс на русском, если язык операционной
   системы начинается с «ru», иначе — английский. Явный выбор ru/en в
   настройках побеждает язык ОС.
*/
export function osLanguage(): SupportedLanguage {
  return navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en'
}

/**
   Первое приближение до загрузки настроек — язык ОС. Инициализация
   синхронная: словари — статический импорт, без сети; вспышки
   непереведённого текста нет.
*/
function initialLanguage(): SupportedLanguage {
  return osLanguage()
}

void i18n.use(initReactI18next).init({
  resources: {
    ru: { common: ruCommon, ui: ruUi },
    en: { common: enCommon, ui: enUi },
  },
  lng: initialLanguage(),
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: [...SUPPORTED_LANGUAGES],
  defaultNS: 'common',
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
})

// Атрибут языка документа совпадает с языком интерфейса с самого старта:
// index.html не может вычислить язык ОС без инлайн-скрипта (10.4.3)
document.documentElement.lang = i18n.language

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
