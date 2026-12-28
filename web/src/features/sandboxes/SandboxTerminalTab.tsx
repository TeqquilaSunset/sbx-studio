// Вкладка «Терминал» карточки песочницы (T-3.3.3, T-3.3.4; FR-SBX-08, 10.60):
// встроенный сеанс терминала песочницы — агент, OpenCode или оболочка —
// открывается кнопкой и показывается в окне приложения (xterm через
// React.lazy + Suspense). Внешнее окно остаётся вторым действием; в
// демо-режиме сеанс имитирует демо-источник ядра (кнопки активны).

import { lazy, Suspense, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  SandboxInfo,
  TerminalOpened,
  TerminalSession,
} from '@/shared/api/domains/sandboxes'
import type { PtySessionKind, PtySessionView } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ErrorCard } from '@/features/shell/states'
import {
  useClosePtySession,
  useOpenPtySession,
  usePtySessions,
} from '@/features/pty/use-pty'
import type { PtyTerminalPhase } from '@/features/pty/PtyTerminal'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { StatusBadge } from '@/shared/ui/status-badge'

import { sandboxErrorBody } from './error-body'
import { useOpenTerminal } from './use-sandboxes-actions'

// Терминал с xterm грузится лениво: основной пакет без него
const PtyTerminal = lazy(() => import('@/features/pty/PtyTerminal'))

export interface SandboxTerminalTabProps {
  /** Имя песочницы */
  name: string
  /** Карточка песочницы: агент и состояние */
  info: SandboxInfo
}

export function SandboxTerminalTab({ name, info }: SandboxTerminalTabProps) {
  const { t } = useTranslation('sandboxes')
  const queryClient = useQueryClient()
  const demo = useSystemStatus().data?.demo === true
  const hasOpencode = info.agent === 'opencode'

  const sessions = usePtySessions(name)
  const openPty = useOpenPtySession()
  const closePty = useClosePtySession()
  const openTerminal = useOpenTerminal()

  const [active, setActive] = useState<PtySessionView | null>(null)
  const [nonce, setNonce] = useState(0)
  const [phase, setPhase] = useState<PtyTerminalPhase>('connecting')
  const [ended, setEnded] = useState<{
    id: string
    code: number | null
  } | null>(null)
  const [openingKind, setOpeningKind] = useState<PtySessionKind | null>(null)
  const [openError, setOpenError] = useState<unknown>(null)

  const sessionText = (session: TerminalSession): string => {
    if (session === 'agent') return t('card.terminal.sessionAgent')
    if (session === 'shell') return t('card.terminal.sessionShell')
    return t('card.terminal.sessionOpencode')
  }

  const kindText = (kind: TerminalOpened['kind']): string =>
    kind === 'windows_terminal'
      ? t('card.terminal.kindWindowsTerminal')
      : t('card.terminal.kindConsole')

  const isShell = info.agent === 'shell'
  const buttons: Array<{
    session: TerminalSession
    label: string
    hint: string
  }> = [
    ...(isShell
      ? []
      : [
          {
            session: 'agent' as const,
            label: t('card.terminal.agent'),
            hint: t('card.terminal.agentHint'),
          },
        ]),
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
    ...(isShell
      ? []
      : [{ session: 'agent' as const, command: `sbx run --name ${name}` }]),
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

  const selectSession = (view: PtySessionView) => {
    setOpenError(null)
    setEnded(null)
    setPhase('connecting')
    // Уведомление о внешнем окне относится к прежнему сеансу
    openTerminal.reset()
    setActive(view)
    // Новый ключ терминала: повторное подключение к тому же сеансу начинается заново
    setNonce((value) => value + 1)
  }

  const openSession = async (kind: TerminalSession) => {
    setOpenError(null)
    // Работающий сеанс этого вида уже есть — просто подключаемся к нему
    const existing = sessions.data?.find(
      (item) => item.session === kind && item.state === 'running',
    )
    if (existing) {
      selectSession(existing)
      return
    }
    setOpeningKind(kind)
    try {
      const view = await openPty.mutateAsync({ sandbox: name, session: kind })
      selectSession(view)
    } catch (error) {
      setOpenError(error)
    } finally {
      setOpeningKind(null)
    }
  }

  const reopen = async () => {
    const current = active
    if (!current) return
    setOpenError(null)
    setOpeningKind(current.session)
    try {
      const view = await openPty.mutateAsync({
        sandbox: name,
        session: current.session,
      })
      selectSession(view)
    } catch (error) {
      setOpenError(error)
    } finally {
      setOpeningKind(null)
    }
  }

  const endSession = () => {
    const current = active
    if (!current) return
    setOpenError(null)
    closePty.mutate(current.id, {
      onSuccess: () => {
        setActive((value) => (value?.id === current.id ? null : value))
        setEnded(null)
      },
      onError: (error) => setOpenError(error),
    })
  }

  const openExternalWindow = () => {
    const current = active
    if (!current) return
    openTerminal.mutate({ name, session: current.session })
  }

  const handleEnded = (code: number | null) => {
    const current = active
    if (!current) return
    setEnded({ id: current.id, code })
    setPhase('exited')
    // Список сеансов мог не обновиться без события pty.changed (заглушка)
    void queryClient.invalidateQueries({ queryKey: ['pty', name] })
  }

  const current = active
  const endedCode = current
    ? ended?.id === current.id
      ? ended.code
      : (current.exitCode ?? null)
    : null
  const isExited =
    current !== null &&
    (current.state === 'exited' ||
      (ended !== null && ended.id === current.id) ||
      phase === 'exited')

  const stateLabel = isExited
    ? endedCode === null
      ? t('card.terminal.exitedNoCode')
      : t('card.terminal.exited', { code: endedCode })
    : t('card.terminal.running')

  return (
    <div className="flex flex-col gap-4">
      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('card.terminal.demo')}
        </p>
      ) : null}

      <div className="flex flex-col gap-4">
        {buttons.map((button) => {
          const busy = openPty.isPending && openingKind === button.session
          return (
            <div key={button.session} className="flex flex-col gap-1">
              <div>
                <Button
                  variant={
                    button.session === buttons[0]?.session
                      ? 'primary'
                      : 'secondary'
                  }
                  disabled={openPty.isPending}
                  onClick={() => void openSession(button.session)}
                >
                  {busy ? t('card.terminal.opening') : button.label}
                </Button>
              </div>
              <p className="sbx-muted m-0 max-w-[70ch] text-sm">
                {button.hint}
              </p>
            </div>
          )
        })}
      </div>

      {openError ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm font-medium">
            {t('card.terminal.openFailed')}
          </p>
          <ErrorCard error={sandboxErrorBody(openError)} />
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('card.terminal.openFailedHint')}
          </p>
        </div>
      ) : null}

      {current ? (
        <div className="flex flex-col gap-2">
          <div
            role="group"
            aria-label={t('card.terminal.sessionBar')}
            data-testid="sandbox-terminal-session"
            className="flex flex-wrap items-center gap-2"
          >
            <span className="text-sm font-medium">
              {sessionText(current.session)}
            </span>
            <StatusBadge tone={isExited ? 'neutral' : 'success'}>
              {stateLabel}
            </StatusBadge>
            <Button
              variant="secondary"
              size="sm"
              disabled={closePty.isPending}
              onClick={endSession}
            >
              {t('card.terminal.endSession')}
            </Button>
            {!demo ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={openTerminal.isPending}
                onClick={openExternalWindow}
              >
                {t('card.terminal.externalWindow')}
              </Button>
            ) : null}
          </div>

          {demo || current.demo ? (
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('card.terminal.demoSession')}
            </p>
          ) : null}

          {phase === 'connecting' ? (
            <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('card.terminal.connecting')}
            </p>
          ) : null}

          {phase === 'reconnecting' ? (
            <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('card.terminal.reconnecting')}
            </p>
          ) : null}

          {phase === 'lost' ? (
            <p role="status" className="m-0 max-w-[70ch] text-sm text-danger">
              {t('card.terminal.connectionLost')}
            </p>
          ) : null}

          <div className="h-[360px] min-h-[320px] w-full">
            <Suspense
              fallback={
                <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
                  {t('card.terminal.connecting')}
                </p>
              }
            >
              <PtyTerminal
                key={`${current.id}:${nonce}`}
                sandbox={name}
                session={current.session}
                sessionId={current.id}
                demo={demo || current.demo}
                label={t('card.terminal.regionLabel', {
                  session: sessionText(current.session),
                })}
                onEnded={handleEnded}
                onPhaseChange={setPhase}
              />
            </Suspense>
          </div>

          {isExited || phase === 'lost' ? (
            <div className="flex flex-wrap items-center gap-2">
              {isExited ? (
                <p role="status" className="sbx-muted m-0 text-sm">
                  {t('card.terminal.ended')}
                </p>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                loading={openPty.isPending}
                onClick={() => void reopen()}
              >
                {t('card.terminal.reopen')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        {commands.map((item) => (
          <CopyableRow key={item.session} value={item.command} />
        ))}
      </div>

      {openTerminal.isSuccess &&
      openTerminal.data &&
      current !== null &&
      openTerminal.data.session === current.session ? (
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
