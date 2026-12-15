// Первичное применение оформления из настроек ядра (сводка каркаса, п. 1):
// тема, акцент и язык приходят с сервера и применяются после первой загрузки
// настроек. До ответа действуют атрибуты <html> из index.html (CSP, 10.4.3).
// Дальнейшие смены — только через useAppearanceActions: повторных применений
// из кеша нет, чтобы не перебивать выбор пользователя.

import { useEffect, useRef } from 'react'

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
    if (data.language === 'ru' || data.language === 'en') {
      setLanguage(data.language)
    }
  }, [settings.data, setTheme, setAccent, setLanguage])

  return null
}
