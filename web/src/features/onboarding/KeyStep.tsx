// Шаг мастера «Ключ модели» (FR-ONB-09, SC-23, T-3.8.7; FR-ONB-12): необязательный
// шаг. Показывает провайдеров библиотеки и состояние ключа у каждого (задан /
// не задан / неизвестно без sbx). В полном режиме «Добавить ключ» ведёт в
// раздел ключей, в режиме сотрудника — открывает ввод ключа поверх мастера
// (FR-ONB-12, 13.6): после сохранения мастер остаётся на шаге.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2 } from 'lucide-react'

import type { ErrorBody, OnboardingStepView } from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'
import { useSimpleInterface } from '@/features/shell/interface-mode'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'

import { KeyEntryDialog } from './KeyEntryDialog'
import { readKeyData, toErrorBody } from './model'
import { StepErrorCard } from './StepErrorCard'
import { useRefreshOnboardingEnvironment } from './use-onboarding'

export interface KeyStepProps {
  step: OnboardingStepView
  /** Перейти в раздел ключей за записью ключа провайдера (полный режим) */
  onOpenKeys: () => void
  /** Отметить шаг выполненным после записи ключа (режим сотрудника) */
  onDone?: (stepId: OnboardingStepId) => void
}

export function KeyStep({ step, onOpenKeys, onDone }: KeyStepProps) {
  const { t } = useTranslation('onboarding')
  const data = readKeyData(step.data)
  const simple = useSimpleInterface()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [refreshError, setRefreshError] = useState<ErrorBody | null>(null)
  const { mutateAsync: refreshEnvironment } = useRefreshOnboardingEnvironment()

  const handleSaved = () => {
    setRefreshError(null)
    void refreshEnvironment()
      .then(() => {
        setDialogOpen(false)
        onDone?.('key')
      })
      .catch((error: unknown) => {
        setDialogOpen(false)
        setRefreshError(toErrorBody(error))
      })
  }

  const startAddKey = () => {
    if (simple) setDialogOpen(true)
    else onOpenKeys()
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="status">
        <StatusBadge tone="neutral" variant="pill">
          {t('key.optional')}
        </StatusBadge>
        <span className="sbx-muted text-sm">{t('key.stateLabel')}</span>
        <StatusBadge
          tone={
            data.total > 0 && data.withKey === data.total
              ? 'success'
              : 'neutral'
          }
          variant="pill"
        >
          {t('key.summary', { withKey: data.withKey, total: data.total })}
        </StatusBadge>
      </div>
      <p className="m-0 max-w-2xl text-md">{t('key.intro')}</p>
      <p className="sbx-muted m-0 max-w-2xl text-sm">{t('key.hint')}</p>

      {data.providers.length === 0 ? (
        <p className="sbx-muted m-0 text-sm">{t('key.noProviders')}</p>
      ) : (
        <section aria-label={t('key.providersLabel')}>
          <h3 className="m-0 text-sm font-medium">{t('key.providersLabel')}</h3>
          <ul
            className="m-0 mt-2 flex list-none flex-col gap-1 p-0"
            data-testid="key-step-providers"
          >
            {data.providers.map((provider) => (
              <li
                key={provider.name}
                className="flex flex-wrap items-center gap-2 text-sm"
                data-provider={provider.name}
              >
                <span className="font-medium">
                  {provider.title !== '' && provider.title !== provider.name
                    ? `${provider.title} (${provider.name})`
                    : provider.name}
                </span>
                {provider.keyPresent === true ? (
                  <span
                    className="flex items-center gap-1 text-success"
                    role="status"
                  >
                    <CheckCircle2 size={16} aria-hidden />
                    {t('key.keyPresent')}
                  </span>
                ) : (
                  <StatusBadge
                    tone={provider.keyPresent === false ? 'warning' : 'neutral'}
                    variant="pill"
                  >
                    {provider.keyPresent === false
                      ? t('key.keyAbsent')
                      : t('key.keyUnknown')}
                  </StatusBadge>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {refreshError ? (
        <StepErrorCard
          title={t('key.refreshFailed')}
          error={refreshError}
          onRetry={handleSaved}
        />
      ) : null}

      <p className="sbx-muted m-0 max-w-2xl text-sm">{t('key.skipHint')}</p>
      <div>
        <Button variant="primary" onClick={startAddKey}>
          {t('key.addKey')}
        </Button>
      </div>
      {dialogOpen ? (
        <KeyEntryDialog
          onClose={() => setDialogOpen(false)}
          onSaved={handleSaved}
        />
      ) : null}
    </div>
  )
}
