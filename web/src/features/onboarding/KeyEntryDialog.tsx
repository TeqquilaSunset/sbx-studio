// Ввод ключа модели поверх мастера в режиме сотрудника (FR-ONB-12): выбор
// провайдера, домен и переменная ключа из описания провайдера, значение —
// только в памяти формы и в теле запроса. Ключ пишется операцией `secret.set`;
// после успеха диалог закрывается, мастер перечитывает живые факты.

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, isActiveOperationStatus } from '@/shared/api'
import { useTrackedOperation } from '@/shared/api/queries'
import { unknownOperationError } from '@/shared/api/error-body'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { isValidEnvName } from '@/features/images/model'
import {
  providerSecretHost,
  useProviderCards,
} from '@/features/providers/use-providers'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'

import { toErrorBody } from './model'
import { StepErrorCard } from './StepErrorCard'

export interface KeyEntryDialogProps {
  onClose: () => void
  /** Ключ записан операцией — родитель закрывает диалог и обновляет мастер */
  onSaved: () => void
  /** Провайдер, выбранный в форме профиля: открывается первым, если есть в списке */
  initialProvider?: string
}

export function KeyEntryDialog({
  onClose,
  onSaved,
  initialProvider,
}: KeyEntryDialogProps) {
  const { t } = useTranslation(['onboarding', 'common'])
  const providers = useProviderCards()
  const cards = (providers.data ?? []).filter(
    (card) => card.secretEnv != null && card.secretEnv !== '',
  )
  const [selectedName, setSelectedName] = useState('')
  const initial =
    initialProvider !== undefined && initialProvider !== ''
      ? cards.find((card) => card.name === initialProvider)
      : undefined
  const effectiveName = cards.some((card) => card.name === selectedName)
    ? selectedName
    : (initial?.name ??
      cards.find((card) => card.keyPresent !== true)?.name ??
      cards[0]?.name ??
      '')
  const card = cards.find((item) => item.name === effectiveName) ?? null

  const [host, setHost] = useState('')
  const [env, setEnv] = useState('')
  const [value, setValue] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [operationId, setOperationId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  const lastProvider = useRef<string | null>(null)
  const handledOperation = useRef<string | null>(null)
  const onSavedRef = useRef(onSaved)
  useEffect(() => {
    onSavedRef.current = onSaved
  })

  // Поля домена и переменной следуют за описанием выбранного провайдера
  useEffect(() => {
    if (card === null) return
    if (lastProvider.current === card.name) return
    lastProvider.current = card.name
    setHost(providerSecretHost(card))
    setEnv(card.secretEnv ?? '')
  }, [card])

  const operation = useTrackedOperation(operationId)
  const currentOperation: Operation | null = operation.data ?? null
  const active =
    currentOperation !== null &&
    isActiveOperationStatus(currentOperation.status)
  const operationPending =
    operationId !== null && currentOperation === null && operation.isPending
  const busy =
    active || operationPending || (submitting && operationId === null)
  const operationError =
    currentOperation !== null &&
    !active &&
    currentOperation.status !== 'succeeded'
      ? (currentOperation.error ??
        unknownOperationError(
          `secret set operation ${currentOperation.id} finished with status ${currentOperation.status}`,
        ))
      : null
  const shownError =
    actionError ??
    operationError ??
    (operation.isError ? toErrorBody(operation.error) : null)

  // Успех операции сообщается один раз: родитель закрывает диалог и обновляет мастер
  useEffect(() => {
    if (currentOperation === null || active) return
    if (currentOperation.status !== 'succeeded') return
    if (handledOperation.current === currentOperation.id) return
    handledOperation.current = currentOperation.id
    onSavedRef.current()
  }, [currentOperation, active])

  const trimmedHost = host.trim()
  const trimmedEnv = env.trim()
  const hostError =
    attempted && trimmedHost === '' ? t('key.hostRequired') : undefined
  const envError =
    attempted && trimmedEnv === ''
      ? t('key.envRequired')
      : trimmedEnv !== '' && !isValidEnvName(trimmedEnv)
        ? t('key.envInvalid', { name: trimmedEnv })
        : undefined
  const valueError =
    attempted && value.trim() === '' ? t('key.valueRequired') : undefined
  const valid =
    card !== null &&
    trimmedHost !== '' &&
    trimmedEnv !== '' &&
    isValidEnvName(trimmedEnv) &&
    value.trim() !== ''

  const submit = async () => {
    if (busy) return
    if (!valid) {
      setAttempted(true)
      return
    }
    setAttempted(false)
    setActionError(null)
    setOperationId(null)
    setSubmitting(true)
    try {
      const next = await api.setSecret(
        { hosts: [trimmedHost], env: trimmedEnv, source: 'value' },
        value,
      )
      // Значение отправлено — в состоянии формы его больше не держим
      setValue('')
      setOperationId(next.id)
    } catch (error) {
      setSubmitting(false)
      setActionError(toErrorBody(error))
    }
  }

  const handleClose = () => {
    if (busy) return
    onClose()
  }

  return (
    <Dialog
      open
      onClose={handleClose}
      title={t('key.dialogTitle')}
      size="md"
      onPrimary={() => {
        if (valid && !busy) void submit()
      }}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={handleClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
            form="onboarding-key-form"
            variant="primary"
            disabled={!valid || busy}
            loading={busy}
          >
            {t('key.save')}
          </Button>
        </>
      }
    >
      <form
        id="onboarding-key-form"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {providers.isError ? (
          <StepErrorCard
            title={t('key.loadFailed')}
            error={toErrorBody(providers.error)}
            namespaces={['providers', 'onboarding', 'common']}
            onRetry={() => void providers.refetch()}
          />
        ) : null}
        {cards.length === 0 && !providers.isPending ? (
          <p className="sbx-muted m-0 text-sm">{t('key.noSecretProviders')}</p>
        ) : (
          <>
            <Field label={t('key.providerLabel')}>
              <Select
                value={effectiveName}
                disabled={busy || cards.length === 0}
                onChange={(event) => {
                  setSelectedName(event.target.value)
                  setAttempted(false)
                  setActionError(null)
                }}
              >
                {cards.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.title !== '' && item.title !== item.name
                      ? `${item.title} (${item.name})`
                      : item.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('key.hostLabel')} error={hostError}>
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={host}
                disabled={busy}
                aria-invalid={hostError ? true : undefined}
                onChange={(event) => setHost(event.target.value)}
              />
            </Field>
            <Field
              label={t('key.envLabel')}
              hint={t('key.envHint')}
              error={envError}
            >
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={env}
                disabled={busy}
                aria-invalid={envError ? true : undefined}
                onChange={(event) => setEnv(event.target.value)}
              />
            </Field>
            <Field
              label={t('key.valueLabel')}
              hint={t('key.valueHint')}
              error={valueError}
            >
              <Input
                type="password"
                mono
                autoComplete="new-password"
                spellCheck={false}
                value={value}
                disabled={busy}
                aria-invalid={valueError ? true : undefined}
                onChange={(event) => setValue(event.target.value)}
              />
            </Field>
          </>
        )}

        {busy ? (
          <p className="sbx-muted m-0 text-sm" role="status">
            {t('key.saving')}
          </p>
        ) : null}
        {shownError ? (
          <StepErrorCard
            title={t('key.saveFailed')}
            error={shownError}
            namespaces={['environment', 'onboarding', 'common']}
          />
        ) : null}
      </form>
    </Dialog>
  )
}
