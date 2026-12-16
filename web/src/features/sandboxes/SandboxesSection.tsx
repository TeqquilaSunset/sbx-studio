// Таблица песочниц обзора (T-2.1.17, SC-01, FR-DASH-03, FR-GEN-06/07):
// состояние, имя с пометкой системной, агент, порты, образ и время. Порты и
// образ читаются из inspect/ports только у работающих, лениво и не больше трёх
// запросов одновременно; список обновляется событием sandbox.updated.

import { useId } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type {
  PortMapping,
  SandboxSummary,
} from '@/shared/api/domains/sandboxes'
import { useSandbox, useSandboxPorts, useSandboxes } from './use-sandboxes'
import { formatRelativeTime } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { EmptyStateAction } from '@/shared/ui/empty-state'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import {
  EmptyState,
  ErrorCard,
  LoadingState,
  Skeleton,
} from '@/features/shell/states'

const SYSTEM_SANDBOX_NAME = 'sbx-kit-builder'

function portsText(ports: PortMapping[]): string {
  if (ports.length === 0) return '—'
  return ports.map((port) => `${port.hostPort}→${port.sandboxPort}`).join(', ')
}

function timeText(sandbox: SandboxSummary, lang: string): string {
  const stamp = sandbox.lastUsedAt || sandbox.createdAt
  if (!stamp) return '—'
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return '—'
  return formatRelativeTime(date, { lang })
}

function SandboxRow({ sandbox }: { sandbox: SandboxSummary }) {
  const { t } = useTranslation('overview')
  const locale = useLocale()
  const running = sandbox.status === 'running'
  const details = useSandbox(running ? sandbox.name : undefined)
  const ports = useSandboxPorts(running ? sandbox.name : undefined)
  const statusLabel =
    sandbox.status === 'running'
      ? t('sandboxStatus.running')
      : sandbox.status === 'stopped'
        ? t('sandboxStatus.stopped')
        : sandbox.status || '—'

  const portsCell = !running ? (
    '—'
  ) : ports.isPending ? (
    <Skeleton width="4rem" />
  ) : ports.isError || !ports.data ? (
    '—'
  ) : (
    portsText(ports.data)
  )

  const imageCell = !running ? (
    '—'
  ) : details.isPending ? (
    <Skeleton width="8rem" />
  ) : details.isError || !details.data?.image ? (
    '—'
  ) : (
    details.data.image
  )

  return (
    <TableRow data-sandbox-name={sandbox.name}>
      <TableCell>
        <StatusBadge tone={running ? 'success' : 'neutral'}>
          {statusLabel}
        </StatusBadge>
      </TableCell>
      <TableCell>
        <span className="font-mono">{sandbox.name}</span>
        {sandbox.name === SYSTEM_SANDBOX_NAME ? (
          <span className="sbx-muted ml-2 text-sm">{t('sandboxSystem')}</span>
        ) : null}
      </TableCell>
      <TableCell className="font-mono">{sandbox.agent || '—'}</TableCell>
      <TableCell className="font-mono">{portsCell}</TableCell>
      <TableCell className="font-mono">{imageCell}</TableCell>
      <TableCell>{timeText(sandbox, locale)}</TableCell>
    </TableRow>
  )
}

function errorBodyOf(error: unknown) {
  if (error instanceof ApiError) return error.body
  return {
    code: 'internal.error',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

export function SandboxesSection() {
  const { t } = useTranslation('overview')
  const navigate = useNavigate()
  const titleId = useId()
  const environment = useEnvironment()
  const sandboxes = useSandboxes()
  const data = sandboxes.data
  const heading =
    data !== undefined
      ? t('sandboxesCount', { count: data.length })
      : t('sandboxes')

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {heading}
      </h2>
      {environment.kind === 'loading' ? (
        <LoadingState label={t('sandboxesLoading')} />
      ) : environment.kind !== 'ok' ? (
        <EnvironmentNotice kind={environment.kind} />
      ) : (
        <>
          {sandboxes.isPending ? (
            <LoadingState label={t('sandboxesLoading')} />
          ) : null}
          {sandboxes.isError ? (
            <div className="flex flex-col items-start gap-2">
              <p className="m-0 text-md font-medium">{t('sandboxesError')}</p>
              <ErrorCard error={errorBodyOf(sandboxes.error)} />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void sandboxes.refetch()}
              >
                {t('healthRetry')}
              </Button>
            </div>
          ) : null}
          {data !== undefined && data.length === 0 ? (
            <EmptyState
              title={t('sandboxesEmpty')}
              hint={t('sandboxesEmptyHint')}
              action={
                <EmptyStateAction
                  onClick={() => {
                    void navigate({ to: '/sandboxes' })
                  }}
                >
                  {t('sandboxesEmptyAction')}
                </EmptyStateAction>
              }
            />
          ) : null}
          {data !== undefined && data.length > 0 ? (
            <div className="overflow-x-auto">
              <Table data-testid="sandboxes-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('sandboxColumnState')}</TableHead>
                    <TableHead>{t('sandboxColumnName')}</TableHead>
                    <TableHead>{t('sandboxColumnAgent')}</TableHead>
                    <TableHead>{t('sandboxColumnPorts')}</TableHead>
                    <TableHead>{t('sandboxColumnImage')}</TableHead>
                    <TableHead>{t('sandboxColumnTime')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.map((sandbox) => (
                    <SandboxRow key={sandbox.name} sandbox={sandbox} />
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}
