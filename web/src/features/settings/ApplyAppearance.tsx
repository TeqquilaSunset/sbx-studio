// Первичное применение оформления из настроек ядра (сводка каркаса, п. 1):
// тема, акцент и язык приходят с сервера и применяются после первой загрузки
// настроек. До ответа действует тема из index.html и язык ОС, поставленный
// при старте интерфейса (NFR-L10N-01, CSP 10.4.3).
// Дальнейшие смены — только через useAppearanceActions: повторных применений
// из кеша нет, чтобы не перебивать выбор пользователя.

import { useEffect, useRef } from 'react'

import { osLanguage } from '@/app/i18n'
import { useSettings } from '@/shared/api/queries'
import { useAccent, useTheme } from '@/shared/lib/theme-context'
import { useLanguage } from '@/shared/lib/language'

export function ApplyAppearance() {
  const settings = useSettings()
  const { setTheme } = useTheme()
  const { setAccent } = useAccent()
  const { setLanguage } = useLanguage()
  // Применить один раз: данные кеша после PATCH и повторных загрузок игнорируются
  const applied = useRef(false)

  useEffect(() => {
    const data = settings.data
    if (!data || applied.current) return
    applied.current = true
    setTheme(data.theme)
    setAccent(data.accent)
    // NFR-L10N-01: язык по умолчанию — язык ОС («auto»); явные ru/en побеждают
    setLanguage(data.language === 'auto' ? osLanguage() : data.language)
  }, [settings.data, setTheme, setAccent, setLanguage])

  return null
}
