// Вкладка «Состояние» карточки песочницы (FR-SBX-06): все сведения песочницы
// из `sbx inspect` — идентификатор, версии, ресурсы, папки, сеть, MCP.

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { SandboxInfo } from '@/shared/api/domains/sandboxes'
import { formatDateTime, formatNumber } from '@/shared/lib/format'
import { KeyValueList, type KeyValueItem } from '@/shared/ui/key-value'
import { StatusBadge } from '@/shared/ui/status-badge'

import { memoryDisplay } from './model'
import { SandboxVolumes } from './SandboxVolumes'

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
  const { t, i18n } = useTranslation('sandboxes')
  const lang = i18n.language
  const running = info.state === 'running'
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
  add(t('card.state.mcpServers'), info.mcpServers.join(', '))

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
      <SandboxVolumes sandbox={info.name} />
    </div>
  )
}
