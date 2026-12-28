// Раздел «Библиотеки образов» (FR-LIB-01): список — GET /libraries,
// создать новую и подключить существующую — POST /libraries (create
// true/false; папка создаётся со стартовым набором или проверяется по
// манифесту library.yaml), переименовать — PATCH /libraries/{id},
// убрать — DELETE /libraries/{id} (последнюю из списка убрать нельзя —
// 409 library.last_one), сделать текущей — PATCH /settings {currentLibrary}.
// Удаление из списка файлы на диске не трогает. Ошибка — карточка по
// ErrorBody (коды переводятся словарями), диалог остаётся открытым,
// введённое не теряется; сброс — только после успеха.

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api, queryKeys } from '@/shared/api'
import type { LibraryCreateRequest, LibraryOut } from '@/shared/api/contracts'
import { librariesKey, useLibraries } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { FolderPicker } from '@/features/onboarding/FolderPicker'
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

type DialogState =
  | { kind: 'add' }
  | { kind: 'rename'; library: LibraryOut }
  | { kind: 'remove'; library: LibraryOut }
  | null

export function LibrariesSection() {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const libraries = useLibraries()

  const [dialog, setDialog] = useState<DialogState>(null)
  const [renameName, setRenameName] = useState('')
  const [addPath, setAddPath] = useState('')
  const [addName, setAddName] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)

  const rows = libraries.data ?? []

  /** После правки списка ядро могло сменить текущую библиотеку */
  const invalidateAfter = () => {
    void queryClient.invalidateQueries({ queryKey: librariesKey })
    void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }

  const add = useMutation({
    mutationFn: (request: LibraryCreateRequest) =>
      api.createOrAttachLibrary(request),
    onSuccess: () => {
      // Форма очищается только при успехе: при ошибке введённое остаётся
      setAddPath('')
      setAddName('')
      setPickerOpen(false)
      setDialog(null)
      invalidateAfter()
    },
  })

  const rename = useMutation({
    mutationFn: (vars: { id: string; name: string }) =>
      api.renameLibrary(vars.id, vars.name),
    onSuccess: () => {
      setDialog(null)
      setRenameName('')
      invalidateAfter()
    },
  })

  const remove = useMutation({
    mutationFn: (id: string) => api.removeLibrary(id),
    onSuccess: () => {
      setDialog(null)
      invalidateAfter()
    },
  })

  const makeCurrent = useMutation({
    mutationFn: (id: string) => api.patchSettings({ currentLibrary: id }),
    onSuccess: () => invalidateAfter(),
  })

  const closeDialog = () => {
    setDialog(null)
    setRenameName('')
    setPickerOpen(false)
    add.reset()
  }

  const submitAdd = (create: boolean) => {
    const path = addPath.trim()
    if (path === '') return
    const name = addName.trim() !== '' ? addName.trim() : undefined
    add.mutate({ path, name, create })
  }

  const submitRename = () => {
    if (!dialog || dialog.kind !== 'rename') return
    const name = renameName.trim()
    if (name === '') return
    rename.mutate({ id: dialog.library.id, name })
  }

  const submitRemove = () => {
    if (!dialog || dialog.kind !== 'remove') return
    remove.mutate(dialog.library.id)
  }

  /** Ошибка «сделать текущей»: у кнопки своей карточки в форме нет */
  const makeCurrentBody =
    makeCurrent.error instanceof ApiError ? makeCurrent.error.body : null

  const titleId = 'settings-libraries-title'

  const dialogLibrary =
    dialog?.kind === 'rename' || dialog?.kind === 'remove'
      ? dialog.library
      : null
  const dialogOpen = dialog !== null

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={titleId} className="m-0 flex-1 text-lg font-medium">
          {t('libraries.title')}
        </h2>
        <Button
          variant="primary"
          onClick={() => {
            setDialog({ kind: 'add' })
            add.reset()
          }}
        >
          {t('libraries.addButton')}
        </Button>
      </div>

      <Table aria-label={t('libraries.tableLabel')}>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[28%]">{t('libraries.name')}</TableHead>
            <TableHead>{t('libraries.path')}</TableHead>
            <TableHead className="w-[1%]" colSpan={2} />
          </TableRow>
        </TableHeader>
        {libraries.isPending ? (
          <TableStateRow state="loading" colSpan={4}>
            {t('libraries.loading')}
          </TableStateRow>
        ) : libraries.isError ? (
          <TableStateRow state="error" colSpan={4}>
            {t('libraries.loadFailed')}
          </TableStateRow>
        ) : rows.length === 0 ? (
          <TableStateRow state="empty" colSpan={4}>
            {t('libraries.empty')}
          </TableStateRow>
        ) : (
          <TableBody>
            {rows.map((library) => (
              <TableRow key={library.id} data-library-id={library.id}>
                <TableCell className="max-w-[240px] truncate font-medium">
                  {library.name}
                </TableCell>
                <TableCell className="max-w-[300px] truncate font-mono text-base">
                  {library.path}
                </TableCell>
                <TableCell>
                  {library.isCurrent ? (
                    <StatusBadge tone="success">
                      {t('libraries.current')}
                    </StatusBadge>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={
                        makeCurrent.isPending &&
                        makeCurrent.variables === library.id
                      }
                      disabled={
                        makeCurrent.isPending &&
                        makeCurrent.variables !== library.id
                      }
                      onClick={() => makeCurrent.mutate(library.id)}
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
                      disabled={makeCurrent.isPending}
                      onClick={() => {
                        setDialog({ kind: 'rename', library })
                        setRenameName(library.name)
                        rename.reset()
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
                      disabled={makeCurrent.isPending}
                      onClick={() => {
                        setDialog({ kind: 'remove', library })
                        remove.reset()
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
            ))}
          </TableBody>
        )}
      </Table>

      {makeCurrentBody && !dialogOpen ? (
        <ApiErrorCard
          title={t('libraries.actionFailed')}
          error={makeCurrentBody}
          namespaces={['settings']}
        />
      ) : null}

      <Dialog
        open={dialogOpen && dialog?.kind === 'rename'}
        onClose={closeDialog}
        title={t('libraries.renameTitle', { name: dialogLibrary?.name ?? '' })}
        onPrimary={() => {
          if (renameName.trim() !== '' && !rename.isPending) submitRename()
        }}
        footer={
          <>
            <Button variant="secondary" onClick={closeDialog}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={renameName.trim() === '' || rename.isPending}
              onClick={submitRename}
            >
              {t('libraries.renameApply')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('libraries.renameLabel')}>
            <Input
              value={renameName}
              maxLength={120}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setRenameName(event.target.value)
                rename.reset()
              }}
            />
          </Field>
          {rename.error instanceof ApiError ? (
            <ApiErrorCard
              title={t('libraries.actionFailed')}
              error={rename.error.body}
              namespaces={['settings']}
            />
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={dialogOpen && dialog?.kind === 'remove'}
        onClose={closeDialog}
        onConfirm={submitRemove}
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
      >
        {/* Ошибка внутри диалога подтверждения: последнюю убрать нельзя */}
        {remove.error instanceof ApiError ? (
          <ApiErrorCard
            title={t('libraries.actionFailed')}
            error={remove.error.body}
            namespaces={['settings']}
          />
        ) : null}
      </ConfirmDialog>

      <Dialog
        open={dialogOpen && dialog?.kind === 'add'}
        onClose={closeDialog}
        title={t('libraries.addTitle')}
        size="md"
        footer={
          <Button variant="secondary" onClick={closeDialog}>
            {t('common:actions.close')}
          </Button>
        }
      >
        <form
          className="flex w-full flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            submitAdd(true)
          }}
        >
          <Field
            label={t('libraries.pathLabel')}
            hint={t('libraries.pathHint')}
          >
            <div className="flex items-center gap-2">
              <Input
                mono
                value={addPath}
                autoComplete="off"
                spellCheck={false}
                required
                onChange={(event) => {
                  setAddPath(event.target.value)
                  add.reset()
                }}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => setPickerOpen(true)}
              >
                {t('libraries.chooseFolder')}
              </Button>
            </div>
          </Field>
          <Field label={t('libraries.nameLabel')}>
            <Input
              value={addName}
              maxLength={120}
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
                type="button"
                variant="secondary"
                loading={add.isPending && add.variables?.create === true}
                disabled={addPath.trim() === '' || add.isPending}
                onClick={() => submitAdd(true)}
              >
                {t('libraries.create')}
              </Button>
              <p className="m-0 text-sm text-fg-muted">
                {t('libraries.createHint')}
              </p>
            </div>
            <div className="flex w-[220px] flex-col gap-1">
              <Button
                type="button"
                variant="secondary"
                loading={add.isPending && add.variables?.create === false}
                disabled={addPath.trim() === '' || add.isPending}
                onClick={() => submitAdd(false)}
              >
                {t('libraries.attach')}
              </Button>
              <p className="m-0 text-sm text-fg-muted">
                {t('libraries.attachHint')}
              </p>
            </div>
          </div>
          {add.error instanceof ApiError ? (
            <ApiErrorCard
              title={t('libraries.addError')}
              error={add.error.body}
              namespaces={['settings']}
            />
          ) : null}
        </form>
      </Dialog>

      {dialogOpen && dialog?.kind === 'add' && pickerOpen ? (
        <FolderPicker
          open
          initialPath={addPath}
          onClose={() => setPickerOpen(false)}
          onChoose={(path) => {
            setAddPath(path)
            setPickerOpen(false)
            add.reset()
          }}
        />
      ) : null}
    </section>
  )
}
