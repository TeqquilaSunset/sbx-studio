// Оверлей входа в Docker (T-3.14.4, FR-GEN-15): модально поверх текущего
// экрана, без ухода со страницы. Открытие начинает новую попытку входа
// (sbx login в псевдотерминале); после успешного входа вызывается onDone —
// родитель закрывает оверлей и продолжает прерванное действие. Закрытие
// отменяет незавершённую сессию.

import { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import type { LoginStatus } from '@/shared/api/contracts'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'

import { LoginTerminalView } from './LoginTerminal'
import { useLoginSession } from './use-login-session'

export interface LoginOverlayProps {
  open: boolean
  onClose: () => void
  /** Вход выполнен; родитель закрывает оверлей и продолжает действие */
  onDone: () => void
}

export function LoginOverlay({ open, onClose, onDone }: LoginOverlayProps) {
  const { t } = useTranslation(['login', 'common'])
  const login = useLoginSession()
  const { start, session } = login
  const loading = login.loading
  const sessionStatus = session?.status
  const autoStartedRef = useRef(false)
  const armedRef = useRef(false)
  const doneRef = useRef(false)

  // Каждое открытие — новая попытка: прежняя завершённая сессия не считается
  // успешным входом для продолжения действия.
  useEffect(() => {
    if (!open) return
    autoStartedRef.current = false
    armedRef.current = false
    doneRef.current = false
  }, [open])

  useEffect(() => {
    if (!open || loading || autoStartedRef.current) return
    autoStartedRef.current = true
    if (sessionStatus === 'pending') {
      armedRef.current = true
      return
    }
    void start().finally(() => {
      armedRef.current = true
    })
  }, [open, loading, sessionStatus, start])

  const handleStatusChange = useCallback(
    (status: LoginStatus | null) => {
      if (status !== 'authenticated' || !armedRef.current || doneRef.current) {
        return
      }
      doneRef.current = true
      onDone()
    },
    [onDone],
  )

  const close = () => {
    if (sessionStatus === 'pending') {
      void login.cancel()
    }
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('title')}
      size="md"
      footer={
        <Button variant="secondary" onClick={close}>
          {t('actions.cancel')}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('overlay.hint')}
        </p>
        <LoginTerminalView login={login} onStatusChange={handleStatusChange} />
      </div>
    </Dialog>
  )
}
