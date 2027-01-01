// Карточка «Вход в Docker истёк» (T-3.14.4, FR-GEN-15): показывается вместо
// общей ошибки, когда запуск (профиля или выпуска каталога) упёрся в
// истёкший вход. Кнопка «Войти и продолжить» открывает оверлей входа поверх
// экрана; после успешного входа обновляется кеш «Доктора» и вызывается
// onContinue — прерванное действие продолжается само. Ошибка продолжения —
// карточкой, кнопка остаётся для повтора.

import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { toErrorBody } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import { useRefreshHealth } from '@/features/diagnostics/use-health'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'

import { LoginOverlay } from './LoginOverlay'

const ISSUE_NAMESPACES = ['login', 'runs', 'common']

export interface LoginRequiredPanelProps {
  /** Продолжить прерванное действие после успешного входа */
  onContinue: () => Promise<unknown> | void
}

export function LoginRequiredPanel({ onContinue }: LoginRequiredPanelProps) {
  const { t } = useTranslation(['login', 'common'])
  const titleId = useId()
  const refreshHealth = useRefreshHealth()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ErrorBody | null>(null)

  const handleDone = async () => {
    setOpen(false)
    setError(null)
    setBusy(true)
    try {
      // Кеш «Доктора» (5 минут) помнит прежний факт входа — обновляем его,
      // чтобы полоса каталога и кнопки запуска вернулись в норму.
      try {
        await refreshHealth.mutateAsync()
      } catch {
        // сбой обновления здоровья не мешает продолжить действие
      }
      await onContinue()
    } catch (cause) {
      setError(toErrorBody(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      data-testid="login-required-panel"
      className="flex flex-col gap-3 rounded-sm border border-warning bg-surface-2 p-4"
    >
      <h3 id={titleId} className="m-0 text-md font-medium">
        {t('required.title')}
      </h3>
      <p className="sbx-muted m-0 max-w-[70ch] text-sm">{t('required.hint')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={busy}
          onClick={() => setOpen(true)}
        >
          {t('required.action')}
        </Button>
      </div>
      {error !== null ? (
        <ApiErrorCard
          title={t('required.continueFailed')}
          error={error}
          namespaces={ISSUE_NAMESPACES}
        />
      ) : null}
      {open ? (
        <LoginOverlay
          open={open}
          onClose={() => setOpen(false)}
          onDone={() => {
            void handleDone()
          }}
        />
      ) : null}
    </section>
  )
}
