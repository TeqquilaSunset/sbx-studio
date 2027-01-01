// Карточка профиля запуска (SC-02, FR-PRF-01, FR-PRF-13): образ и версия,
// папки, режим, провайдер, состояние песочницы, адрес и действия. Удаление —
// подтверждение класса 2 с перечнем того, что пропадёт. Дублирование, экспорт
// в sbxenv.yaml и экспорт профиля файлом — действия 0.2 (FR-PRF-11/12).

import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { AppWindow, Copy, Download, FileCode, Trash2 } from 'lucide-react'

import { api } from '@/shared/api'
import type {
  ErrorBody,
  ProfileView,
  SbxenvExport,
  ShortcutLocation,
} from '@/shared/api/contracts'
import { downloadText } from '@/shared/lib/download-text'
import { profileErrorBody } from './error-body'
import { validateProfileId } from './model'
import { SwitchReleaseDialog } from './SwitchReleaseDialog'
import type { ReleaseUpdate } from '@/features/catalog/model'
import { ErrorCard } from '@/features/shell/states'
import { hintText, messageText } from '@/features/shell/message-text'
import { ActionMenu } from '@/shared/ui/action-menu'
import { Button, buttonVariants } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'

import { useLaunch } from './launch-context'
import {
  useCreateProfileShortcut,
  useDeleteProfile,
  useDeleteProfileShortcut,
  useDuplicateProfile,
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

export function ProfileCard({
  view,
  update = null,
}: {
  view: ProfileView
  update?: ReleaseUpdate | null
}) {
  const { t, i18n } = useTranslation('runs')
  const { t: tCommon } = useTranslation('common')
  const navigate = useNavigate()
  const controller = useLaunch()
  const remove = useDeleteProfile()
  const duplicate = useDuplicateProfile()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [switchOpen, setSwitchOpen] = useState(false)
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
  const [duplicateOpen, setDuplicateOpen] = useState(false)
  const [duplicateId, setDuplicateId] = useState('')
  const [duplicateTitle, setDuplicateTitle] = useState('')
  const [duplicateError, setDuplicateError] = useState<ErrorBody | null>(null)
  const [sbxenvOpen, setSbxenvOpen] = useState(false)
  const [sbxenvData, setSbxenvData] = useState<SbxenvExport | null>(null)
  const [sbxenvLoading, setSbxenvLoading] = useState(false)
  const [sbxenvError, setSbxenvError] = useState<ErrorBody | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState<ErrorBody | null>(null)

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

  const openDuplicate = () => {
    setDuplicateId('')
    setDuplicateTitle('')
    setDuplicateError(null)
    setDuplicateOpen(true)
  }

  const duplicateIdProblem =
    duplicateId.trim() === ''
      ? 'required'
      : validateProfileId(duplicateId.trim())

  const confirmDuplicate = () => {
    const id = duplicateId.trim()
    if (duplicateIdProblem !== null) return
    setDuplicateError(null)
    const nextTitle = duplicateTitle.trim()
    duplicate.mutate(
      {
        profileId: profile.id,
        body: { id, title: nextTitle === '' ? null : nextTitle },
      },
      {
        onSuccess: () => {
          setDuplicateOpen(false)
        },
        onError: (error) => {
          setDuplicateError(profileErrorBody(error))
        },
      },
    )
  }

  const openSbxenv = () => {
    setSbxenvOpen(true)
    setSbxenvData(null)
    setSbxenvError(null)
    setSbxenvLoading(true)
    void api
      .profileSbxenv(profile.id)
      .then((result) => {
        setSbxenvData(result)
      })
      .catch((error: unknown) => {
        setSbxenvError(profileErrorBody(error))
      })
      .finally(() => {
        setSbxenvLoading(false)
      })
  }

  const downloadSbxenv = () => {
    if (sbxenvData === null) return
    downloadText('sbxenv.yaml', sbxenvData.yaml, 'application/yaml')
  }

  const exportProfile = async () => {
    setExportBusy(true)
    setExportError(null)
    try {
      const document = await api.exportProfile(profile.id)
      downloadText(
        `${profile.id}.sbxprofile.json`,
        JSON.stringify(document, null, 2),
        'application/json',
      )
    } catch (error) {
      setExportError(profileErrorBody(error))
    } finally {
      setExportBusy(false)
    }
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

      {update ? (
        <div
          data-testid="profile-release-update"
          className="flex flex-wrap items-center gap-2 rounded-sm border border-warning bg-surface-2 px-3 py-2 text-sm"
        >
          <span className="font-medium text-warning">
            {t('update.available', { version: update.latestVersion })}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setSwitchOpen(true)}
          >
            {t('update.switch')}
          </Button>
        </div>
      ) : null}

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
        <ActionMenu
          label={t('list.actionsAria', { title })}
          items={[
            {
              id: 'duplicate',
              label: t('list.duplicate'),
              icon: Copy,
              onSelect: openDuplicate,
            },
            {
              id: 'sbxenv',
              label: t('list.exportSbxenv'),
              icon: FileCode,
              onSelect: openSbxenv,
            },
            {
              id: 'export-profile',
              label: t('list.exportProfile'),
              icon: Download,
              disabled: exportBusy,
              onSelect: () => {
                void exportProfile()
              },
            },
            {
              id: 'shortcut',
              label: t('list.shortcut'),
              icon: AppWindow,
              onSelect: () => {
                setShortcutError(null)
                setShortcutOpen(true)
              },
            },
            {
              id: 'delete',
              label: t('list.delete'),
              icon: Trash2,
              destructive: true,
              onSelect: () => {
                setDeleteError(null)
                setDeleteOpen(true)
              },
            },
          ]}
        />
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

      {switchOpen && update ? (
        <SwitchReleaseDialog
          open
          targets={[{ profile: view, version: update.latestVersion }]}
          onClose={() => setSwitchOpen(false)}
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

      {exportError ? <ErrorCard error={exportError} /> : null}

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

      <Dialog
        open={duplicateOpen}
        onClose={() => setDuplicateOpen(false)}
        title={t('duplicate.title', { title })}
        onPrimary={() => {
          if (duplicateIdProblem === null && !duplicate.isPending) {
            confirmDuplicate()
          }
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDuplicateOpen(false)}>
              {t('duplicate.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={duplicate.isPending}
              disabled={duplicateIdProblem !== null || duplicate.isPending}
              onClick={confirmDuplicate}
            >
              {t('duplicate.confirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm text-fg-muted">
            {t('duplicate.description')}
          </p>
          <Field
            label={t('duplicate.idLabel')}
            hint={t('duplicate.idHint')}
            error={
              duplicateId.trim() === ''
                ? t('duplicate.idRequired')
                : duplicateIdProblem === null
                  ? undefined
                  : t('form.id.invalid')
            }
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={duplicateId}
              onChange={(event) => {
                setDuplicateId(event.target.value)
              }}
            />
          </Field>
          <Field
            label={t('duplicate.titleLabel')}
            hint={t('duplicate.titleHint')}
          >
            <Input
              autoComplete="off"
              value={duplicateTitle}
              onChange={(event) => {
                setDuplicateTitle(event.target.value)
              }}
            />
          </Field>
          {duplicateError ? <ErrorCard error={duplicateError} /> : null}
        </div>
      </Dialog>

      <Dialog
        open={sbxenvOpen}
        onClose={() => setSbxenvOpen(false)}
        title={t('sbxenv.title')}
        onPrimary={() => {
          if (sbxenvData !== null && !sbxenvLoading) downloadSbxenv()
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => setSbxenvOpen(false)}>
              {t('duplicate.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={sbxenvData === null || sbxenvLoading}
              onClick={downloadSbxenv}
            >
              {t('sbxenv.download')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm">{t('sbxenv.description')}</p>
          {sbxenvLoading ? (
            <p className="m-0 text-sm text-fg-muted" role="status">
              {t('sbxenv.loading')}
            </p>
          ) : null}
          {sbxenvError ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-sm font-medium">{t('sbxenv.failed')}</p>
              <ErrorCard error={sbxenvError} />
            </div>
          ) : null}
          {sbxenvData ? (
            <div className="flex flex-col gap-1">
              <p className="m-0 text-sm font-medium">
                {t('sbxenv.limitationsTitle')}
              </p>
              {(sbxenvData.limitations ?? []).length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">
                  {t('sbxenv.noLimitations')}
                </p>
              ) : (
                <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
                  {(sbxenvData.limitations ?? []).map((item, index) => (
                    <li key={index}>{messageText(i18n, item)}</li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      </Dialog>
    </article>
  )
}
