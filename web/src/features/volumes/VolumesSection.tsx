// Раздел «Тома» (SC-29, FR-VOL-01…03): список постоянных томов с песочницей,
// путём, размером и состоянием, карточка тома и удаление с подтверждением
// вводом имени. Удаление с существующей песочницей (409 volume.in_use) —
// карточка с пояснением и ссылкой на песочницу. Без sbx — EnvironmentNotice;
// в демо-режиме меняющие действия скрыты с пояснением.

import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  ApiError,
  api,
  applyOperation,
  queryKeys,
  shareOperation,
  toErrorBody,
} from '@/shared/api'
import type { ErrorBody, Operation, VolumeView } from '@/shared/api/contracts'
import { isTerminalOperationStatus } from '@/shared/api/operations'
import { useSystemStatus } from '@/shared/api/queries'
import { OperationCancelButton } from '@/features/operations/OperationCancelButton'
import { unknownOperationError } from '@/features/distribution/error-body'
import { OperationProgressView } from '@/features/distribution/OperationProgressView'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { hintText, messageText } from '@/features/shell/message-text'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { formatVolumeSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

const OPERATION_POLL_MS = 400

/** Слежение за операцией удаления: кеш общий с событиями op.updated, опрос — запасной путь */
function useRemoveOperation(id: string | null) {
  return useQuery({
    queryKey: queryKeys.operation(id ?? ''),
    queryFn: () => api.getOperation(id as string),
    enabled: id !== null,
    structuralSharing: shareOperation,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status !== undefined && !isTerminalOperationStatus(status)
        ? OPERATION_POLL_MS
        : false
    },
  })
}

interface ActiveRemove {
  name: string
  operation: Operation
}

interface InUseInfo {
  name: string
  sandbox: string
  sandboxExists: boolean
}

function DisplayValue({ value }: { value: string | null | undefined }) {
  return <>{value == null || value === '' ? '—' : value}</>
}

/** Размер тома: запись sbx («2g») — по языку интерфейса, неразборная — как есть */
function DisplaySize({ value }: { value: string | null | undefined }) {
  const lang = useLocale()
  return (
    <>
      {value == null || value === '' ? '—' : formatVolumeSize(value, { lang })}
    </>
  )
}

export function VolumesSection() {
  const { t, i18n } = useTranslation(['volumes', 'common'])
  const queryClient = useQueryClient()
  const environment = useEnvironment()
  const demo = useSystemStatus().data?.demo === true

  const query = useQuery({
    queryKey: ['volumes', 'list'],
    queryFn: () => api.listVolumes(),
    enabled: environment.kind === 'ok',
  })

  const [cardVolume, setCardVolume] = useState<VolumeView | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<VolumeView | null>(null)
  const [inUse, setInUse] = useState<InUseInfo | null>(null)
  const [deleteError, setDeleteError] = useState<ErrorBody | null>(null)
  const [activeRemove, setActiveRemove] = useState<ActiveRemove | null>(null)
  const handledRemove = useRef<string | null>(null)
  const trackedRemove = useRemoveOperation(activeRemove?.operation.id ?? null)
  const currentRemove = activeRemove
    ? (trackedRemove.data ?? activeRemove.operation)
    : null
  const removeInProgress =
    activeRemove !== null &&
    currentRemove !== null &&
    !isTerminalOperationStatus(currentRemove.status)
  const deletedName =
    activeRemove !== null && currentRemove?.status === 'succeeded'
      ? activeRemove.name
      : null
  const operationError =
    activeRemove !== null &&
    (currentRemove?.status === 'failed' ||
      currentRemove?.status === 'interrupted')
      ? (currentRemove.error ??
        unknownOperationError(
          `volume remove operation ${currentRemove.id} finished with status ${currentRemove.status}`,
        ))
      : null
  const shownError = deleteError ?? operationError

  const deleteMutation = useMutation({
    mutationFn: (name: string) => api.deleteVolume(name),
    onSuccess: (operation, name) => {
      applyOperation(queryClient, operation)
      setDeleteError(null)
      setInUse(null)
      setCardVolume(null)
      setActiveRemove({ name, operation })
    },
    onError: (error, name) => {
      const body = toErrorBody(error)
      if (body.code === 'volume.in_use') {
        const sandbox =
          typeof body.params?.sandbox === 'string' ? body.params.sandbox : ''
        const known = (query.data ?? []).find((item) => item.name === name)
        setInUse({
          name,
          sandbox,
          sandboxExists: known?.sandboxExists ?? sandbox !== '',
        })
        setCardVolume(null)
        setDeleteError(null)
        return
      }
      setDeleteError(body)
    },
  })

  // Удаление засчитывается только по терминальному статусу операции:
  // список перечитывается один раз после успеха
  useEffect(() => {
    if (!activeRemove || !currentRemove) return
    if (currentRemove.status !== 'succeeded') return
    if (handledRemove.current === currentRemove.id) return
    handledRemove.current = currentRemove.id
    void queryClient.invalidateQueries({ queryKey: ['volumes'] })
  }, [activeRemove, currentRemove, queryClient])

  const confirmDelete = () => {
    const target = deleteTarget
    setDeleteTarget(null)
    if (!target) return
    setDeleteError(null)
    setActiveRemove(null)
    deleteMutation.mutate(target.name)
  }

  if (environment.kind === 'loading') {
    return <LoadingState label={t('section.loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }

  const volumes = query.data ?? []
  const listContent = () => {
    if (query.isPending) {
      return <LoadingState label={t('section.loading')} />
    }
    if (query.isError) {
      if (
        query.error instanceof ApiError &&
        query.error.status === 503 &&
        query.error.body.code === 'system.no_sbx'
      ) {
        return <EnvironmentNotice kind="no_sbx" />
      }
      if (query.error instanceof ApiError) {
        return (
          <div className="flex flex-col items-start gap-2">
            <ErrorCard error={query.error.body} />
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
      return (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="m-0 text-sm text-danger">
            {t('section.loadFailed')}
          </p>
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
    if (volumes.length === 0) {
      return (
        <EmptyState
          title={t('list.empty')}
          hint={t('list.emptyHint')}
          action={
            <Button asChild variant="secondary">
              <Link to="/images">{t('list.openImages')}</Link>
            </Button>
          }
        />
      )
    }
    return (
      <div className="overflow-x-auto">
        <Table aria-label={t('list.tableLabel')}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('list.columnName')}</TableHead>
              <TableHead scope="col">{t('list.columnSandbox')}</TableHead>
              <TableHead scope="col">{t('list.columnPath')}</TableHead>
              <TableHead scope="col">{t('list.columnSize')}</TableHead>
              <TableHead scope="col">{t('list.columnState')}</TableHead>
              <TableHead scope="col">{t('list.columnActions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {volumes.map((volume) => {
              const rowOperation =
                removeInProgress && activeRemove?.name === volume.name
                  ? currentRemove
                  : null
              return (
                <TableRow key={volume.name}>
                  <TableCell>
                    <button
                      type="button"
                      className="sbx-mono cursor-pointer border-0 bg-transparent p-0 text-left text-fg underline-offset-2 hover:underline"
                      onClick={() => setCardVolume(volume)}
                    >
                      {volume.name}
                    </button>
                  </TableCell>
                  <TableCell>
                    {volume.sandboxExists && volume.sandbox !== '' ? (
                      <Link
                        to="/sandboxes/$name"
                        params={{ name: volume.sandbox }}
                        className="underline underline-offset-2 hover:text-fg-muted"
                      >
                        {volume.sandbox}
                      </Link>
                    ) : volume.sandbox === '' ? (
                      '—'
                    ) : (
                      <span>
                        {volume.sandbox}
                        <span className="sbx-muted">
                          {' '}
                          ({t('list.sandboxRemoved')})
                        </span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="sbx-mono">
                    {volume.path || '—'}
                  </TableCell>
                  <TableCell>
                    <DisplaySize value={volume.size} />
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusBadge
                        tone={volume.mounted ? 'success' : 'neutral'}
                      >
                        {volume.mounted
                          ? t('list.mounted')
                          : t('list.unmounted')}
                      </StatusBadge>
                      <StatusBadge tone={volume.inUse ? 'warning' : 'neutral'}>
                        {volume.inUse ? t('list.inUse') : t('list.notInUse')}
                      </StatusBadge>
                    </span>
                    {rowOperation ? (
                      <div
                        className="mt-1 flex flex-col gap-1"
                        data-testid="volume-remove-status"
                      >
                        <StatusChip status={rowOperation.status} />
                        {rowOperation.progress ? (
                          <OperationProgressView
                            progress={rowOperation.progress}
                          />
                        ) : null}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setCardVolume(volume)}
                      >
                        {t('list.open')}
                      </Button>
                      {demo ? null : rowOperation ? (
                        <OperationCancelButton operation={rowOperation} />
                      ) : (
                        <Button
                          variant="destructive"
                          size="sm"
                          title={t('list.removeName', { name: volume.name })}
                          disabled={
                            deleteMutation.isPending || removeInProgress
                          }
                          onClick={() => setDeleteTarget(volume)}
                        >
                          {t('list.remove')}
                        </Button>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    )
  }

  const inUseExplained = inUse
    ? inUse.sandbox === ''
      ? t('inUse.noSandbox', { name: inUse.name })
      : messageText(i18n, {
          code: 'volume.in_use',
          params: { name: inUse.name, sandbox: inUse.sandbox },
        })
    : ''

  return (
    <section aria-label={t('section.title')} className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('section.title')}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('section.subtitle')}
        </p>
      </header>

      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('section.demo')}
        </p>
      ) : null}

      {deletedName ? (
        <p role="status" className="m-0 text-md text-success">
          {t('delete.done', { name: deletedName })}
        </p>
      ) : null}

      {shownError ? (
        <ApiErrorCard
          title={t('delete.failed')}
          error={shownError}
          namespaces={['volumes', 'common']}
        />
      ) : null}

      {listContent()}

      <Dialog
        open={cardVolume !== null}
        onClose={() => setCardVolume(null)}
        title={t('card.title')}
        size="md"
        onPrimary={() => {
          if (!demo && cardVolume) {
            setDeleteTarget(cardVolume)
            setCardVolume(null)
          }
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCardVolume(null)}>
              {t('common:actions.close')}
            </Button>
            {!demo && cardVolume ? (
              <Button
                variant="destructive"
                onClick={() => {
                  setDeleteTarget(cardVolume)
                  setCardVolume(null)
                }}
              >
                {t('card.remove')}
              </Button>
            ) : null}
          </>
        }
      >
        {cardVolume ? (
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="sbx-muted">{t('card.name')}</dt>
            <dd className="sbx-mono m-0 break-all">{cardVolume.name}</dd>
            <dt className="sbx-muted">{t('card.sandbox')}</dt>
            <dd className="m-0 break-all">
              {cardVolume.sandboxExists && cardVolume.sandbox !== '' ? (
                <Link
                  to="/sandboxes/$name"
                  params={{ name: cardVolume.sandbox }}
                  className="underline underline-offset-2 hover:text-fg-muted"
                >
                  {cardVolume.sandbox}
                </Link>
              ) : (
                <DisplayValue value={cardVolume.sandbox} />
              )}
            </dd>
            <dt className="sbx-muted">{t('card.path')}</dt>
            <dd className="sbx-mono m-0 break-all">{cardVolume.path || '—'}</dd>
            <dt className="sbx-muted">{t('card.size')}</dt>
            <dd className="m-0">
              <DisplaySize value={cardVolume.size} />
            </dd>
            <dt className="sbx-muted">{t('card.mode')}</dt>
            <dd className="sbx-mono m-0">
              <DisplayValue value={cardVolume.mode} />
            </dd>
            <dt className="sbx-muted">{t('card.mounted')}</dt>
            <dd className="m-0">
              {cardVolume.mounted ? t('card.yes') : t('card.no')}
            </dd>
            <dt className="sbx-muted">{t('card.inUse')}</dt>
            <dd className="m-0">
              {cardVolume.inUse ? t('card.yes') : t('card.no')}
            </dd>
            <dt className="sbx-muted">{t('card.sandboxExists')}</dt>
            <dd className="m-0">
              {cardVolume.sandboxExists
                ? t('card.sandboxExistsYes')
                : t('card.sandboxExistsNo')}
            </dd>
          </dl>
        ) : null}
      </Dialog>

      <Dialog
        open={inUse !== null}
        onClose={() => setInUse(null)}
        title={
          inUse?.sandbox === '' ? t('inUse.titleNoSandbox') : t('inUse.title')
        }
        footer={
          <Button variant="secondary" onClick={() => setInUse(null)}>
            {t('common:actions.close')}
          </Button>
        }
      >
        {inUse ? (
          <div className="flex flex-col gap-3">
            <p className="m-0 text-md">{inUseExplained}</p>
            {inUse.sandbox === '' ? (
              <p className="sbx-muted m-0 text-sm">
                {t('inUse.hintNoSandbox')}
              </p>
            ) : (
              <p className="sbx-muted m-0 text-sm">
                {hintText(i18n, 'volume.hint.remove_sandbox')}
              </p>
            )}
            {inUse.sandbox !== '' && inUse.sandboxExists ? (
              <Link
                to="/sandboxes/$name"
                params={{ name: inUse.sandbox }}
                className="text-sm underline underline-offset-2 hover:text-fg-muted"
                onClick={() => setInUse(null)}
              >
                {t('inUse.openSandbox', { sandbox: inUse.sandbox })}
              </Link>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        destructive
        title={
          deleteTarget
            ? t('delete.title', { name: deleteTarget.name })
            : t('delete.titleGeneric')
        }
        description={t('delete.description')}
        consequences={[t('delete.consequence')]}
        requireName={deleteTarget?.name}
        nameLabel={t('delete.nameLabel')}
        confirmLabel={t('delete.confirm')}
      />
    </section>
  )
}
