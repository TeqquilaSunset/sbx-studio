// Диалог «Обновить пароль» (T-3.14.20, FR-REG-16): при ответе 401 от
// хранилища интерфейс предлагает ввести новый пароль. Логин берётся из
// документа хранилища и показывается только для чтения; значение пароля
// живёт в состоянии формы до отправки и очищается сразу после неё.
// Сохранение идёт тем же путём, что и правка хранилища: PUT /stores/{id}
// с документом, основой и секретом (FR-REG-02).

import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, toErrorBody } from '@/shared/api'
import type { ErrorBody, StoreSummary } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { storeKeys } from './use-stores'

const ISSUE_NAMESPACES = ['stores', 'network', 'settings', 'common']

export interface StorePasswordDialogProps {
  store: StoreSummary
  onClose: () => void
  /** Пароль сохранён: родитель перечитывает каталог или повторяет запуск */
  onSaved: () => void
}

export function StorePasswordDialog({
  store,
  onClose,
  onSaved,
}: StorePasswordDialogProps) {
  const { t } = useTranslation(['stores', 'common'])
  const queryClient = useQueryClient()
  const [password, setPassword] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const documentQuery = useQuery({
    queryKey: storeKeys.document(store.id),
    queryFn: () => api.getStore(store.id),
  })
  const title = t('password.title', { title: store.title || store.id })
  const login = store.auth.username ?? ''

  useEffect(() => {
    if (documentQuery.data && !saving) inputRef.current?.focus()
  }, [documentQuery.data, saving])

  const close = () => {
    if (saving) return
    setPassword('')
    onClose()
  }

  const submit = async () => {
    if (saving) return
    const envelope = documentQuery.data
    if (!envelope) return
    if (password === '') {
      setAttempted(true)
      return
    }
    setAttempted(false)
    setSaveError(null)
    setSaving(true)
    const value = password
    // Значение отправлено — в состоянии формы его больше не держим
    setPassword('')
    try {
      await api.saveStore(store.id, envelope.document, envelope.hash, value)
      await queryClient.invalidateQueries({ queryKey: storeKeys.list })
      await queryClient.invalidateQueries({
        queryKey: storeKeys.document(store.id),
      })
      await queryClient.invalidateQueries({ queryKey: storeKeys.catalogs })
      onSaved()
    } catch (cause) {
      setSaveError(toErrorBody(cause))
    } finally {
      setSaving(false)
    }
  }

  const valueError =
    attempted && password === '' ? t('password.fieldRequired') : undefined

  return (
    <Dialog
      open
      onClose={close}
      title={title}
      size="md"
      onPrimary={() => {
        if (!saving) void submit()
      }}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={close}>
            {t('password.cancel')}
          </Button>
          <Button
            type="submit"
            form="store-password-form"
            variant="primary"
            loading={saving}
            disabled={saving || !documentQuery.data}
          >
            {t('password.save')}
          </Button>
        </>
      }
    >
      {documentQuery.isPending ? (
        <LoadingState label={t('password.loading')} />
      ) : documentQuery.isError ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('password.loadFailed')}
            error={toErrorBody(documentQuery.error)}
            namespaces={ISSUE_NAMESPACES}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void documentQuery.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : (
        <form
          id="store-password-form"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('password.hint')}
          </p>
          <div className="flex flex-col gap-1">
            <span className="sbx-muted text-sm">{t('password.login')}</span>
            <span className="sbx-mono text-md">
              {login === '' ? '—' : login}
            </span>
          </div>
          <Field label={t('password.fieldLabel')} required error={valueError}>
            <Input
              ref={inputRef}
              type="password"
              mono
              autoComplete="new-password"
              spellCheck={false}
              value={password}
              disabled={saving}
              aria-invalid={valueError ? true : undefined}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          {saveError ? (
            <ApiErrorCard
              title={t('password.saveFailed')}
              error={saveError}
              namespaces={ISSUE_NAMESPACES}
            />
          ) : null}
        </form>
      )}
    </Dialog>
  )
}
