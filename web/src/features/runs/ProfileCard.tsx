// Карточка профиля запуска (SC-02, FR-PRF-01, FR-PRF-13): образ и версия,
// папки, режим, провайдер, состояние песочницы, адрес и действия. Удаление —
// подтверждение класса 2 с перечнем того, что пропадёт.

import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import type { ProfileView } from '@/shared/api/contracts'
import { profileErrorBody } from './error-body'
import { ErrorCard } from '@/features/shell/states'
import { Button, buttonVariants } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'

import { useLaunch } from './launch-context'
import { useDeleteProfile } from './use-profiles'

function sandboxStateLabel(
  view: ProfileView,
  t: TFunction<'runs'>,
): { label: string; tone: StatusTone } {
  const sandbox = view.sandbox ?? null
  if (sandbox === null) {
    return { label: t('list.stateNotCreated'), tone: 'neutral' }
  }
  if (sandbox.state === 'running') {
    return { label: t('list.stateRunning'), tone: 'success' }
  }
  if (sandbox.state === 'stopped') {
    return { label: t('list.stateStopped'), tone: 'neutral' }
  }
  return {
    label: t('list.stateUnknown', { state: sandbox.state }),
    tone: 'warning',
  }
}

function foldersOf(view: ProfileView): string[] {
  const workspaces = view.profile.sandbox?.workspaces
  const folders: string[] = []
  if (workspaces?.primary) folders.push(workspaces.primary)
  for (const item of workspaces?.additional ?? []) folders.push(item.path)
  return folders
}

export function ProfileCard({ view }: { view: ProfileView }) {
  const { t } = useTranslation('runs')
  const navigate = useNavigate()
  const controller = useLaunch()
  const remove = useDeleteProfile()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<ReturnType<
    typeof profileErrorBody
  > | null>(null)

  const profile = view.profile
  const title = profile.title || profile.id
  const state = sandboxStateLabel(view, t)
  const folders = foldersOf(view)
  const version = profile.imageVersion?.trim()
  const sandboxName = profile.sandbox?.name || profile.image || profile.id
  const mode = profile.sandbox?.mode ?? 'server'

  const launch = () => {
    void controller.launch(profile)
  }

  const confirmDelete = () => {
    setDeleteError(null)
    remove.mutate(profile.id, {
      onSuccess: () => {
        setDeleteOpen(false)
      },
      onError: (error) => {
        setDeleteError(profileErrorBody(error))
      },
    })
  }

  return (
    <article
      data-testid="profile-card"
      data-profile-id={profile.id}
      className="flex flex-col gap-3 rounded-sm border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="m-0 text-lg font-medium">{title}</h2>
        <span className="sbx-mono sbx-muted text-sm">{profile.id}</span>
        <StatusBadge tone={state.tone} className="ml-auto">
          {state.label}
        </StatusBadge>
      </div>

      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="sbx-muted">{t('list.image')}</dt>
        <dd className="m-0 min-w-0 break-words">
          <span className="sbx-mono">{profile.image}</span>
          {version ? (
            <span className="sbx-mono text-fg-muted">:{version}</span>
          ) : (
            <span className="sbx-muted">
              {' '}
              — {t('list.imageVersionUnknown')}
            </span>
          )}
        </dd>
        <dt className="sbx-muted">{t('list.folders')}</dt>
        <dd className="m-0 min-w-0 break-words">
          {folders.length === 0 ? (
            <span className="sbx-muted">{t('list.noFolders')}</span>
          ) : (
            <span className="flex flex-col gap-0.5">
              {folders.map((folder) => (
                <span key={folder} className="sbx-mono truncate" title={folder}>
                  {folder}
                </span>
              ))}
            </span>
          )}
        </dd>
        <dt className="sbx-muted">{t('list.mode')}</dt>
        <dd className="m-0">{t(`modes.${mode}`)}</dd>
        <dt className="sbx-muted">{t('list.provider')}</dt>
        <dd className="m-0">
          {profile.provider ? (
            <span className="sbx-mono">{profile.provider}</span>
          ) : (
            <span className="sbx-muted">{t('list.providerFromImage')}</span>
          )}
        </dd>
        <dt className="sbx-muted">{t('list.sandbox')}</dt>
        <dd className="m-0">
          <span className="sbx-mono">{sandboxName}</span>
          {view.sandbox ? (
            <span className="sbx-muted"> · {view.sandbox.agent}</span>
          ) : null}
        </dd>
        {view.address ? (
          <>
            <dt className="sbx-muted">{t('list.address')}</dt>
            <dd className="m-0">
              <a
                href={view.address}
                target="_blank"
                rel="noopener noreferrer"
                className="sbx-mono break-all underline underline-offset-2 hover:text-fg-muted"
              >
                {view.address}
              </a>
            </dd>
          </>
        ) : null}
      </dl>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          loading={controller.busyId === profile.id}
          onClick={launch}
        >
          {controller.busyId === profile.id
            ? t('list.launching')
            : t('list.launch')}
        </Button>
        {view.address ? (
          <a
            href={view.address}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
          >
            {t('list.openClient')}
          </a>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void navigate({
              to: '/runs/$id',
              params: { id: profile.id },
            })
          }}
        >
          {t('list.edit')}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => {
            setDeleteError(null)
            setDeleteOpen(true)
          }}
        >
          {t('list.delete')}
        </Button>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={confirmDelete}
        destructive
        title={t('delete.title', { title })}
        description={t('delete.description', { title })}
        consequences={[
          t('delete.consequenceProfile', { title }),
          t('delete.consequencePassword'),
        ]}
        keeps={[t('delete.keepsSandbox', { name: sandboxName })]}
        confirmLabel={t('delete.confirm')}
      >
        {deleteError ? <ErrorCard error={deleteError} /> : null}
      </ConfirmDialog>
    </article>
  )
}
