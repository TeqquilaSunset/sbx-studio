// Диалог подключения и отключения MCP-сервера (FR-MCP-04, SC-27): выбор
// песочницы из списка (для отключения — только работающие), пояснение о
// работающей и остановленной песочнице, операция `mcp.load`/`mcp.unload`
// с панелью шагов и карточкой ошибки. После успеха диалог закрывается.

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

import { toErrorBody } from './mcp-model'
import { useLoadMcpServer, useUnloadMcpServer } from './use-mcp'

export interface McpLoadDialogProps {
  open: boolean
  name: string | null
  mode: 'load' | 'unload'
  onClose: () => void
  /** Успешное действие: песочница, к которой подключили или от которой отключили */
  onCompleted?: (sandbox: string) => void
}

export function McpLoadDialog({
  open,
  name,
  mode,
  onClose,
  onCompleted,
}: McpLoadDialogProps) {
  const { t } = useTranslation(['mcp', 'common'])
  const queryClient = useQueryClient()
  const sandboxes = useSandboxes()
  const [selected, setSelected] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [submittedSandbox, setSubmittedSandbox] = useState('')

  const loadMutation = useLoadMcpServer()
  const unloadMutation = useUnloadMcpServer()
  const tracked = useSandboxOperation(operation, (done) => {
    void queryClient.invalidateQueries({ queryKey: ['mcp'] })
    if (done.status === 'succeeded') {
      onCompleted?.(submittedSandbox)
      onClose()
    }
  })
  const currentOperation = tracked.current ?? operation
  const busy =
    loadMutation.isPending || unloadMutation.isPending || tracked.active

  const list = sandboxes.data ?? []
  const running = list.filter((item) => item.status === 'running')
  const eligible =
    mode === 'unload'
      ? running
      : [...running, ...list.filter((item) => item.status !== 'running')]
  const effective = eligible.some((item) => item.name === selected)
    ? selected
    : (eligible[0]?.name ?? '')

  const close = () => {
    if (busy) return
    onClose()
  }

  const submit = () => {
    if (busy || name === null || effective === '') return
    setSubmitError(null)
    setSubmittedSandbox(effective)
    const onSuccess = (next: Operation) => {
      setOperation(next)
    }
    const onError = (error: unknown) => {
      setOperation(null)
      setSubmitError(toErrorBody(error))
    }
    if (mode === 'load') {
      loadMutation.mutate({ name, sandbox: effective }, { onSuccess, onError })
    } else {
      unloadMutation.mutate(
        { name, sandbox: effective },
        { onSuccess, onError },
      )
    }
  }

  const title =
    mode === 'load'
      ? t('load.titleLoad', { name: name ?? '' })
      : t('load.titleUnload', { name: name ?? '' })

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      size="md"
      onPrimary={submit}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>
            {t('load.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={
              loadMutation.isPending ||
              unloadMutation.isPending ||
              tracked.active
            }
            disabled={
              sandboxes.isPending ||
              sandboxes.isError ||
              effective === '' ||
              name === null
            }
            onClick={submit}
          >
            {mode === 'load' ? t('load.submitLoad') : t('load.submitUnload')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="mcp-load-dialog">
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {mode === 'load' ? t('load.hintLoad') : t('load.hintUnload')}
        </p>

        {sandboxes.isPending ? (
          <p role="status" className="sbx-muted m-0 text-sm">
            {t('load.loadingSandboxes')}
          </p>
        ) : sandboxes.isError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('load.sandboxesFailed')}
              error={toErrorBody(sandboxes.error)}
              namespaces={['mcp', 'common']}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void sandboxes.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : eligible.length === 0 ? (
          <p role="status" className="sbx-muted m-0 text-sm">
            {mode === 'unload' ? t('load.noRunning') : t('load.noSandboxes')}
          </p>
        ) : (
          <Field label={t('load.sandboxLabel')} className="max-w-xs">
            <Select
              value={effective}
              disabled={busy}
              onChange={(event) => setSelected(event.target.value)}
            >
              {eligible.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name} —{' '}
                  {item.status === 'running'
                    ? t('load.running')
                    : t('load.stopped')}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {submitError ? (
          <ApiErrorCard
            title={t('load.failed')}
            error={submitError}
            namespaces={['mcp', 'common']}
          />
        ) : null}

        {currentOperation ? (
          <OperationSummary operation={currentOperation} />
        ) : null}
      </div>
    </Dialog>
  )
}
