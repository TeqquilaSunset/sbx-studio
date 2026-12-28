// Экран «Настройки sbx» (T-3.6.9…T-3.6.11, T-3.12.31, FR-SET-01…05): карточки
// частых настроек, таблица остальных настроек, изменение и сброс операциями
// на месте, баннер перезапуска демона. Составляет части: SettingCards,
// SbxSettingsTableView, EditSettingDialog, RestartBanner. В демо-режиме
// таблица и карточки — только чтение.

import { useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import type { SbxSetting } from '@/shared/api/domains/sbx-settings'
import { useSbxSettingsTable, useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { ErrorCard, LoadingState } from '@/features/shell/states'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

import { EditSettingDialog } from './EditSettingDialog'
import { RestartBanner } from './RestartBanner'
import { SbxSettingsTableView } from './SbxSettingsTableView'
import {
  containsCredentials,
  openStorageRisk,
  PLAINTEXT_CARDS,
  serializeValue,
} from './setting-view'
import { SettingCards } from './SettingCards'
import {
  operationRequiresRestart,
  useApplySetting,
  useRefreshAfterSettingOperation,
  useSettingOperation,
  useUnsetSetting,
} from './use-sbx-settings'

function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

/** Заголовок и описание карточки по идентификатору; неизвестный — запасные */
function cardTexts(
  id: string,
  t: TFunction,
): { title: string; description: string } {
  const titleKey = `sbxSettings.card.${id}.title`
  const title = t(titleKey, { ns: 'settings' })
  if (title === titleKey) {
    return {
      title: t('sbxSettings.card.fallback.title', { ns: 'settings', id }),
      description: t('sbxSettings.card.fallback.description', {
        ns: 'settings',
      }),
    }
  }
  return {
    title,
    description: t(`sbxSettings.card.${id}.description`, { ns: 'settings' }),
  }
}

interface PendingOperation {
  kind: 'apply' | 'unset'
  key: string
  id: string
}

/** Ход операции над настройкой на месте: заголовок, шаги, итог с выводом CLI */
function SettingOperationView({
  pending,
  operation,
}: {
  pending: PendingOperation
  operation: Operation | undefined
}) {
  const { t } = useTranslation('settings')
  if (operation === undefined) {
    return (
      <p role="status" className="m-0 text-sm text-fg-muted">
        {pending.kind === 'apply'
          ? t('sbxSettings.operation.applying', { key: pending.key })
          : t('sbxSettings.operation.unsetting', { key: pending.key })}
      </p>
    )
  }
  const succeeded = operation.status === 'succeeded'
  return (
    <OperationSummary
      operation={operation}
      successText={
        succeeded
          ? pending.kind === 'apply'
            ? t('sbxSettings.operation.applied', { key: pending.key })
            : t('sbxSettings.operation.unset', { key: pending.key })
          : undefined
      }
    />
  )
}

export function SbxSettingsSection() {
  const { t } = useTranslation(['settings', 'common'])
  const demo = useSystemStatus().data?.demo === true
  const query = useSbxSettingsTable()

  const [editTarget, setEditTarget] = useState<SbxSetting | null>(null)
  const [editError, setEditError] = useState<ErrorBody | null>(null)
  const [resetTarget, setResetTarget] = useState<SbxSetting | null>(null)
  /** Карточка с открытым хранением: подтверждение с предупреждением */
  const [plaintextConfirm, setPlaintextConfirm] = useState<{
    setting: SbxSetting
    value: unknown
    cardId: string
  } | null>(null)
  const [pending, setPending] = useState<PendingOperation | null>(null)
  /** Баннер перезапуска скрыт по кнопке «Скрыть» до следующей операции */
  const [restartDismissed, setRestartDismissed] = useState(false)

  const apply = useApplySetting()
  const unset = useUnsetSetting()

  const operation = useSettingOperation(pending?.id ?? null)
  useRefreshAfterSettingOperation(operation.data)

  // Баннер перезапуска — производное состояние: успешная операция изменения,
  // чей шаг verify сообщил о необходимости перезапуска демона
  const opData = operation.data
  const restartRequired =
    !restartDismissed &&
    pending?.kind === 'apply' &&
    opData !== undefined &&
    opData.id === pending.id &&
    operationRequiresRestart(opData)

  const table = query.data
  const entryByKey = (key: string): SbxSetting | undefined =>
    (table?.entries ?? []).find((item) => item.key === key)

  const submitApply = (setting: SbxSetting, value: unknown) => {
    setEditError(null)
    apply.mutate(
      { key: setting.key, value },
      {
        onSuccess: (started) => {
          setEditTarget(null)
          setRestartDismissed(false)
          setPending({ kind: 'apply', key: setting.key, id: started.id })
        },
        onError: (error) => setEditError(toErrorBody(error)),
      },
    )
  }

  const submitUnset = (setting: SbxSetting) => {
    setResetTarget(null)
    setEditError(null)
    unset.mutate(setting.key, {
      onSuccess: (started) =>
        setPending({ kind: 'unset', key: setting.key, id: started.id }),
      onError: (error) => setEditError(toErrorBody(error)),
    })
  }

  /** Из карточки: прокси и секретоподобные значения — сначала предупреждение */
  const applyFromCard = (
    cardId: string,
    setting: SbxSetting,
    value: unknown,
  ) => {
    if (openStorageRisk([cardId], value)) {
      setPlaintextConfirm({ setting, value, cardId })
      return
    }
    submitApply(setting, value)
  }

  const content = () => {
    if (query.isPending) {
      return <LoadingState label={t('sbxSettings.loading')} />
    }
    if (query.isError) {
      return (
        <div className="flex flex-col items-start gap-2">
          {query.error instanceof ApiError ? (
            <ApiErrorCard
              title={t('sbxSettings.loadFailed')}
              error={query.error.body}
              namespaces={['settings', 'common']}
            />
          ) : (
            <ErrorCard error={toErrorBody(query.error)} />
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
    if (table === undefined) return null
    return (
      <div className="flex flex-col gap-8">
        {restartRequired ? (
          <RestartBanner onDismiss={() => setRestartDismissed(true)} />
        ) : null}
        {(table.cards ?? []).length > 0 ? (
          <SettingCards
            table={table}
            entryByKey={entryByKey}
            cardTitle={(id) => cardTexts(id, t).title}
            cardDescription={(id) => cardTexts(id, t).description}
            demo={demo}
            onCardApply={applyFromCard}
            onEdit={(setting) => {
              setEditError(null)
              setEditTarget(setting)
            }}
            onReset={(setting) => {
              setEditError(null)
              setResetTarget(setting)
            }}
          />
        ) : null}
        <SbxSettingsTableView
          table={table}
          demo={demo}
          onEdit={(setting) => {
            setEditError(null)
            setEditTarget(setting)
          }}
          onReset={(setting) => {
            setEditError(null)
            setResetTarget(setting)
          }}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4" data-testid="sbx-settings-section">
      {pending ? (
        <SettingOperationView pending={pending} operation={operation.data} />
      ) : null}

      {/* Ошибка сброса приходит без диалога: карточка на месте операции */}
      {editError !== null && editTarget === null ? (
        <div data-testid="sbx-unset-error">
          <ApiErrorCard
            title={t('sbxSettings.operation.unsetFailed')}
            error={editError}
            namespaces={['settings', 'common']}
          />
        </div>
      ) : null}

      {content()}

      {editTarget ? (
        <EditSettingDialog
          setting={editTarget}
          submitError={editError}
          saving={apply.isPending}
          onSave={(value) => submitApply(editTarget, value)}
          onClose={() => {
            setEditTarget(null)
            setEditError(null)
          }}
        />
      ) : null}

      <ConfirmDialog
        open={resetTarget !== null}
        onClose={() => setResetTarget(null)}
        onConfirm={() => {
          if (resetTarget) submitUnset(resetTarget)
        }}
        destructive
        title={
          resetTarget
            ? t('sbxSettings.resetDialog.title', { key: resetTarget.key })
            : ''
        }
        description={t('sbxSettings.resetDialog.description')}
        confirmLabel={t('sbxSettings.resetDialog.confirm')}
      />

      <ConfirmDialog
        open={plaintextConfirm !== null}
        onClose={() => setPlaintextConfirm(null)}
        onConfirm={() => {
          const confirmed = plaintextConfirm
          setPlaintextConfirm(null)
          if (confirmed) submitApply(confirmed.setting, confirmed.value)
        }}
        title={
          plaintextConfirm
            ? PLAINTEXT_CARDS.has(plaintextConfirm.cardId)
              ? t('sbxSettings.cardPlaintextWarning')
              : t('sbxSettings.editDialog.plaintextWarning')
            : ''
        }
        description={
          plaintextConfirm !== null &&
          containsCredentials(serializeValue(plaintextConfirm.value))
            ? t('sbxSettings.editDialog.credentialsWarning')
            : undefined
        }
        confirmLabel={t('sbxSettings.editDialog.save')}
      />
    </div>
  )
}
