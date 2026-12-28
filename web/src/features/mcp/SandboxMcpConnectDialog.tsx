// Диалог подключения зарегистрированного MCP-сервера к песочнице из
// карточки песочницы (FR-MCP-04, SC-06): выбор сервера из списка, операция
// `mcp.load` с панелью шагов и карточкой ошибки.

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

import { toErrorBody } from './mcp-model'
import { useLoadMcpServer, useMcpServers } from './use-mcp'

export interface SandboxMcpConnectDialogProps {
  open: boolean
  sandbox: string
  /** Уже подключённые к песочнице серверы — не предлагаются к повторному подключению */
  connected: readonly string[]
  onClose: () => void
  onConnected?: (name: string) => void
}

export function SandboxMcpConnectDialog({
  open,
  sandbox,
  connected,
  onClose,
  onConnected,
}: SandboxMcpConnectDialogProps) {
  const { t } = useTranslation(['mcp', 'common'])
  const queryClient = useQueryClient()
  const serversQuery = useMcpServers(open)
  const [selected, setSelected] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [submittedName, setSubmittedName] = useState('')

  const loadMutation = useLoadMcpServer()
  const tracked = useSandboxOperation(operation, (done) => {
    void queryClient.invalidateQueries({ queryKey: ['mcp'] })
    if (done.status === 'succeeded') {
      onConnected?.(submittedName)
      onClose()
    }
  })
  const currentOperation = tracked.current ?? operation
  const busy = loadMutation.isPending || tracked.active

  const all = serversQuery.data ?? []
  const available = all.filter((server) => !connected.includes(server.name))
  const effective = available.some((server) => server.name === selected)
    ? selected
    : (available[0]?.name ?? '')

  const close = () => {
    if (busy) return
    onClose()
  }

  const submit = () => {
    if (busy || effective === '') return
    setSubmitError(null)
    setSubmittedName(effective)
    loadMutation.mutate(
      { name: effective, sandbox },
      {
        onSuccess: (next) => setOperation(next),
        onError: (error) => {
          setOperation(null)
          setSubmitError(toErrorBody(error))
        },
      },
    )
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('sandbox.dialogTitle', { sandbox })}
      size="md"
      onPrimary={submit}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>
            {t('sandbox.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={
              serversQuery.isPending || serversQuery.isError || effective === ''
            }
            onClick={submit}
          >
            {t('sandbox.submit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="sandbox-mcp-connect">
        {serversQuery.isPending ? (
          <LoadingState label={t('sandbox.loading')} />
        ) : serversQuery.isError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('sandbox.serversFailed')}
              error={toErrorBody(serversQuery.error)}
              namespaces={['mcp', 'common']}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void serversQuery.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : available.length === 0 ? (
          <p role="status" className="sbx-muted m-0 text-sm">
            {all.length === 0
              ? t('sandbox.noServers')
              : t('sandbox.allConnected')}
          </p>
        ) : (
          <Field label={t('sandbox.serverLabel')} className="max-w-sm">
            <Select
              value={effective}
              disabled={busy}
              onChange={(event) => setSelected(event.target.value)}
            >
              {available.map((server) => (
                <option key={server.name} value={server.name}>
                  {server.name} — {t(`transport.${server.transport}`)}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {submitError ? (
          <ApiErrorCard
            title={t('sandbox.failed')}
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
