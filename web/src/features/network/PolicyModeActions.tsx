// Действия режима глобальной политики (T-3.2.4, FR-NET-10): «Сменить
// режим…» (диалог с последствиями; «разрешено всё» — третий класс с вводом
// слова) и «Применить правила сейчас» (`policy.refresh`, подтверждение).
// После операций `policy.init`/`policy.refresh` режим, правила и журнал
// перечитываются; после `policy.init` — как после сброса: демон
// перезапускается, состояние окружения обновляется. В демо-режиме действия
// скрыты с пояснением.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import {
  useChangePolicyMode,
  useGlobalPolicy,
  useRefreshOnPolicyOperation,
  useRefreshPolicy,
} from '@/features/network/use-network'
import { useSystemStatus } from '@/shared/api/queries'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Button } from '@/shared/ui/button'

import { PolicyModeDialog } from './PolicyModeDialog'

export function PolicyModeActions() {
  const { t } = useTranslation('network')
  const status = useSystemStatus()
  const demo = status.data?.demo ?? false
  const policy = useGlobalPolicy()

  const changeMode = useChangePolicyMode()
  const refreshPolicy = useRefreshPolicy()
  const [modeDialog, setModeDialog] = useState(false)
  const [refreshConfirm, setRefreshConfirm] = useState(false)
  const [pendingOpId, setPendingOpId] = useState<string | null>(null)
  useRefreshOnPolicyOperation(pendingOpId)

  if (demo) {
    return (
      <p role="status" className="sbx-muted m-0 max-w-[60ch] text-md">
        {t('policyMode.demoOnly')}
      </p>
    )
  }

  const started = pendingOpId !== null
  const error =
    changeMode.error instanceof ApiError
      ? changeMode.error.body
      : refreshPolicy.error instanceof ApiError
        ? refreshPolicy.error.body
        : null

  const submitRefresh = () => {
    setRefreshConfirm(false)
    refreshPolicy.mutate(undefined, {
      onSuccess: (operation: Operation) => {
        setPendingOpId(operation.id)
      },
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" size="sm" onClick={() => setModeDialog(true)}>
        {t('policyMode.change')}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => setRefreshConfirm(true)}
      >
        {t('policyMode.refresh')}
      </Button>
      {started ? (
        <span role="status" className="sbx-muted text-md">
          {t('policyMode.started')}
        </span>
      ) : null}
      {error !== null ? (
        <ApiErrorCard
          title={t('policyMode.failed')}
          error={error}
          namespaces={['network']}
        />
      ) : null}

      {/* Смена key перемонтирует диалог: шаг и слово сбрасываются к
          следующему открытию, в том числе после принятой смены */}
      <PolicyModeDialog
        key={modeDialog ? 'open' : 'closed'}
        open={modeDialog}
        currentMode={policy.data?.mode ?? 'unknown'}
        onClose={() => setModeDialog(false)}
        onSubmitted={(operation) => {
          setModeDialog(false)
          setPendingOpId(operation.id)
        }}
      />

      <ConfirmDialog
        open={refreshConfirm}
        onClose={() => setRefreshConfirm(false)}
        onConfirm={submitRefresh}
        title={t('policyMode.refreshTitle')}
        description={t('policyMode.refreshDescription')}
        consequences={[t('policyMode.refreshConsequence')]}
        confirmLabel={t('policyMode.refreshConfirm')}
      />
    </div>
  )
}
