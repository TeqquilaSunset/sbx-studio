// Блок «Подробности» карточки песочницы (FR-SBX-06): технические сведения
// песочницы из `sbx inspect` — идентификатор, digest, версии, сеть, MCP.
// Подключённые к песочнице MCP-серверы — состояние экземпляра; реестр серверов
// машины (регистрация, авторизация) живёт в «Интеграциях», туда ведёт ссылка.

import { Link } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { i18n as i18nInstance } from '@/app/i18n'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import type { SandboxInfo } from '@/shared/api/domains/sandboxes'
import { useSystemStatus } from '@/shared/api/queries'
import { toErrorBody } from '@/features/mcp/mcp-model'
import { SandboxMcpConnectDialog } from '@/features/mcp/SandboxMcpConnectDialog'
import { useUnloadMcpServer } from '@/features/mcp/use-mcp'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { KeyValueList, type KeyValueItem } from '@/shared/ui/key-value'

import { memoryDisplay } from './model'
import { SandboxVolumes } from './SandboxVolumes'
import { useSandboxOperation } from './use-sandboxes-actions'

export interface SandboxStateTabProps {
  /** Карточка песочницы — источник всех сведений блока */
  info: SandboxInfo
}

function filled(value: string | null | undefined): value is string {
  return value != null && value !== ''
}

function formatRecordValue(value: unknown, t: TFunction<'sandboxes'>): string {
  if (typeof value === 'string') {
    const key = `card.policyValues.${value}`
    return i18nInstance.exists(key, { ns: 'sandboxes' }) ? t(key) : value
  }
  if (typeof value === 'number') {
    return formatNumber(value, { lang: i18nInstance.language })
  }
  if (typeof value === 'boolean') {
    return t(value ? 'card.state.yes' : 'card.state.no')
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatRecordValue(item, t)).join(', ')
  }
  if (value !== null && typeof value === 'object') {
    return JSON.stringify(value)
  }
  return value == null ? t('card.state.none') : String(value)
}

// Записи произвольного объекта в строки «ключ: значение»
function recordEntries(
  record: Record<string, unknown>,
  t: TFunction<'sandboxes'>,
): { key: string; value: string }[] {
  return Object.entries(record).map(([rawKey, rawValue]) => {
    const keyKey = `card.policyKeys.${rawKey}`
    const key = i18nInstance.exists(keyKey, { ns: 'sandboxes' })
      ? t(keyKey)
      : rawKey
    return { key, value: formatRecordValue(rawValue, t) }
  })
}

function recordLines(
  entries: readonly { key: string; value: string }[],
): ReactNode {
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {entries.map((entry, index) => {
        const line = `${entry.key}: ${entry.value}`
        // Вложенный объект остаётся компактным JSON в моноширинном шрифте
        const mono = entry.value.startsWith('{')
        return (
          <li key={index} className="break-all">
            <span className={mono ? 'sbx-mono' : undefined}>{line}</span>
          </li>
        )
      })}
    </ul>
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

  const items: KeyValueItem[] = []
  const add = (term: string, value: string, mono = false) => {
    if (!filled(value)) return
    items.push({ term, value, mono })
  }
  const addNode = (term: string, value: ReactNode, mono = false) => {
    items.push({ term, value, mono })
  }

  add(t('card.state.id'), info.id, true)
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
  add(t('card.state.workingDir'), info.workingDir, true)
  add(t('card.state.effectiveWorkingDir'), info.effectiveWorkingDir, true)
  add(t('card.state.runtimeMounts'), info.runtimeMounts.join(', '), true)
  // Пустой объект — сведений нет: строка ничего не говорит.
  const networkPolicy = recordEntries(info.networkPolicy, t)
  if (networkPolicy.length > 0) {
    addNode(t('card.state.networkPolicy'), recordLines(networkPolicy))
  }
  const proxy = recordEntries(info.proxy, t)
  if (proxy.length > 0) {
    addNode(t('card.state.proxy'), recordLines(proxy))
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
                  aria-label={t('mcp:sandbox.unload')}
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
            aria-label={t('mcp:sandbox.connect')}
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
        aria-label={t('mcp:sandbox.registryLink')}
        className="text-sm underline underline-offset-2"
      >
        {t('mcp:sandbox.registryLink')}
      </Link>
    </div>,
  )

  return (
    <div className="flex flex-col gap-4">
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
