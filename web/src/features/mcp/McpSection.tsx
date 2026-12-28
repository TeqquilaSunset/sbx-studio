// Раздел «MCP-серверы» (SC-27, FR-MCP-01…06, T-3.7.8): список зарегистрированных
// серверов с видом, адресом или командой, авторизацией, доступностью и
// следующим шагом; регистрация, карточка, подключение/отключение песочницы,
// авторизация OAuth и удаление с подтверждением. В демо-режиме меняющие
// действия скрыты с пояснением; без sbx — общий баннер ограниченного режима.

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'

import { ApiError } from '@/shared/api'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { CancelErrorNotice } from '@/features/operations/CancelErrorNotice'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, LoadingState } from '@/features/shell/states'
import { Banner } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { McpAddDialog } from './McpAddDialog'
import { McpAuthDialog } from './McpAuthDialog'
import { McpLoadDialog } from './McpLoadDialog'
import { McpServerDialog } from './McpServerDialog'
import {
  authStatusKey,
  authStatusTone,
  toErrorBody,
  usableKey,
  usableTone,
} from './mcp-model'
import { useMcpServers, useRemoveMcpAuth, useRemoveMcpServer } from './use-mcp'

export function McpSection() {
  const { t } = useTranslation(['mcp', 'common'])
  const queryClient = useQueryClient()
  const environment = useEnvironment()
  const demo = useSystemStatus().data?.demo === true

  const listing = useMcpServers(environment.kind === 'ok')

  const [addOpen, setAddOpen] = useState(false)
  const [cardName, setCardName] = useState<string | null>(null)
  const [loadTarget, setLoadTarget] = useState<{
    name: string
    mode: 'load' | 'unload'
  } | null>(null)
  const [authName, setAuthName] = useState<string | null>(null)
  const [removeTarget, setRemoveTarget] = useState<string | null>(null)
  const [authRemoveTarget, setAuthRemoveTarget] = useState<string | null>(null)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  const [cancelError, setCancelError] = useState<unknown>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const removeMutation = useRemoveMcpServer()
  const authRemoveMutation = useRemoveMcpAuth()

  const tracked = useSandboxOperation(operation, (done) => {
    void queryClient.invalidateQueries({ queryKey: ['mcp'] })
    if (done.status !== 'succeeded') return
    const params = done.title.params ?? {}
    const name = String(params.name ?? '')
    if (done.type === 'mcp.remove') {
      setNotice(t('success.removed', { name }))
    } else if (done.type === 'mcp.auth_remove') {
      setNotice(t('success.authRemoved', { name }))
    }
  })

  const currentOperation = tracked.current ?? operation
  const busy =
    removeMutation.isPending || authRemoveMutation.isPending || tracked.active

  const openLoad = (name: string, mode: 'load' | 'unload') => {
    setNotice(null)
    setActionError(null)
    setLoadTarget({ name, mode })
  }

  const confirmRemove = () => {
    const name = removeTarget
    setRemoveTarget(null)
    if (name === null) return
    setNotice(null)
    setActionError(null)
    removeMutation.mutate(name, {
      onSuccess: (next) => setOperation(next),
      onError: (error) => {
        setOperation(null)
        setActionError(toErrorBody(error))
      },
    })
  }

  const confirmRemoveAuth = () => {
    const name = authRemoveTarget
    setAuthRemoveTarget(null)
    if (name === null) return
    setNotice(null)
    setActionError(null)
    authRemoveMutation.mutate(name, {
      onSuccess: (next) => setOperation(next),
      onError: (error) => {
        setOperation(null)
        setActionError(toErrorBody(error))
      },
    })
  }

  if (environment.kind === 'loading') {
    return <LoadingState label={t('loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }

  const renderListing = () => {
    if (listing.isPending) {
      return <LoadingState label={t('loading')} />
    }
    if (listing.isError) {
      if (
        listing.error instanceof ApiError &&
        listing.error.status === 503 &&
        listing.error.body.code === 'system.no_sbx'
      ) {
        return <EnvironmentNotice kind="no_sbx" />
      }
      return (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('loadFailed')}
            error={toErrorBody(listing.error)}
            namespaces={['mcp', 'common']}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void listing.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
    const servers = listing.data ?? []
    if (servers.length === 0) {
      return (
        <EmptyState
          title={t('empty')}
          hint={t('emptyHint')}
          action={
            demo ? undefined : (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  setNotice(null)
                  setActionError(null)
                  setAddOpen(true)
                }}
              >
                {t('register')}
              </Button>
            )
          }
        />
      )
    }

    return (
      <div className="overflow-x-auto">
        <Table aria-label={t('title')}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('columns.name')}</TableHead>
              <TableHead scope="col">{t('columns.transport')}</TableHead>
              <TableHead scope="col">{t('columns.endpoint')}</TableHead>
              <TableHead scope="col">{t('columns.auth')}</TableHead>
              <TableHead scope="col">{t('columns.usable')}</TableHead>
              <TableHead scope="col">{t('columns.nextStep')}</TableHead>
              <TableHead scope="col">{t('columns.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {servers.map((server) => (
              <TableRow key={server.name}>
                <TableCell className="sbx-mono">{server.name}</TableCell>
                <TableCell>{t(`transport.${server.transport}`)}</TableCell>
                <TableCell className="sbx-mono break-all">
                  {server.endpoint}
                </TableCell>
                <TableCell>
                  <StatusBadge tone={authStatusTone(server.authStatus)}>
                    {t(authStatusKey(server.authStatus))}
                  </StatusBadge>
                </TableCell>
                <TableCell>
                  <StatusBadge tone={usableTone(server.usable)}>
                    {t(usableKey(server.usable))}
                  </StatusBadge>
                </TableCell>
                <TableCell className="sbx-mono break-all">
                  {server.nextStep ?? '—'}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setCardName(server.name)}
                    >
                      {t('actions.details')}
                    </Button>
                    {demo ? null : (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => openLoad(server.name, 'load')}
                        >
                          {t('actions.load')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => openLoad(server.name, 'unload')}
                        >
                          {t('actions.unload')}
                        </Button>
                        {server.requiresOauth ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              setNotice(null)
                              setActionError(null)
                              setAuthName(server.name)
                            }}
                          >
                            {t('actions.auth')}
                          </Button>
                        ) : null}
                        {server.requiresOauth ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              setNotice(null)
                              setActionError(null)
                              setAuthRemoveTarget(server.name)
                            }}
                          >
                            {t('actions.removeAuth')}
                          </Button>
                        ) : null}
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            setNotice(null)
                            setActionError(null)
                            setRemoveTarget(server.name)
                          }}
                        >
                          {t('actions.remove')}
                        </Button>
                      </>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {t('title')}
          </h1>
          <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            disabled={listing.isFetching || busy}
            onClick={() => void listing.refetch()}
          >
            {t('refresh')}
          </Button>
          {demo ? null : (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                setNotice(null)
                setActionError(null)
                setAddOpen(true)
              }}
            >
              {t('register')}
            </Button>
          )}
        </div>
      </header>

      {demo ? (
        <Banner
          icon={CircleAlert}
          title={t('demo.title')}
          description={t('demo.description')}
        />
      ) : null}

      {notice ? (
        <p role="status" className="m-0 text-md text-success">
          {notice}
        </p>
      ) : null}

      {actionError ? (
        <ApiErrorCard
          title={t('actionFailed')}
          error={actionError}
          namespaces={['mcp', 'common']}
        />
      ) : null}

      {cancelError !== null ? (
        <CancelErrorNotice
          error={cancelError}
          onDismiss={() => setCancelError(null)}
        />
      ) : null}

      {currentOperation ? (
        <OperationSummary operation={currentOperation} />
      ) : null}

      {renderListing()}

      {addOpen ? (
        <McpAddDialog
          open
          onClose={() => setAddOpen(false)}
          onAdded={(name) => {
            setAddOpen(false)
            setNotice(t('success.added', { name }))
          }}
        />
      ) : null}

      {cardName !== null ? (
        <McpServerDialog
          open
          name={cardName}
          demo={demo}
          onClose={() => setCardName(null)}
          onLoad={(name) => {
            setCardName(null)
            openLoad(name, 'load')
          }}
          onUnload={(name) => {
            setCardName(null)
            openLoad(name, 'unload')
          }}
          onAuth={(name) => {
            setCardName(null)
            setNotice(null)
            setActionError(null)
            setAuthName(name)
          }}
          onRemoveAuth={(name) => {
            setCardName(null)
            setNotice(null)
            setActionError(null)
            setAuthRemoveTarget(name)
          }}
          onRemove={(name) => {
            setCardName(null)
            setNotice(null)
            setActionError(null)
            setRemoveTarget(name)
          }}
        />
      ) : null}

      {loadTarget !== null ? (
        <McpLoadDialog
          open
          name={loadTarget.name}
          mode={loadTarget.mode}
          onClose={() => setLoadTarget(null)}
          onCompleted={(sandbox) => {
            if (loadTarget === null) return
            setNotice(
              loadTarget.mode === 'load'
                ? t('success.loaded', {
                    name: loadTarget.name,
                    sandbox,
                  })
                : t('success.unloaded', {
                    name: loadTarget.name,
                    sandbox,
                  }),
            )
          }}
        />
      ) : null}

      {authName !== null ? (
        <McpAuthDialog
          open
          name={authName}
          demo={demo}
          onClose={() => setAuthName(null)}
          onAuthorized={(name) => {
            setNotice(t('success.authenticated', { name }))
          }}
          onAuthRemoved={(name) => {
            setNotice(t('success.authRemoved', { name }))
          }}
          onCancelError={(error) => {
            setCancelError(error)
          }}
        />
      ) : null}

      <ConfirmDialog
        open={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        onConfirm={confirmRemove}
        destructive
        title={t('removeDialog.title', { name: removeTarget ?? '' })}
        description={t('removeDialog.description')}
        consequences={[
          t('removeDialog.consequence', { name: removeTarget ?? '' }),
        ]}
        requireName={removeTarget ?? undefined}
        nameLabel={t('removeDialog.nameLabel')}
        confirmLabel={t('removeDialog.confirm')}
      />

      <ConfirmDialog
        open={authRemoveTarget !== null}
        onClose={() => setAuthRemoveTarget(null)}
        onConfirm={confirmRemoveAuth}
        destructive
        title={t('authRemove.title', { name: authRemoveTarget ?? '' })}
        description={t('authRemove.description')}
        consequences={[
          t('authRemove.consequence', { name: authRemoveTarget ?? '' }),
        ]}
        confirmLabel={t('authRemove.confirm')}
      />
    </div>
  )
}
