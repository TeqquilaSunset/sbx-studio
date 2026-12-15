// Диалог создания образа: имя файла (images/<имя>.yaml) с проверкой по
// правилу 5.2.5 — буквы, цифры, дефисы, длина 2-41.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { Dialog } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { listImages } from './api'
import { isValidImageId } from './model'

export interface NewImageDialogProps {
  open: boolean
  onClose: () => void
  /** Имя принято: открыть редактор нового образа */
  onCreated: (id: string) => void
}

export function NewImageDialog({
  open,
  onClose,
  onCreated,
}: NewImageDialogProps) {
  const { t } = useTranslation('images')
  const queryClient = useQueryClient()
  const [id, setId] = useState('')
  const [exists, setExists] = useState(false)

  const trimmed = id.trim()
  const valid = isValidImageId(trimmed)

  const submit = async () => {
    if (!valid) return
    // Имя занято проверяется по списку; ядро отклонит конфликт при сохранении
    const summaries = await queryClient.ensureQueryData({
      queryKey: ['library', 'images', 'ids'],
      queryFn: listImages,
      staleTime: 5_000,
    })
    if (summaries.some((summary) => summary.id === trimmed)) {
      setExists(true)
      return
    }
    onCreated(trimmed)
    setId('')
    setExists(false)
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        onClose()
        setId('')
        setExists(false)
      }}
      title={t('new.title')}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() => {
              onClose()
              setId('')
              setExists(false)
            }}
          >
            {t('new.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!valid || exists}
            onClick={() => void submit()}
          >
            {t('new.create')}
          </Button>
        </>
      }
    >
      <Field
        label={t('new.idLabel')}
        hint={t('new.idHint')}
        error={
          trimmed !== '' && !valid
            ? t('new.idInvalid')
            : exists
              ? t('new.idExists', { id: trimmed })
              : undefined
        }
      >
        <Input
          mono
          value={id}
          placeholder="python-tools"
          spellCheck={false}
          aria-invalid={trimmed !== '' && !valid ? true : undefined}
          onChange={(event) => {
            setId(event.target.value)
            setExists(false)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void submit()
            }
          }}
        />
      </Field>
    </Dialog>
  )
}
