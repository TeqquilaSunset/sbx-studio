// Раздел «Библиотеки образов» (FR-APP-02): список, добавить (создать новую
// или подключить существующую папку), переименовать, убрать из списка,
// сделать текущей. Изменения — PATCH настроек; удаление из списка файлы
// на диске не трогает. Ошибка сохранения — карточка ошибки; диалог остаётся
// открытым и введённое не теряется, сброс — только после успеха.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { LibraryRef, Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableStateRow,
} from '@/shared/ui/table'

import { SaveErrorCard } from './SaveErrorCard'

type DialogState =
  | { kind: 'rename'; library: LibraryRef }
  | { kind: 'remove'; library: LibraryRef }
  | null

/** lib-xxxxxxxx по образцу ядра (store/settings.py) */
function newLibraryId(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  return (
    'lib-' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  )
}

/** Имя по умолчанию — имя папки */
function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== '')
  return parts.at(-1) ?? path
}

export function LibrariesSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const libraries = settings.libraries ?? []
  const currentId = settings.currentLibrary ?? null

  const [dialog, setDialog] = useState<DialogState>(null)
  const [renameName, setRenameName] = useState('')
  const [addPath, setAddPath] = useState('')
  const [addName, setAddName] = useState('')

  const closeDialog = () => {
    setDialog(null)
    setRenameName('')
  }

  const openRename = (library: LibraryRef) => {
    setDialog({ kind: 'rename', library })
    setRenameName(library.name)
  }

  const addLibrary = () => {
    const path = addPath.trim()
    if (path === '') return
    const name = addName.trim() !== '' ? addName.trim() : basename(path)
    // Форма очищается только при успехе: при ошибке введённое остаётся
    update.mutate(
      { libraries: [...libraries, { id: newLibraryId(), name, path }] },
      {
        onSuccess: () => {
          setAddPath('')
          setAddName('')
        },
      },
    )
  }

  const renameLibrary = () => {
    if (!dialog || dialog.kind !== 'rename') return
    const name = renameName.trim()
    if (name === '') return
    // Диалог закрывается только при успехе
    update.mutate(
      {
        libraries: libraries.map((library) =>
          library.id === dialog.library.id ? { ...library, name } : library,
        ),
      },
      { onSuccess: closeDialog },
    )
  }

  const removeLibrary = () => {
    if (!dialog || dialog.kind !== 'remove') return
    update.mutate(
      {
        libraries: libraries.filter(
          (library) => library.id !== dialog.library.id,
        ),
      },
      { onSuccess: closeDialog },
    )
  }

  const titleId = 'settings-libraries-title'
  const pathId = 'settings-library-path'
  const nameId = 'settings-library-name'
  const renameNameId = 'settings-library-rename-name'

  const dialogLibrary = dialog?.library ?? null
  const dialogOpen = dialog !== null

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-semibold">
        {t('libraries.title')}
      </h2>

      <Table aria-label={t('libraries.tableLabel')}>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[28%]">{t('libraries.name')}</TableHead>
            <TableHead>{t('libraries.path')}</TableHead>
            <TableHead className="w-[1%]" colSpan={2} />
          </TableRow>
        </TableHeader>
        {libraries.length === 0 ? (
          <TableStateRow state="empty" colSpan={4}>
            {t('libraries.empty')}
          </TableStateRow>
        ) : (
          <TableBody>
            {libraries.map((library) => {
              const isCurrent = library.id === currentId
              return (
                <TableRow key={library.id} data-library-id={library.id}>
                  <TableCell className="max-w-[240px] truncate font-medium">
                    {library.name}
                  </TableCell>
                  <TableCell className="max-w-[300px] truncate font-mono text-base">
                    {library.path}
                  </TableCell>
                  <TableCell>
                    {isCurrent ? (
                      <StatusBadge tone="success">
                        {t('libraries.current')}
                      </StatusBadge>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          update.mutate({ currentLibrary: library.id })
                        }}
                        aria-label={t('libraries.makeCurrentAria', {
                          name: library.name,
                        })}
                      >
                        {t('libraries.makeCurrent')}
                      </Button>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          openRename(library)
                        }}
                        aria-label={t('libraries.renameAria', {
                          name: library.name,
                        })}
                      >
                        {t('libraries.rename')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setDialog({ kind: 'remove', library })
                        }}
                        aria-label={t('libraries.removeAria', {
                          name: library.name,
                        })}
                      >
                        {t('libraries.remove')}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        )}
      </Table>

      <Dialog
        open={dialogOpen && dialog?.kind === 'rename'}
        onClose={closeDialog}
        title={t('libraries.renameTitle', { name: dialogLibrary?.name ?? '' })}
        footer={
          <>
            <Button variant="secondary" onClick={closeDialog}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={
                renameName.trim() === '' ||
                (update.isPending && update.variables?.libraries !== undefined)
              }
              onClick={renameLibrary}
            >
              {t('libraries.renameApply')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('libraries.renameLabel')}>
            <Input
              id={renameNameId}
              value={renameName}
              maxLength={80}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setRenameName(event.target.value)
              }}
            />
          </Field>
          {dialog?.kind === 'rename' && update.error ? (
            <SaveErrorCard error={update.error} />
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={dialogOpen && dialog?.kind === 'remove'}
        onClose={closeDialog}
        onConfirm={removeLibrary}
        title={t('libraries.removeTitle', { name: dialogLibrary?.name ?? '' })}
        description={t('libraries.removeText')}
        consequences={[
          t('libraries.removeConsequence', {
            name: dialogLibrary?.name ?? '',
            path: dialogLibrary?.path ?? '',
          }),
        ]}
        keeps={[t('libraries.removeKeep')]}
        confirmLabel={t('libraries.removeApply')}
      />

      <form
        className="flex w-full max-w-[560px] flex-col gap-3"
        aria-label={t('libraries.addTitle')}
        onSubmit={(event) => {
          event.preventDefault()
          addLibrary()
        }}
      >
        <h3 className="m-0 text-md font-medium">{t('libraries.addTitle')}</h3>
        <Field label={t('libraries.pathLabel')} hint={t('libraries.pathHint')}>
          <Input
            id={pathId}
            mono
            value={addPath}
            autoComplete="off"
            spellCheck={false}
            required
            onChange={(event) => {
              setAddPath(event.target.value)
            }}
          />
        </Field>
        <Field label={t('libraries.nameLabel')}>
          <Input
            id={nameId}
            value={addName}
            maxLength={80}
            placeholder={t('libraries.namePlaceholder')}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setAddName(event.target.value)
            }}
          />
        </Field>
        <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
          <div className="flex w-[220px] flex-col gap-1">
            <Button
              type="submit"
              variant="secondary"
              disabled={addPath.trim() === '' || update.isPending}
            >
              {t('libraries.create')}
            </Button>
            <p className="m-0 text-sm text-fg-muted">
              {t('libraries.createHint')}
            </p>
          </div>
          <div className="flex w-[220px] flex-col gap-1">
            <Button
              type="submit"
              variant="secondary"
              disabled={addPath.trim() === '' || update.isPending}
            >
              {t('libraries.attach')}
            </Button>
            <p className="m-0 text-sm text-fg-muted">
              {t('libraries.attachHint')}
            </p>
          </div>
        </div>
        {update.error && dialog === null ? (
          <SaveErrorCard error={update.error} />
        ) : null}
      </form>
    </section>
  )
}
