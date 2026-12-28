// Вкладка «Журнал» карточки песочницы (FR-SBX-06): хвост журнала сервера
// агента OpenCode внутри песочницы и строки журнала демона об этой песочнице.

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { SandboxInfo } from '@/shared/api/domains/sandboxes'
import { useDaemonLogTail } from '@/features/diagnostics/use-health'
import { ErrorCard } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'

import { sandboxErrorBody } from './error-body'
import { useSandboxAgentLog } from './use-sandboxes'

const AGENT_LOG_LIMIT = 200
const DAEMON_LOG_LIMIT = 2000

const LOG_BLOCK_CLASS =
  'sbx-mono m-0 max-h-96 overflow-auto rounded-xs border border-border bg-surface-2 p-3 text-xs whitespace-pre'

export interface SandboxJournalTabProps {
  /** Имя песочницы */
  name: string
  /** Карточка песочницы: агент и состояние */
  info: SandboxInfo
}

export function SandboxJournalTab({ name, info }: SandboxJournalTabProps) {
  const { t } = useTranslation('sandboxes')
  const running = info.state === 'running'
  const agentLog = useSandboxAgentLog(name, AGENT_LOG_LIMIT, running)
  const daemonLog = useDaemonLogTail(DAEMON_LOG_LIMIT)

  const daemonLines = (daemonLog.data?.lines ?? [])
    .filter(
      (line) =>
        line.text.includes(name) ||
        (info.id !== '' && line.text.includes(info.id)),
    )
    .map((line) => line.text)

  let agentBody: ReactNode
  if (!running) {
    agentBody = (
      <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('card.journal.agentStopped')}
      </p>
    )
  } else if (agentLog.isPending) {
    agentBody = (
      <p role="status" className="sbx-muted m-0 text-sm">
        {t('card.journal.agentLoading')}
      </p>
    )
  } else if (agentLog.isError) {
    agentBody = <ErrorCard error={sandboxErrorBody(agentLog.error)} />
  } else if (!agentLog.data.exists) {
    agentBody = (
      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('card.journal.agentEmpty')}
      </p>
    )
  } else {
    agentBody = (
      <pre className={LOG_BLOCK_CLASS}>
        {(agentLog.data.lines ?? []).join('\n')}
      </pre>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="m-0 text-md font-medium">
            {t('card.journal.agentTitle')}
          </h2>
          {running && agentLog.data ? (
            <>
              <span className="sbx-mono sbx-muted break-all text-sm">
                {t('card.journal.agentPath', { path: agentLog.data.path })}
              </span>
              <span className="sbx-muted text-sm">
                {t('card.journal.lines', {
                  count: (agentLog.data.lines ?? []).length,
                })}
              </span>
            </>
          ) : null}
          {running ? (
            <Button
              variant="secondary"
              size="sm"
              loading={agentLog.isFetching}
              onClick={() => void agentLog.refetch()}
            >
              {t('card.journal.refresh')}
            </Button>
          ) : null}
        </div>
        {agentBody}
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('card.journal.note', { count: AGENT_LOG_LIMIT })}
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-md font-medium">
          {t('card.journal.daemon.title')}
        </h2>
        {daemonLog.isPending ? (
          <p role="status" className="sbx-muted m-0 text-sm">
            {t('card.journal.daemon.loading')}
          </p>
        ) : daemonLog.isError ? (
          <div className="flex flex-col items-start gap-2">
            <p className="m-0 text-sm font-medium">
              {t('card.journal.daemon.loadFailed')}
            </p>
            <ErrorCard error={sandboxErrorBody(daemonLog.error)} />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void daemonLog.refetch()}
            >
              {t('list.retry')}
            </Button>
          </div>
        ) : daemonLines.length === 0 ? (
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('card.journal.daemon.empty')}
          </p>
        ) : (
          <pre className={LOG_BLOCK_CLASS}>{daemonLines.join('\n')}</pre>
        )}
      </section>
    </div>
  )
}
