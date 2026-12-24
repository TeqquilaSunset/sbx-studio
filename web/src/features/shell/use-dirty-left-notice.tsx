// Уведомление при уходе с экранной формы с несохранёнными изменениями
// (T-3.12.20): показывается один раз за сеанс вкладки — черновик остаётся
// до её конца, вернуться к правке можно с того же места.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { Notification } from '@/shared/ui/notification'

import { subscribeDirtyLeft } from './form-state'

/** Показывали ли уведомление за этот сеанс вкладки */
let shownThisSession = false

const NOTICE_MS = 8000

export function DirtyLeftNotice() {
  const { t } = useTranslation('shell')
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    return subscribeDirtyLeft(() => {
      if (shownThisSession) return
      shownThisSession = true
      setVisible(true)
    })
  }, [])

  useEffect(() => {
    if (!visible) return
    const timer = window.setTimeout(() => setVisible(false), NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [visible])

  if (!visible) return null

  return (
    <Notification
      tone="neutral"
      className="fixed right-4 bottom-4 z-30 max-w-md border-warning bg-warning-bg [&>svg]:text-warning"
      title={t('dirtyNotice.title')}
      description={t('dirtyNotice.text')}
      action={
        <Button variant="secondary" size="sm" onClick={() => setVisible(false)}>
          {t('dirtyNotice.close')}
        </Button>
      }
    />
  )
}

/** Сброс признака «уже показывали» — для изоляции тестов */
DirtyLeftNotice.__resetForTests = () => {
  shownThisSession = false
}
