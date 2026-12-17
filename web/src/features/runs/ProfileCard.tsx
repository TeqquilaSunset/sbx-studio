// Карточка профиля запуска (SC-02, FR-PRF-01, FR-PRF-13): образ и версия,
// папки, режим, провайдер, состояние песочницы, адрес и действия. Удаление —
// подтверждение класса 2 с перечнем того, что пропадёт.

import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import type { ProfileView, ShortcutLocation } from '@/shared/api/contracts'
import { profileErrorBody } from './error-body'
import { hintText, messageText } from '@/features/shell/message-text'
import { ErrorCard } from '@/features/shell/states'
import { Button, buttonVariants } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Notification } from '@/shared/ui/notification'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'

import { useLaunch } from './launch-context'
import {
  useCreateProfileShortcut,
  useDeleteProfile,
  useDeleteProfileShortcut,
  useProfileShortcuts,
} from './use-profiles'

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
  const { t, i18n } = useTranslation('runs')
  const { t: tCommon } = useTranslation('common')
  const navigate = useNavigate()
  const controller = useLaunch()
  const remove = useDeleteProfile()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<ReturnType<
    typeof profileErrorBody
  > | null>(null)
  const [shortcutOpen, setShortcutOpen] = useState(false)
  const [shortcutError, setShortcutError] = useState<{
    title: string
    description: string
  } | null>(null)
  const [shortcutNotice, setShortcutNotice] = useState<{
    title: string
    description: string
  } | null>(null)

  const profile = view.profile
  const title = profile.title || profile.id
  const state = sandboxStateLabel(view, t)
  const folders = foldersOf(view)
  const version = profile.imageVersion?.trim()
  const sandboxName = profile.sandbox?.name || profile.image || profile.id
  const mode = profile.sandbox?.mode ?? 'server'

  const shortcuts = useProfileShortcuts(profile.id, shortcutOpen)
  const createShortcut = useCreateProfileShortcut()
  const deleteShortcut = useDeleteProfileShortcut()

  const locationLabel = (location: ShortcutLocation): string =>
    t(location === 'desktop' ? 'shortcut.desktop' : 'shortcut.startMenu')

  const shortcutErrorNotice = (
    error: unknown,
    fallbackTitle: string,
  ): { title: string; description: string } => {
    const body = profileErrorBody(error)
    if (body.code === 'shortcut.requires_desktop_app') {
      return {
        title: messageText(i18n, { code: body.code, params: body.params }),
        description: hintText(i18n, 'shortcut.hint.desktop_app'),
      }
    }
    return {
      title: fallbackTitle,
      description: messageText(i18n, { code: body.code, params: body.params }),
    }
  }

  const createShortcutAt = (location: ShortcutLocation) => {
    setShortcutError(null)
    createShortcut.mutate(
      { profileId: profile.id, location },
      {
        onSuccess: (info) => {
          setShortcutOpen(false)
          setShortcutNotice({
            title: t('shortcut.created'),
            description: info.path,
          })
        },
        onError: (error) => {
          setShortcutError(shortcutErrorNotice(error, t('shortcut.failed')))
        },
      },
    )
  }

  const deleteShortcutAt = (location: ShortcutLocation, path: string) => {
    setShortcutError(null)
    deleteShortcut.mutate(
      { profileId: profile.id, location },
      {
        onSuccess: () => {
          setShortcutOpen(false)
          setShortcutNotice({
            title: t('shortcut.deleted'),
            description: path,
          })
        },
        onError: (error) => {
          setShortcutError(
            shortcutErrorNotice(error, t('shortcut.deleteFailed')),
          )
        },
      },
    )
  }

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

  const existingShortcuts = shortcuts.data ?? []
  const missingShortcutLocations: ShortcutLocation[] = (
    ['desktop', 'start_menu'] as const
  ).filter(
    (location) => !existingShortcuts.some((item) => item.location === location),
  )
  const shortcutBusy = createShortcut.isPending || deleteShortcut.isPending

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
          variant="secondary"
          size="sm"
          onClick={() => {
            setShortcutError(null)
            setShortcutOpen(true)
          }}
        >
          {t('list.shortcut')}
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

      {shortcutNotice ? (
        <Notification
          tone="success"
          title={shortcutNotice.title}
          description={shortcutNotice.description}
          onDismiss={() => {
            setShortcutNotice(null)
          }}
        />
      ) : null}

      <Dialog
        open={shortcutOpen}
        onClose={() => {
          setShortcutOpen(false)
        }}
        title={t('shortcut.title', { title })}
        size="md"
        footer={
          <Button
            variant="secondary"
            onClick={() => {
              setShortcutOpen(false)
            }}
          >
            {tCommon('actions.close')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {shortcutError ? (
            <Notification
              tone="error"
              title={shortcutError.title}
              description={shortcutError.description}
              onDismiss={() => {
                setShortcutError(null)
              }}
            />
          ) : null}
          {shortcuts.isPending ? (
            <p className="sbx-muted m-0 text-sm">{t('shortcut.loading')}</p>
          ) : shortcuts.isError ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-sm font-medium">
                {t('shortcut.loadFailed')}
              </p>
              <ErrorCard error={profileErrorBody(shortcuts.error)} />
            </div>
          ) : (
            <>
              {existingShortcuts.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <p className="m-0 font-medium text-fg">
                    {t('shortcut.existingTitle')}
                  </p>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {existingShortcuts.map((item) => (
                      <li
                        key={item.location}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1"
                      >
                        <span className="text-sm font-medium">
                          {locationLabel(item.location)}
                        </span>
                        <span className="sbx-mono min-w-0 flex-1 text-sm break-all text-fg-muted">
                          {item.path}
                        </span>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={shortcutBusy}
                          onClick={() => {
                            deleteShortcutAt(item.location, item.path)
                          }}
                        >
                          {t('shortcut.delete')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {missingShortcutLocations.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <p className="m-0 font-medium text-fg">
                    {t('shortcut.chooseTitle')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {missingShortcutLocations.map((location) => (
                      <Button
                        key={location}
                        variant="secondary"
                        size="sm"
                        disabled={shortcutBusy}
                        onClick={() => {
                          createShortcutAt(location)
                        }}
                      >
                        {locationLabel(location)}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </Dialog>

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
