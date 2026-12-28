// Вкладка «Порты» карточки песочницы (SC-06, FR-SBX-07, T-2.5.7): список
// публикаций, публикация и снятие (класс 1 — уведомление), проверка
// доступности http://127.0.0.1:<порт>/ и копирование адреса. Публикация
// привязана только к 127.0.0.1 — это указано в интерфейсе. В демо
// публикация и снятие недоступны с пояснением.

import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, queryKeys, type PortCheck, type PortMapping } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  SandboxPortRequest,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { messageText } from '@/features/shell/message-text'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { copyText } from '@/shared/lib/clipboard'
import { formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button, buttonVariants } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { sandboxErrorBody } from './error-body'
import { parsePort } from './model'
import { useSandboxPorts } from './use-sandboxes'
import { useSandboxAction, useSandboxOperation } from './use-sandboxes-actions'

type RowCheck =
  | { status: 'pending' }
  | { status: 'done'; result: PortCheck }
  | { status: 'error'; error: ErrorBody }

function portUrl(port: PortMapping): string {
  return `http://${port.hostIp || '127.0.0.1'}:${port.hostPort}`
}

function addressText(port: PortMapping): string {
  return `${port.hostIp || '127.0.0.1'}:${port.hostPort}`
}

export function SandboxPortsTab({
  name,
  state,
}: {
  name: string
  state: string
}) {
  const { t, i18n } = useTranslation('sandboxes')
  const locale = useLocale()
  const queryClient = useQueryClient()
  const demo = useSystemStatus().data?.demo === true
  const ports = useSandboxPorts(name)

  const [sandboxPort, setSandboxPort] = useState('')
  const [hostPort, setHostPort] = useState('')
  const [sandboxPortError, setSandboxPortError] = useState<string | null>(null)
  const [hostPortError, setHostPortError] = useState<string | null>(null)
  const [status, setStatus] = useState<{
    kind: 'published' | 'unpublished'
    port: number
  } | null>(null)
  const [checks, setChecks] = useState<Record<number, RowCheck>>({})
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null)
  const [pendingPublish, setPendingPublish] =
    useState<SandboxPortRequest | null>(null)
  const [stopOwnerOpen, setStopOwnerOpen] = useState(false)
  const [stopOperation, setStopOperation] = useState<Operation | null>(null)
  const [stopError, setStopError] = useState<ErrorBody | null>(null)
  const copiedTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copiedTimer.current !== null) {
        window.clearTimeout(copiedTimer.current)
      }
    }
  }, [])

  const publish = useMutation({
    mutationFn: (request: SandboxPortRequest) => api.publishPort(name, request),
    onSuccess: (list, request) => {
      queryClient.setQueryData(queryKeys.sandboxPorts(name), list)
      setStatus({
        kind: 'published',
        port: request.hostPort ?? request.sandboxPort,
      })
    },
  })

  const unpublish = useMutation({
    mutationFn: (port: number) => api.unpublishPort(name, port),
    onSuccess: (list, port) => {
      queryClient.setQueryData(queryKeys.sandboxPorts(name), list)
      setStatus({ kind: 'unpublished', port })
    },
  })

  const stopAction = useSandboxAction()
  const stopTracked = useSandboxOperation(stopOperation, (done) => {
    if (done.status === 'succeeded') {
      publish.reset()
      setStopOperation(null)
    }
  })
  const stopBusy = stopAction.isPending || stopTracked.active

  const confirmStopOwner = () => {
    if (busyOwner === null) return
    setStopOwnerOpen(false)
    setStopError(null)
    stopAction.mutate(
      { kind: 'stop', name: busyOwner },
      {
        onSuccess: (operation) => setStopOperation(operation),
        onError: (error) => setStopError(sandboxErrorBody(error)),
      },
    )
  }

  const submitPublish = () => {
    if (demo || publish.isPending) return
    const sandboxValue = parsePort(sandboxPort)
    const hostTrimmed = hostPort.trim()
    const hostValue = hostTrimmed === '' ? null : parsePort(hostPort)
    const sandboxInvalid =
      sandboxPort.trim() === ''
        ? t('card.ports.sandboxPortRequired')
        : sandboxValue === null
          ? t('card.ports.portInvalid')
          : null
    const hostInvalid =
      hostTrimmed !== '' && hostValue === null
        ? t('card.ports.portInvalid')
        : null
    setSandboxPortError(sandboxInvalid)
    setHostPortError(hostInvalid)
    if (
      sandboxInvalid !== null ||
      hostInvalid !== null ||
      sandboxValue === null
    ) {
      return
    }
    const request: SandboxPortRequest = {
      sandboxPort: sandboxValue,
      ...(hostValue === null ? {} : { hostPort: hostValue }),
    }
    // Остановленная песочница при публикации порта будет запущена
    if (state !== 'running') {
      setPendingPublish(request)
      return
    }
    runPublish(request)
  }

  const runPublish = (request: SandboxPortRequest) => {
    publish.mutate(request, {
      onSuccess: () => {
        setSandboxPort('')
        setHostPort('')
      },
    })
  }

  const checkPort = async (host: number) => {
    setChecks((prev) => ({ ...prev, [host]: { status: 'pending' } }))
    try {
      const result = await api.checkPort(name, host)
      setChecks((prev) => ({
        ...prev,
        [host]: { status: 'done', result },
      }))
    } catch (error) {
      setChecks((prev) => ({
        ...prev,
        [host]: { status: 'error', error: sandboxErrorBody(error) },
      }))
    }
  }

  const copyAddress = async (port: PortMapping) => {
    const url = portUrl(port)
    const ok = await copyText(url)
    if (!ok) return
    setCopiedAddress(url)
    if (copiedTimer.current !== null) {
      window.clearTimeout(copiedTimer.current)
    }
    copiedTimer.current = window.setTimeout(() => {
      setCopiedAddress(null)
    }, 2000)
  }

  const checkText = (check: RowCheck): string => {
    if (check.status === 'pending') return t('card.ports.checking')
    if (check.status === 'error') {
      const codeText = messageText(i18n, {
        code: check.error.code,
        params: check.error.params,
      })
      return `${t('card.ports.checkError')}: ${codeText}`
    }
    if (check.result.reachable) {
      return check.result.statusCode != null
        ? t('card.ports.checkReachable', {
            status: check.result.statusCode,
          })
        : t('card.ports.checkReachableNoStatus')
    }
    return check.result.error
      ? t('card.ports.checkUnreachableDetail', {
          error: check.result.error,
        })
      : t('card.ports.checkUnreachable')
  }

  const mutationError = publish.error ?? unpublish.error
  const mutationErrorMessage = mutationError
    ? sandboxErrorBody(mutationError)
    : null
  const mutationErrorTitle = publish.error
    ? t('card.ports.publishFailed')
    : t('card.ports.unpublishFailed')
  const busyOwner =
    mutationErrorMessage?.code === 'sandbox.port_busy' &&
    typeof mutationErrorMessage.params?.sandbox === 'string' &&
    mutationErrorMessage.params.sandbox !== ''
      ? mutationErrorMessage.params.sandbox
      : null
  const busyPortRaw = mutationErrorMessage?.params?.port
  const busyPort =
    typeof busyPortRaw === 'string' || typeof busyPortRaw === 'number'
      ? String(busyPortRaw)
      : ''
  const stopFailure = stopError ?? stopTracked.error

  if (ports.isPending) {
    return <LoadingState label={t('card.ports.loading')} />
  }
  if (ports.isError) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="m-0 text-md font-medium">{t('card.ports.loadFailed')}</p>
        <ErrorCard error={sandboxErrorBody(ports.error)} />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void ports.refetch()}
        >
          {t('list.retry')}
        </Button>
      </div>
    )
  }

  const rows = ports.data ?? []

  return (
    <div className="flex flex-col gap-4">
      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('card.ports.localOnly')}
      </p>

      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('card.ports.demoHint')}
        </p>
      ) : null}

      {status ? (
        <p role="status" className="m-0 text-sm text-success">
          {status.kind === 'published'
            ? t('card.ports.published', {
                port: formatNumber(status.port, { lang: locale }),
              })
            : t('card.ports.unpublished', {
                port: formatNumber(status.port, { lang: locale }),
              })}
        </p>
      ) : null}

      {mutationErrorMessage ? (
        <div className="flex flex-col items-start gap-1">
          <p className="m-0 text-sm font-medium text-danger">
            {mutationErrorTitle}
          </p>
          <ErrorCard error={mutationErrorMessage} />
          {busyOwner !== null ? (
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/sandboxes/$name"
                params={{ name: busyOwner }}
                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
              >
                {t('card.ports.openOwner')}
              </Link>
              <Button
                variant="secondary"
                size="sm"
                loading={stopBusy}
                onClick={() => setStopOwnerOpen(true)}
              >
                {t('card.ports.stopOwner')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {stopFailure ? (
        <div className="flex flex-col items-start gap-1">
          <p className="m-0 text-sm font-medium text-danger">
            {t('card.ports.stopOwnerFailed')}
          </p>
          <ErrorCard error={stopFailure} />
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState
          title={t('card.ports.empty')}
          hint={t('card.ports.emptyHint')}
        />
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('card.ports.title')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t('card.ports.columnAddress')}
                </TableHead>
                <TableHead scope="col">
                  {t('card.ports.columnSandboxPort')}
                </TableHead>
                <TableHead scope="col">
                  {t('card.ports.columnProtocol')}
                </TableHead>
                <TableHead scope="col">{t('card.ports.columnState')}</TableHead>
                <TableHead scope="col">
                  {t('card.ports.columnActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((port) => {
                const check = checks[port.hostPort]
                const copied = copiedAddress === portUrl(port)
                return (
                  <TableRow
                    key={`${port.hostIp}:${port.hostPort}/${port.protocol}`}
                    data-host-port={port.hostPort}
                  >
                    <TableCell className="sbx-mono whitespace-nowrap">
                      {addressText(port)}
                    </TableCell>
                    <TableCell className="sbx-mono">
                      {formatNumber(port.sandboxPort, { lang: locale })}
                    </TableCell>
                    <TableCell className="sbx-mono">{port.protocol}</TableCell>
                    <TableCell>
                      <StatusBadge tone={port.inactive ? 'neutral' : 'success'}>
                        {port.inactive
                          ? t('card.ports.inactive')
                          : t('card.ports.active')}
                      </StatusBadge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={portUrl(port)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={buttonVariants({
                            variant: 'secondary',
                            size: 'sm',
                          })}
                        >
                          {t('card.ports.openInBrowser')}
                        </a>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void checkPort(port.hostPort)}
                        >
                          {t('card.ports.check')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void copyAddress(port)}
                        >
                          {t('card.ports.copyAddress')}
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={demo || unpublish.isPending}
                          onClick={() => unpublish.mutate(port.hostPort)}
                        >
                          {t('card.ports.unpublish')}
                        </Button>
                        {copied ? (
                          <span role="status" className="text-sm text-fg-muted">
                            {t('card.ports.copied')}
                          </span>
                        ) : null}
                        {check ? (
                          <span role="status" className="text-sm text-fg-muted">
                            {checkText(check)}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <form
        className="flex max-w-2xl flex-col gap-3 rounded-sm border border-border p-3"
        onSubmit={(event) => {
          event.preventDefault()
          submitPublish()
        }}
      >
        <p className="m-0 font-medium">{t('card.ports.publish')}</p>
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label={t('card.ports.sandboxPortLabel')}
            hint={t('card.ports.sandboxPortHint')}
            error={sandboxPortError ?? undefined}
            className="max-w-[14rem]"
          >
            <Input
              mono
              inputMode="numeric"
              autoComplete="off"
              value={sandboxPort}
              disabled={demo || publish.isPending}
              onChange={(event) => {
                setSandboxPort(event.target.value)
                setSandboxPortError(null)
              }}
            />
          </Field>
          <Field
            label={t('card.ports.hostPortLabel')}
            hint={t('card.ports.hostPortHint')}
            error={hostPortError ?? undefined}
            className="max-w-[14rem]"
          >
            <Input
              mono
              inputMode="numeric"
              autoComplete="off"
              value={hostPort}
              disabled={demo || publish.isPending}
              onChange={(event) => {
                setHostPort(event.target.value)
                setHostPortError(null)
              }}
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            disabled={demo || publish.isPending}
            loading={publish.isPending}
          >
            {t('card.ports.publish')}
          </Button>
        </div>
      </form>

      <ConfirmDialog
        open={pendingPublish !== null}
        onClose={() => setPendingPublish(null)}
        onConfirm={() => {
          const request = pendingPublish
          setPendingPublish(null)
          if (request !== null) runPublish(request)
        }}
        title={t('card.ports.startTitle')}
        description={t('card.ports.startDescription')}
        confirmLabel={t('card.ports.startConfirm')}
        cancelLabel={t('card.ports.startCancel')}
      />

      <ConfirmDialog
        open={stopOwnerOpen && busyOwner !== null}
        onClose={() => setStopOwnerOpen(false)}
        onConfirm={confirmStopOwner}
        title={t('card.ports.stopOwnerTitle', { name: busyOwner ?? '' })}
        description={t('card.ports.stopOwnerDescription', {
          name: busyOwner ?? '',
          port: busyPort,
        })}
        consequences={
          busyOwner !== null
            ? [t('card.ports.stopOwnerConsequence', { name: busyOwner })]
            : []
        }
        confirmLabel={t('card.ports.stopOwnerConfirm')}
        cancelLabel={t('card.ports.stopOwnerCancel')}
      />
    </div>
  )
}
