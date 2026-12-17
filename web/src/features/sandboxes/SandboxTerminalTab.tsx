// Вкладка «Терминал» карточки песочницы (FR-SBX-08, FR-CLI-05):
// внешнее окно терминала с сеансом песочницы — агент, OpenCode или
// оболочка. В демо-режиме окна нет: показываем пояснение и команды.

import { useTranslation } from 'react-i18next'

import type {
  SandboxInfo,
  TerminalOpened,
  TerminalSession,
} from '@/shared/api/domains/sandboxes'
import { useSystemStatus } from '@/shared/api/queries'
import { ErrorCard } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'

import { sandboxErrorBody } from './error-body'
import { useOpenTerminal } from './use-sandboxes-actions'

export interface SandboxTerminalTabProps {
  /** Имя песочницы */
  name: string
  /** Карточка песочницы: агент и состояние */
  info: SandboxInfo
}

export function SandboxTerminalTab({ name, info }: SandboxTerminalTabProps) {
  const { t } = useTranslation('sandboxes')
  const demo = useSystemStatus().data?.demo === true
  const openTerminal = useOpenTerminal()
  const opening = openTerminal.isPending
  const hasOpencode = info.agent === 'opencode'

  const sessionText = (session: TerminalSession): string => {
    if (session === 'agent') return t('card.terminal.sessionAgent')
    if (session === 'shell') return t('card.terminal.sessionShell')
    return t('card.terminal.sessionOpencode')
  }

  const kindText = (kind: TerminalOpened['kind']): string =>
    kind === 'windows_terminal'
      ? t('card.terminal.kindWindowsTerminal')
      : t('card.terminal.kindConsole')

  const buttons: Array<{
    session: TerminalSession
    label: string
    hint: string
  }> = [
    {
      session: 'agent',
      label: t('card.terminal.agent'),
      hint: t('card.terminal.agentHint'),
    },
    ...(hasOpencode
      ? [
          {
            session: 'opencode' as const,
            label: t('card.terminal.opencode'),
            hint: t('card.terminal.opencodeHint'),
          },
        ]
      : []),
    {
      session: 'shell',
      label: t('card.terminal.shell'),
      hint: t('card.terminal.shellHint'),
    },
  ]

  const commands: Array<{ session: TerminalSession; command: string }> = [
    { session: 'agent', command: `sbx run --name ${name}` },
    ...(hasOpencode
      ? [
          {
            session: 'opencode' as const,
            command: `sbx exec -it ${name} -- opencode`,
          },
        ]
      : []),
    { session: 'shell', command: `sbx exec -it ${name} bash` },
  ]

  return (
    <div className="flex flex-col gap-4">
      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('card.terminal.demo')}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {buttons.map((button) => (
            <div key={button.session} className="flex flex-col gap-1">
              <div>
                <Button
                  variant={button.session === 'agent' ? 'primary' : 'secondary'}
                  disabled={opening}
                  onClick={() =>
                    openTerminal.mutate({ name, session: button.session })
                  }
                >
                  {opening ? t('card.terminal.opening') : button.label}
                </Button>
              </div>
              <p className="sbx-muted m-0 max-w-[70ch] text-sm">
                {button.hint}
              </p>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        {commands.map((item) => (
          <CopyableRow key={item.session} value={item.command} />
        ))}
      </div>

      {openTerminal.isSuccess && openTerminal.data ? (
        <p role="status" className="m-0 text-sm text-success">
          {t('card.terminal.opened', {
            session: sessionText(openTerminal.data.session),
            kind: kindText(openTerminal.data.kind),
          })}
        </p>
      ) : null}

      {openTerminal.error ? (
        <ErrorCard error={sandboxErrorBody(openTerminal.error)} />
      ) : null}

      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('card.terminal.autoStop')}
      </p>
    </div>
  )
}
