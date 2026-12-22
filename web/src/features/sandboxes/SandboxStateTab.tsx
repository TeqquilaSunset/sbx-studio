// Вкладка «Состояние» карточки песочницы (FR-SBX-06): все сведения песочницы
// из `sbx inspect` — идентификатор, версии, ресурсы, папки, сеть, MCP.
// Подключённые к песочнице MCP-серверы — состояние экземпляра; реестр серверов
// машины (регистрация, авторизация) живёт в «Интеграциях», туда ведёт ссылка.

import { Link } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import type { SandboxInfo } from '@/shared/api/domains/sandboxes'
import { useSystemStatus } from '@/shared/api/queries'
import { toErrorBody } from '@/features/mcp/mcp-model'
import { SandboxMcpConnectDialog } from '@/features/mcp/SandboxMcpConnectDialog'
import { useUnloadMcpServer } from '@/features/mcp/use-mcp'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { formatDateTime, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { KeyValueList, type KeyValueItem } from '@/shared/ui/key-value'
import { StatusBadge } from '@/shared/ui/status-badge'

import { memoryDisplay } from './model'
import { SandboxVolumes } from './SandboxVolumes'
import { useSandboxOperation } from './use-sandboxes-actions'

export interface SandboxStateTabProps {
  /** Карточка песочницы — источник всех сведений вкладки */
  info: SandboxInfo
}

function filled(value: string | null | undefined): value is string {
  return value != null && value !== ''
}

function mountLines(lines: readonly string[]): ReactNode {
  return (
    <span className="flex flex-col gap-0.5">
      {lines.map((line, index) => (
        <span key={index} className="break-all">
          {line}
        </span>
      ))}
    </span>
  )
}

export function SandboxStateTab({ info }: SandboxStateTabProps) {
  const { t, i18n } = useTranslation(['sandboxes', 'mcp'])
  const lang = i18n.language
  const running = info.state === 'running'
  const demo = useSystemStatus().data?.demo === true
  const [connectOpen, setConnectOpen] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [unloadError, setUnloadError] = useState<ErrorBody | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const unloadMutation = useUnloadMcpServer()

  const tracked = useSandboxOperation(operation, (done) => {
    if (done.status !== 'succeeded' || done.type !== 'mcp.unload') return
    const params = done.title.params ?? {}
    const serverName = String(params.name ?? '')
    setNotice(
      t('mcp:sandbox.unloaded', { name: serverName, sandbox: info.name }),
    )
  })
  const currentOperation = tracked.current ?? operation
  const busy = unloadMutation.isPending || tracked.active
  const stateLabel = running
    ? t('card.state.stateRunning')
    : info.state === 'stopped'
      ? t('card.state.stateStopped')
      : info.state || t('card.state.none')

  const items: KeyValueItem[] = []
  const add = (term: string, value: string, mono = false) => {
    if (!filled(value)) return
    items.push({ term, value, mono })
  }
  const addNode = (term: string, value: ReactNode, mono = false) => {
    items.push({ term, value, mono })
  }

  add(t('card.state.uptime'), info.uptime ?? '')
  if (filled(info.createdAt)) {
    const date = new Date(info.createdAt)
    if (!Number.isNaN(date.getTime())) {
      add(t('card.state.createdAt'), formatDateTime(date, { lang }))
    }
  }
  add(t('card.state.id'), info.id, true)
  add(t('card.state.agent'), info.agent)
  add(t('card.state.image'), info.image, true)
  add(t('card.state.digest'), info.imageDigest, true)
  add(t('card.state.kits'), info.kits.join(', '))
  add(t('card.state.createdVersion'), info.createdVersion)
  add(t('card.state.daemonVersion'), info.daemonVersion)
  add(t('card.state.daemonUptime'), info.daemonUptime ?? '')
  if (info.cpus != null) {
    add(t('card.state.cpus'), formatNumber(info.cpus, { lang }))
  }
  if (filled(info.memory)) {
    add(t('card.state.memory'), memoryDisplay(info.memory, lang))
  }
  if (info.sessions != null) {
    add(t('card.state.sessions'), formatNumber(info.sessions, { lang }))
  }
  add(
    t('card.state.detached'),
    t(info.detached ? 'card.state.yes' : 'card.state.no'),
  )
  add(t('card.state.workspace'), info.workspace, true)
  add(t('card.state.workingDir'), info.workingDir, true)
  add(t('card.state.effectiveWorkingDir'), info.effectiveWorkingDir, true)
  if (info.additionalWorkspaces.length > 0) {
    addNode(
      t('card.state.additionalWorkspaces'),
      mountLines(
        info.additionalWorkspaces.map((mount) => {
          const base = mount.target
            ? `${mount.dir} → ${mount.target}`
            : mount.dir
          return mount.readOnly
            ? `${base} (${t('card.overview.readOnly')})`
            : base
        }),
      ),
    )
  }
  if (info.hostMounts.length > 0) {
    addNode(
      t('card.state.hostMounts'),
      mountLines(
        info.hostMounts.map((mount) => {
          const base = `${mount.hostPath} → ${mount.containerTarget}`
          return mount.readOnly
            ? `${base} (${t('card.overview.readOnly')})`
            : base
        }),
      ),
      true,
    )
  }
  add(t('card.state.runtimeMounts'), info.runtimeMounts.join(', '), true)
  add(t('card.state.network'), info.network)
  // Пустой объект — сведений нет: строка «{}» ничего не говорит.
  const networkPolicy = JSON.stringify(info.networkPolicy)
  if (networkPolicy !== '{}') {
    addNode(t('card.state.networkPolicy'), networkPolicy, true)
  }
  const proxy = JSON.stringify(info.proxy)
  if (proxy !== '{}') {
    addNode(t('card.state.proxy'), proxy, true)
  }
  add(t('card.state.mcpGateway'), info.mcpGateway ?? '')
  add(t('card.state.mcpMode'), info.mcpMode ?? '')
  addNode(
    t('card.state.mcpServers'),
    <div className="flex flex-col gap-1.5">
      {info.mcpServers.length > 0 ? (
        <span className="flex flex-col gap-1">
          {info.mcpServers.map((server) => (
            <span key={server} className="flex flex-wrap items-center gap-2">
              <span className="sbx-mono break-all">{server}</span>
              {running && !demo ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setUnloadError(null)
                    setNotice(null)
                    unloadMutation.mutate(
                      { name: server, sandbox: info.name },
                      {
                        onSuccess: (next) => setOperation(next),
                        onError: (error) => {
                          setOperation(null)
                          setUnloadError(toErrorBody(error))
                        },
                      },
                    )
                  }}
                >
                  {t('mcp:sandbox.unload')}
                </Button>
              ) : null}
            </span>
          ))}
        </span>
      ) : (
        <span className="sbx-muted">{'—'}</span>
      )}
      {demo ? null : (
        <span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setUnloadError(null)
              setNotice(null)
              setConnectOpen(true)
            }}
          >
            {t('mcp:sandbox.connect')}
          </Button>
        </span>
      )}
      {/* Реестр серверов машины — другой уровень: регистрация и авторизация там */}
      <Link
        to="/integrations/mcp"
        className="text-sm underline underline-offset-2"
      >
        {t('mcp:sandbox.registryLink')}
      </Link>
    </div>,
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <span className="sbx-muted text-md">{t('card.state.state')}</span>
        <StatusBadge tone={running ? 'success' : 'neutral'}>
          {stateLabel}
        </StatusBadge>
      </div>
      {items.length > 0 ? (
        <KeyValueList items={items} className="max-w-3xl" />
      ) : null}
      {unloadError ? (
        <ApiErrorCard
          title={t('mcp:sandbox.unloadFailed')}
          error={unloadError}
          namespaces={['mcp', 'common']}
        />
      ) : null}
      {notice ? (
        <p role="status" className="m-0 text-sm text-success">
          {notice}
        </p>
      ) : null}
      {currentOperation ? (
        <OperationSummary operation={currentOperation} />
      ) : null}
      <SandboxVolumes sandbox={info.name} />
      {connectOpen ? (
        <SandboxMcpConnectDialog
          open
          sandbox={info.name}
          connected={info.mcpServers}
          onClose={() => setConnectOpen(false)}
          onConnected={(name) => {
            setNotice(t('mcp:sandbox.loaded', { name, sandbox: info.name }))
          }}
        />
      ) : null}
    </div>
  )
}
