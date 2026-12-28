// Диалог авторизации OAuth MCP-сервера (FR-MCP-03, SC-27): состояние
// авторизации с областями, необязательные области и флаг «без областей»,
// запуск операции `mcp.auth` со ссылкой на страницу входа из detail.url шага
// start, подписью «Подтвердите вход в браузере» и панелью шагов, удаление
// сохранённой авторизации операцией `mcp.auth_remove` с подтверждением.

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { useCancelOperation } from '@/features/operations/use-operations'
import { LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Switch } from '@/shared/ui/switch'

import {
  authStatusKey,
  authStatusTone,
  parseScopes,
  toErrorBody,
} from './mcp-model'
import { useMcpAuthStatus, useRemoveMcpAuth, useStartMcpAuth } from './use-mcp'

export interface McpAuthDialogProps {
  open: boolean
  name: string | null
  onClose: () => void
  demo?: boolean
  /** Авторизация завершена успешно */
  onAuthorized?: (name: string) => void
  /** Сохранённая авторизация удалена */
  onAuthRemoved?: (name: string) => void
  /** Сбой отмены операции при закрытии: диалог уже закрыт, ошибку показывает родитель */
  onCancelError?: (error: unknown) => void
}

export function McpAuthDialog({
  open,
  name,
  onClose,
  demo = false,
  onAuthorized,
  onAuthRemoved,
  onCancelError,
}: McpAuthDialogProps) {
  const { t } = useTranslation(['mcp', 'common'])
  const queryClient = useQueryClient()
  const statusQuery = useMcpAuthStatus(name ?? '', open && name !== null)
  const [scopesText, setScopesText] = useState('')
  const [noScope, setNoScope] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [errorKind, setErrorKind] = useState<'auth' | 'remove'>('auth')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmAbort, setConfirmAbort] = useState(false)

  const startMutation = useStartMcpAuth()
  const removeMutation = useRemoveMcpAuth()
  const cancelMutation = useCancelOperation()
  const tracked = useSandboxOperation(operation, (done) => {
    void queryClient.invalidateQueries({ queryKey: ['mcp'] })
    if (done.status === 'succeeded' && name !== null) {
      if (done.type === 'mcp.auth') {
        onAuthorized?.(name)
        setConfirmAbort(false)
        onClose()
      } else if (done.type === 'mcp.auth_remove') {
        onAuthRemoved?.(name)
        setConfirmAbort(false)
        onClose()
      }
    }
  })
  const currentOperation = tracked.current ?? operation
  const submitting = startMutation.isPending || removeMutation.isPending
  const busy = submitting || tracked.active

  // Пока идёт только подача, закрытие не нужно; при идущей операции
  // закрываем её через подтверждение с отменой
  const requestClose = () => {
    if (submitting) return
    if (tracked.active) {
      setConfirmAbort(true)
      return
    }
    onClose()
  }

  const abortAndClose = () => {
    setConfirmAbort(false)
    if (currentOperation !== null && tracked.active) {
      cancelMutation.mutate(currentOperation.id, {
        onError: (error) => {
          onCancelError?.(error)
        },
      })
    }
    onClose()
  }

  const submitAuth = () => {
    if (busy || name === null) return
    setSubmitError(null)
    setErrorKind('auth')
    const scopes = noScope ? [] : parseScopes(scopesText)
    startMutation.mutate(
      { name, scopes, noScope },
      {
        onSuccess: (next) => setOperation(next),
        onError: (error) => {
          setOperation(null)
          setSubmitError(toErrorBody(error))
        },
      },
    )
  }

  const confirmRemoveAuth = () => {
    setConfirmRemove(false)
    if (busy || name === null) return
    setSubmitError(null)
    setErrorKind('remove')
    removeMutation.mutate(name, {
      onSuccess: (next) => setOperation(next),
      onError: (error) => {
        setOperation(null)
        setSubmitError(toErrorBody(error))
      },
    })
  }

  // Ссылка на страницу входа — из detail.url шага start операции mcp.auth
  const oauthUrl = (() => {
    if (currentOperation?.type !== 'mcp.auth') return null
    const step = currentOperation.steps?.find((item) => item.id === 'start')
    const url = step?.detail?.url
    return typeof url === 'string' && url !== '' ? url : null
  })()

  const status = statusQuery.data
  const none = t('auth.none')
  const listText = (items: string[] | undefined): string =>
    items && items.length > 0 ? items.join(', ') : none

  return (
    <>
      <Dialog
        open={open}
        onClose={requestClose}
        title={t('auth.title', { name: name ?? '' })}
        size="md"
        onPrimary={demo ? undefined : submitAuth}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={requestClose}
            >
              {t('common:actions.close')}
            </Button>
            {demo ? null : (
              <>
                <Button
                  variant="secondary"
                  disabled={busy || name === null || statusQuery.isPending}
                  onClick={() => setConfirmRemove(true)}
                >
                  {t('auth.remove')}
                </Button>
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={name === null}
                  onClick={submitAuth}
                >
                  {t('auth.submit')}
                </Button>
              </>
            )}
          </>
        }
      >
        <div className="flex flex-col gap-3" data-testid="mcp-auth-dialog">
          {demo ? (
            <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('auth.demo')}
            </p>
          ) : null}

          <section
            aria-label={t('auth.statusTitle')}
            className="flex flex-col gap-2 rounded-sm border border-border p-3"
          >
            <h3 className="m-0 text-sm font-medium">{t('auth.statusTitle')}</h3>
            {statusQuery.isPending ? (
              <LoadingState label={t('auth.loading')} />
            ) : statusQuery.isError ? (
              <div className="flex flex-col items-start gap-2">
                <ApiErrorCard
                  title={t('auth.statusFailed')}
                  error={toErrorBody(statusQuery.error)}
                  namespaces={['mcp', 'common']}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void statusQuery.refetch()}
                >
                  {t('common:actions.retry')}
                </Button>
              </div>
            ) : status ? (
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt className="sbx-muted">{t('auth.statusLabel')}</dt>
                <dd className="m-0">
                  <StatusBadge tone={authStatusTone(status.status)}>
                    {t(authStatusKey(status.status))}
                  </StatusBadge>
                </dd>
                <dt className="sbx-muted">{t('auth.scopesRequested')}</dt>
                <dd className="sbx-mono m-0 break-all">
                  {listText(status.scopesRequested)}
                </dd>
                <dt className="sbx-muted">{t('auth.scopesGranted')}</dt>
                <dd className="sbx-mono m-0 break-all">
                  {listText(status.scopesGranted)}
                </dd>
                <dt className="sbx-muted">{t('auth.scopesSupported')}</dt>
                <dd className="sbx-mono m-0 break-all">
                  {listText(status.scopesSupported)}
                </dd>
                {status.nextStep ? (
                  <>
                    <dt className="sbx-muted">{t('auth.nextStep')}</dt>
                    <dd className="sbx-mono m-0 break-all">
                      {status.nextStep}
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : null}
          </section>

          {demo ? null : (
            <div className="flex flex-col gap-3">
              <Field label={t('auth.scopesLabel')} hint={t('auth.scopesHint')}>
                <Input
                  mono
                  autoComplete="off"
                  spellCheck={false}
                  value={scopesText}
                  disabled={busy || noScope}
                  onChange={(event) => setScopesText(event.target.value)}
                />
              </Field>
              <Switch
                label={t('auth.noScope')}
                checked={noScope}
                disabled={busy}
                onCheckedChange={setNoScope}
              />
            </div>
          )}

          {submitError ? (
            <ApiErrorCard
              title={
                errorKind === 'remove'
                  ? t('authRemove.failed')
                  : t('auth.failed')
              }
              error={submitError}
              namespaces={['mcp', 'common']}
            />
          ) : null}

          {currentOperation ? (
            <div className="flex flex-col gap-2">
              {tracked.active && currentOperation.type === 'mcp.auth' ? (
                <p role="status" className="sbx-muted m-0 text-sm">
                  {t('auth.running')}
                </p>
              ) : null}
              {oauthUrl !== null ? (
                <div className="flex flex-col gap-1 rounded-sm border border-border p-3">
                  <p className="m-0 text-sm font-medium">
                    {t('auth.oauthTitle')}
                  </p>
                  <a
                    href={oauthUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm underline underline-offset-2"
                  >
                    {t('auth.oauthLinkLabel', { name: name ?? '' })}
                  </a>
                  <p className="sbx-muted m-0 text-sm">
                    {t('auth.confirmInBrowser')}
                  </p>
                </div>
              ) : null}
              <OperationSummary operation={currentOperation} />
            </div>
          ) : null}
        </div>
      </Dialog>

      {confirmAbort ? (
        <ConfirmDialog
          open
          onClose={() => setConfirmAbort(false)}
          onConfirm={abortAndClose}
          title={t('authAbort.title')}
          description={t('authAbort.description')}
          confirmLabel={t('authAbort.confirm')}
          cancelLabel={t('authAbort.cancel')}
          confirmDisabled={
            currentOperation === null || !currentOperation.cancellable
          }
        >
          {currentOperation === null || !currentOperation.cancellable ? (
            <p className="sbx-muted m-0 text-sm">
              {t('authAbort.notCancellable')}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}

      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={confirmRemoveAuth}
        destructive
        title={t('authRemove.title', { name: name ?? '' })}
        description={t('authRemove.description')}
        consequences={[t('authRemove.consequence', { name: name ?? '' })]}
        confirmLabel={t('authRemove.confirm')}
      />
    </>
  )
}
