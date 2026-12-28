// Действия песочницы (FR-SBX-05, FR-GEN-04, NFR-SEC-09, FR-SBX-13):
// запуск и остановка — уведомление (класс 1), перезапуск — подтверждение
// (класс 2), удаление — подтверждение, а для работающей песочницы или
// песочницы с рабочими папками ввод имени (класс 3). Удаление системной
// песочницы сборщика китов доступно только при разрешённых опасных действиях
// (FR-APP-07). В демо меняющие действия скрыты с пояснением; в строке списка
// (T-3.12.22) — одна главная кнопка и меню «Ещё», а в демо — прочерк.

import { useId, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { RotateCw, ScrollText, Trash2 } from 'lucide-react'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { useSettings } from '@/shared/api/queries'
import { StatusChip } from '@/features/operations/status'
import { messageText } from '@/features/shell/message-text'
import { ErrorCard } from '@/features/shell/states'
import { ActionMenu, type ActionMenuItem } from '@/shared/ui/action-menu'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

import { sandboxErrorBody } from './error-body'
import { isSystemSandbox } from './model'
import {
  useSandboxAction,
  useSandboxOperation,
  type SandboxActionKind,
} from './use-sandboxes-actions'

export interface SandboxActionsProps {
  name: string
  agent: string
  /** Состояние песочницы: running | stopped (иное — как остановленная) */
  status: string
  /** Есть рабочие папки (нужно для класса опасности удаления) */
  hasWorkspaces: boolean
  workspaceCount: number
  /** Удаление завершено успешно — например, карточке пора уйти к списку */
  onRemoved?: () => void
  /** Строка списка: главная кнопка и меню «Ещё» вместо ряда кнопок */
  inRow?: boolean
}

export function SandboxActions({
  name,
  agent,
  status,
  hasWorkspaces,
  workspaceCount,
  onRemoved,
  inRow = false,
}: SandboxActionsProps) {
  const { t, i18n } = useTranslation('sandboxes')
  const navigate = useNavigate()
  const protectedNoteId = useId()
  const running = status === 'running'
  const demo = useSystemStatus().data?.demo === true
  const settings = useSettings()
  const advancedMode = settings.data?.advancedMode === true
  const systemProtected = isSystemSandbox(name, agent)

  const action = useSandboxAction()
  const [operation, setOperation] = useState<Operation | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  const [dialog, setDialog] = useState<'restart' | 'delete' | null>(null)

  const tracked = useSandboxOperation(operation, (done) => {
    if (done.type === 'sandbox.remove' && done.status === 'succeeded') {
      onRemoved?.()
    }
  })

  if (demo) {
    if (inRow) {
      return <span className="text-fg-muted">—</span>
    }
    return (
      <p role="status" className="sbx-muted m-0 max-w-[55ch] text-sm">
        {t('demoActions')}
      </p>
    )
  }

  const busy = action.isPending || tracked.active
  const protectedDelete = systemProtected && !advancedMode
  const trackedId = tracked.current?.id ?? null

  const run = (kind: SandboxActionKind, confirmName?: string) => {
    setActionError(null)
    setOperation(null)
    action.mutate(
      { kind, name, ...(confirmName === undefined ? {} : { confirmName }) },
      {
        onSuccess: (next) => {
          setOperation(next)
        },
        onError: (error) => {
          setActionError(sandboxErrorBody(error))
        },
      },
    )
  }

  const confirmRestart = () => {
    setDialog(null)
    run('restart')
  }

  const confirmDelete = () => {
    const requireName = running || hasWorkspaces
    setDialog(null)
    run('remove', requireName ? name : undefined)
  }

  const consequences = [
    t('actions.deleteConsequencePackages'),
    ...(running ? [t('actions.deleteConsequenceRunning')] : []),
    t('actions.deleteConsequencePorts'),
  ]
  const keeps = hasWorkspaces
    ? [
        t('actions.deleteKeepsWorkspaces', {
          count: Math.max(workspaceCount, 1),
        }),
      ]
    : undefined
  const operationError = tracked.error ?? actionError

  const menuItems: ActionMenuItem[] = [
    ...(running
      ? [
          {
            id: 'restart',
            label: t('actions.restartMenu'),
            icon: RotateCw,
            disabled: busy,
            onSelect: () => setDialog('restart'),
          },
        ]
      : []),
    ...(trackedId === null
      ? []
      : [
          {
            id: 'open-operation',
            label: t('actions.openLog'),
            icon: ScrollText,
            onSelect: () => {
              void navigate({
                to: '/operations/$id',
                params: { id: trackedId },
              })
            },
          },
        ]),
    {
      id: 'delete',
      label: t('actions.removeMenu'),
      icon: Trash2,
      destructive: true,
      disabled: busy || protectedDelete,
      onSelect: () => setDialog('delete'),
    },
  ]

  // Меню строки списка — только значок: ширина колонки ограничена, доступное
  // имя кнопки уточняет, чьи это действия. В карточке меню нет — там кнопки
  const menu = (
    <ActionMenu
      label={t('actions.menuAria', { name })}
      items={menuItems}
      align="end"
      compact
    />
  )

  return (
    <div className="flex flex-col gap-2">
      {inRow ? (
        <div className="flex flex-wrap items-center gap-1">
          {running ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              loading={action.isPending && action.variables?.kind === 'stop'}
              onClick={() => run('stop')}
            >
              {t('actions.stop')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              loading={action.isPending && action.variables?.kind === 'start'}
              onClick={() => run('start')}
            >
              {t('actions.start')}
            </Button>
          )}
          {protectedDelete ? (
            <span className="inline-flex" title={t('actions.systemProtected')}>
              {menu}
              <span className="sr-only">{t('actions.systemProtected')}</span>
            </span>
          ) : (
            menu
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!running ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              loading={action.isPending && action.variables?.kind === 'start'}
              onClick={() => run('start')}
            >
              {t('actions.start')}
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              loading={action.isPending && action.variables?.kind === 'stop'}
              onClick={() => run('stop')}
            >
              {t('actions.stop')}
            </Button>
          )}
          {running ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => setDialog('restart')}
            >
              {t('actions.restart')}
            </Button>
          ) : null}
          {protectedDelete ? (
            <>
              <Button
                variant="destructive"
                size="sm"
                disabled
                aria-describedby={protectedNoteId}
              >
                {t('actions.remove')}
              </Button>
              <span
                id={protectedNoteId}
                className="sbx-muted m-0 max-w-[55ch] text-sm"
              >
                {t('actions.systemProtected')}{' '}
                <Link
                  to="/settings"
                  className="underline underline-offset-2 hover:text-fg-muted"
                >
                  {t('actions.openSettings')}
                </Link>
              </span>
            </>
          ) : (
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => setDialog('delete')}
            >
              {t('actions.remove')}
            </Button>
          )}
        </div>
      )}

      {tracked.current ? (
        <div
          role="status"
          data-testid="sandbox-operation-status"
          className="flex flex-wrap items-center gap-2 text-sm"
        >
          <Link
            to="/operations/$id"
            params={{ id: tracked.current.id }}
            className="underline underline-offset-2 hover:text-fg-muted"
          >
            {messageText(i18n, tracked.current.title)}
          </Link>
          <StatusChip status={tracked.current.status} />
        </div>
      ) : null}

      {operationError ? (
        <div className="flex flex-col items-start gap-1">
          <ErrorCard error={operationError} />
          {tracked.current ? (
            <Link
              to="/operations/$id"
              params={{ id: tracked.current.id }}
              className="text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('actions.openLog')}
            </Link>
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={dialog === 'restart'}
        onClose={() => setDialog(null)}
        onConfirm={confirmRestart}
        title={t('actions.restartTitle', { name })}
        description={t('actions.restartDescription', { name })}
        consequences={[t('actions.restartConsequence')]}
        confirmLabel={t('actions.restart')}
      />

      <ConfirmDialog
        open={dialog === 'delete'}
        onClose={() => setDialog(null)}
        onConfirm={confirmDelete}
        destructive
        title={t('actions.deleteTitle', { name })}
        description={t('actions.deleteDescription', { name })}
        consequences={consequences}
        keeps={keeps}
        requireName={running || hasWorkspaces ? name : undefined}
        nameLabel={t('actions.deleteNameLabel', { name })}
        confirmLabel={t('actions.remove')}
      />
    </div>
  )
}
