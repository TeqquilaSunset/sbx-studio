// Диалог создания сетевой группы: имя файла (groups/<имя>.yaml) с проверкой.
// Ядро имя группы не проверяет, поэтому интерфейс требует безопасное имя
// файла — буквы, цифры, дефисы, длина 2-41 (как у образов, 5.2.5).

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import type { ErrorBody } from '@/shared/api/contracts'
import { Dialog } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { ApiErrorCard, errorBodyOf } from './ApiErrorCard'
import { listNetworkGroups } from './api'
import { isValidGroupId } from './model'

export interface NewGroupDialogProps {
  open: boolean
  onClose: () => void
  /** Имя принято: открыть редактор новой группы */
  onCreated: (id: string) => void
}

export function NewGroupDialog({
  open,
  onClose,
  onCreated,
}: NewGroupDialogProps) {
  const { t } = useTranslation('network')
  const queryClient = useQueryClient()
  const [id, setId] = useState('')
  const [exists, setExists] = useState(false)
  const [checking, setChecking] = useState(false)
  const [readError, setReadError] = useState<ErrorBody | null>(null)

  const trimmed = id.trim()
  const valid = isValidGroupId(trimmed)

  const submit = async () => {
    if (!valid || checking) return
    setChecking(true)
    setReadError(null)
    try {
      // Имя занято проверяется по списку; ядро вернёт конфликт при сохранении
      const summaries = await queryClient.ensureQueryData({
        queryKey: ['library', 'network', 'ids'],
        queryFn: listNetworkGroups,
        staleTime: 5_000,
      })
      if (summaries.some((summary) => summary.id === trimmed)) {
        setExists(true)
        return
      }
      onCreated(trimmed)
      setId('')
      setExists(false)
    } catch (error) {
      setReadError(errorBodyOf(error))
    } finally {
      setChecking(false)
    }
  }

  const close = () => {
    onClose()
    setId('')
    setExists(false)
    setReadError(null)
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('new.title')}
      onPrimary={() => {
        if (valid && !exists) void submit()
      }}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {t('new.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!valid || exists}
            loading={checking}
            onClick={() => void submit()}
          >
            {t('new.create')}
          </Button>
        </>
      }
    >
      {readError !== null ? (
        <ApiErrorCard
          title={t('new.listFailed')}
          error={readError}
          namespaces={['network']}
          onRetry={() => void submit()}
          showDiagnostics
        />
      ) : null}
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
          placeholder="internal-services"
          spellCheck={false}
          aria-invalid={trimmed !== '' && !valid ? true : undefined}
          onChange={(event) => {
            setId(event.target.value)
            setExists(false)
            setReadError(null)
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
