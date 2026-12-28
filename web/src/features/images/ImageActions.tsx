// Действия образа (T-3.9.2…4, FR-IMG-16, FR-GEN-04, NFR-SEC-09):
// «Дублировать» — новый идентификатор и заголовок; «Переименовать» — новый
// идентификатор с пояснением о пересборке; «Удалить» — опасное действие с
// вводом идентификатора; при отказе image.in_use — подтверждение второго
// класса с перечнем ссылок и повторением запроса с confirmReferences.
// После действия — инвалидация списка, состояний и профилей.
// Диалоги монтируются при открытии, поэтому состояние сбрасывается само.

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api, queryKeys } from '@/shared/api'
import type { ErrorBody, ImageState } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { deleteImage, duplicateImage, readImageState, renameImage } from './api'
import {
  imageActionErrorBody,
  invalidateImageActionQueries,
} from './image-action-utils'
import { isValidImageId } from './model'

export interface DuplicateImageDialogProps {
  open: boolean
  onClose: () => void
  imageId: string
  /** Заголовок исходного образа: предлагается копии, его можно изменить */
  initialTitle?: string
  onDuplicated?: (newId: string) => void
}

export function DuplicateImageDialog({
  open,
  onClose,
  imageId,
  initialTitle = '',
  onDuplicated,
}: DuplicateImageDialogProps) {
  const { t } = useTranslation(['images', 'common'])
  const queryClient = useQueryClient()
  const [newId, setNewId] = useState('')
  const [title, setTitle] = useState(initialTitle)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ErrorBody | null>(null)

  const trimmedId = newId.trim()
  const idError =
    trimmedId === ''
      ? t('actions.idRequired')
      : !isValidImageId(trimmedId)
        ? t('actions.idInvalid')
        : null

  const close = () => {
    if (saving) return
    setError(null)
    onClose()
  }

  const submit = async () => {
    if (saving || idError !== null) return
    setSaving(true)
    setError(null)
    try {
      const trimmedTitle = title.trim()
      await duplicateImage(imageId, {
        id: trimmedId,
        title: trimmedTitle === '' ? null : trimmedTitle,
      })
      await invalidateImageActionQueries(queryClient)
      setSaving(false)
      onClose()
      onDuplicated?.(trimmedId)
    } catch (cause) {
      setError(imageActionErrorBody(cause))
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('actions.duplicate.title', { id: imageId })}
      size="md"
      onPrimary={() => void submit()}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={saving}>
            {t('actions.cancel', { ns: 'common' })}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={idError !== null}
            onClick={() => void submit()}
          >
            {t('actions.duplicate.confirm')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <p className="sbx-muted m-0 text-md">
          {t('actions.duplicate.description')}
        </p>
        {error ? (
          <ApiErrorCard
            title={t('actions.duplicate.failed')}
            error={error}
            namespaces={['images', 'network']}
          />
        ) : null}
        <Field
          label={t('actions.idLabel')}
          hint={t('actions.idHint')}
          error={idError ?? undefined}
        >
          <Input
            mono
            value={newId}
            placeholder="my-image"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={idError !== null ? true : undefined}
            onChange={(event) => setNewId(event.target.value)}
          />
        </Field>
        <Field
          label={t('actions.titleLabel')}
          hint={t('actions.duplicate.titleHint')}
        >
          <Input
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  )
}

export interface RenameImageDialogProps {
  open: boolean
  onClose: () => void
  imageId: string
  onRenamed?: (newId: string) => void
}

export function RenameImageDialog({
  open,
  onClose,
  imageId,
  onRenamed,
}: RenameImageDialogProps) {
  const { t } = useTranslation(['images', 'common'])
  const queryClient = useQueryClient()
  const [newId, setNewId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ErrorBody | null>(null)

  const trimmedId = newId.trim()
  const idError =
    trimmedId === ''
      ? t('actions.idRequired')
      : !isValidImageId(trimmedId)
        ? t('actions.idInvalid')
        : trimmedId === imageId
          ? t('actions.rename.same')
          : null

  const close = () => {
    if (saving) return
    setError(null)
    onClose()
  }

  const submit = async () => {
    if (saving || idError !== null) return
    setSaving(true)
    setError(null)
    try {
      await renameImage(imageId, { id: trimmedId })
      await invalidateImageActionQueries(queryClient, imageId)
      setSaving(false)
      onClose()
      onRenamed?.(trimmedId)
    } catch (cause) {
      setError(imageActionErrorBody(cause))
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('actions.rename.title', { id: imageId })}
      size="md"
      onPrimary={() => void submit()}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={saving}>
            {t('actions.cancel', { ns: 'common' })}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={idError !== null}
            onClick={() => void submit()}
          >
            {t('actions.rename.confirm')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <p className="sbx-muted m-0 text-md">{t('actions.rename.note')}</p>
        {error ? (
          <ApiErrorCard
            title={t('actions.rename.failed')}
            error={error}
            namespaces={['images', 'network']}
          />
        ) : null}
        <Field
          label={t('dialog.rename.fieldLabel')}
          hint={t('dialog.rename.fieldHint')}
          error={idError ?? undefined}
        >
          <Input
            mono
            value={newId}
            placeholder="my-image"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={idError !== null ? true : undefined}
            onChange={(event) => setNewId(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  )
}

export interface DeleteImageDialogProps {
  open: boolean
  onClose: () => void
  imageId: string
  /** Состояние образа из списка: ссылки показываются без отдельного запроса */
  state?: ImageState
  onDeleted?: (imageId: string) => void
}

interface InUseReferences {
  profiles: string[]
  sandboxes: string[]
}

/** Ссылки из подробностей отказа image.in_use: коды image.in_use.profile/sandbox */
function inUseReferencesFrom(body: ErrorBody): InUseReferences {
  const profiles = new Set<string>()
  const sandboxes = new Set<string>()
  for (const detail of body.details ?? []) {
    const name = detail.params?.['name']
    if (typeof name !== 'string' || name === '') continue
    if (detail.code === 'image.in_use.profile') profiles.add(name)
    if (detail.code === 'image.in_use.sandbox') sandboxes.add(name)
  }
  return { profiles: [...profiles], sandboxes: [...sandboxes] }
}

export function DeleteImageDialog({
  open,
  onClose,
  imageId,
  state: knownState,
  onDeleted,
}: DeleteImageDialogProps) {
  const { t } = useTranslation(['images', 'common', 'sandboxes'])
  const queryClient = useQueryClient()
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<ErrorBody | null>(null)
  // Подтверждение второго класса: ядро перечислило ссылки и ждёт признак
  const [inUse, setInUse] = useState<InUseReferences | null>(null)

  const stateQuery = useQuery({
    queryKey: ['library', 'images', 'states', imageId],
    queryFn: () => readImageState(imageId),
    enabled: open && knownState === undefined,
  })

  const references = (knownState ?? stateQuery.data)?.references
  const referenceGroups = [
    {
      key: 'profiles',
      label: 'actions.delete.referencesProfiles',
      items: references?.profiles ?? [],
    },
    {
      key: 'sandboxes',
      label: 'actions.delete.referencesSandboxes',
      items: references?.sandboxes ?? [],
    },
    {
      key: 'tars',
      label: 'actions.delete.referencesTars',
      items: references?.tars ?? [],
    },
    {
      key: 'templates',
      label: 'actions.delete.referencesTemplates',
      items: references?.templates ?? [],
    },
  ].filter((group) => group.items.length > 0)

  const sandboxNames = inUse?.sandboxes ?? []
  const sandboxesQuery = useQuery({
    queryKey: queryKeys.sandboxes,
    queryFn: () => api.listSandboxes(),
    enabled: open && sandboxNames.length > 0,
  })

  const sandboxStatus = (name: string): string => {
    const found = sandboxesQuery.data?.find((item) => item.name === name)
    if (found === undefined) {
      return t('actions.delete.sandboxStatusUnknown')
    }
    if (found.status === 'running') return t('sandboxes:list.statusRunning')
    if (found.status === 'stopped') return t('sandboxes:list.statusStopped')
    return found.status === ''
      ? t('actions.delete.sandboxStatusUnknown')
      : found.status
  }

  const close = () => {
    if (deleting) return
    setError(null)
    setInUse(null)
    onClose()
  }

  const remove = async (confirmReferences: boolean) => {
    if (deleting) return
    setDeleting(true)
    setError(null)
    try {
      if (confirmReferences) {
        await deleteImage(imageId, { confirmReferences: true })
      } else {
        await deleteImage(imageId)
      }
      await invalidateImageActionQueries(queryClient, imageId)
      setDeleting(false)
      onClose()
      onDeleted?.(imageId)
    } catch (cause) {
      if (cause instanceof ApiError && cause.body.code === 'image.in_use') {
        const parsed = inUseReferencesFrom(cause.body)
        if (parsed.profiles.length > 0 || parsed.sandboxes.length > 0) {
          setInUse(parsed)
          setError(null)
        } else if (
          (references?.profiles.length ?? 0) > 0 ||
          (references?.sandboxes.length ?? 0) > 0
        ) {
          setInUse({
            profiles: references?.profiles ?? [],
            sandboxes: references?.sandboxes ?? [],
          })
          setError(null)
        } else {
          setError(cause.body)
        }
      } else {
        setError(imageActionErrorBody(cause))
      }
      setDeleting(false)
    }
  }

  const secondClass = inUse !== null

  return (
    <ConfirmDialog
      open={open}
      onClose={close}
      onConfirm={() => void remove(secondClass)}
      destructive
      title={t('actions.delete.title', { id: imageId })}
      description={
        secondClass
          ? t('actions.delete.inUseDescription', { id: imageId })
          : t('actions.delete.description', { id: imageId })
      }
      consequences={[
        secondClass
          ? t('actions.delete.inUseConsequence')
          : t('actions.delete.consequence'),
      ]}
      requireName={secondClass ? undefined : imageId}
      nameLabel={t('actions.delete.nameLabel', { id: imageId })}
      confirmLabel={t('actions.delete.confirm')}
    >
      {error ? (
        <ApiErrorCard
          title={t('actions.delete.failed')}
          error={error}
          namespaces={['images', 'network']}
        />
      ) : null}
      {secondClass ? (
        <section
          aria-label={t('actions.delete.referencesTitle')}
          className="flex flex-col gap-1"
        >
          <p className="m-0 text-sm font-medium">
            {t('actions.delete.referencesTitle')}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-md">
            {inUse.profiles.length > 0 ? (
              <li>
                {t('actions.delete.referencesProfiles', {
                  items: inUse.profiles.join(', '),
                })}
              </li>
            ) : null}
            {inUse.sandboxes.length > 0 ? (
              <li>
                {t('actions.delete.sandboxReferencesTitle')}
                <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
                  {inUse.sandboxes.map((name) => (
                    <li key={name}>
                      {t('actions.delete.sandboxReference', {
                        name,
                        status: sandboxStatus(name),
                      })}
                    </li>
                  ))}
                </ul>
              </li>
            ) : null}
          </ul>
        </section>
      ) : referenceGroups.length > 0 ? (
        <section
          aria-label={t('actions.delete.referencesTitle')}
          className="flex flex-col gap-1"
        >
          <p className="m-0 text-sm font-medium">
            {t('actions.delete.referencesTitle')}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-md">
            {referenceGroups.map((group) => (
              <li key={group.key}>
                {t(group.label, { items: group.items.join(', ') })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </ConfirmDialog>
  )
}
