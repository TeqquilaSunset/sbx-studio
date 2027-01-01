// Диалог добавления и правки хранилища (SC-31, T-3.1.11, T-3.12.16,
// FR-REG-01…03/10): при создании — простая форма с типом Nexus по умолчанию,
// названием, адресом одной строкой и входом, остальное — в «Расширенных»;
// при правке — полная форма, как раньше. Идентификатор нового хранилища
// генерируется из названия. Ключ передаётся только при заполненном поле.
// Ошибки library.validation_failed подсвечиваются у полей и карточкой;
// library.file_changed — баннер с перечитыванием; store.secret_invalid /
// store.credential_failed — карточкой.

import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileWarning } from 'lucide-react'

import { api } from '@/shared/api'
import type {
  DocumentEnvelope,
  ErrorBody,
  ErrorDetail,
  StoreAuthMethod,
  StoreFileType,
  StoreKind,
  StoreSummary,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { issueText } from '@/features/network/issue-text'
import { LoadingState } from '@/features/shell/states'
import { Banner } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'

import { storesErrorBody } from './error-body'
import {
  STORE_FILE_TYPES,
  buildStoreDocument,
  emptyStoreForm,
  isPlainHttpAddress,
  isValidStoreId,
  parseNexusAddress,
  slugFromTitle,
  storeFormFromDocument,
  uniqueStoreId,
  type StoreFormState,
  type StorePreset,
} from './model'
import { storeKeys } from './use-stores'

// settings — коды библиотеки (library.no_current и другие), которые
// возвращает сохранение хранилища без подключённой библиотеки
const ISSUE_NAMESPACES = ['stores', 'network', 'settings', 'common']

export interface StoreFormDialogProps {
  /** Редактируемое хранилище; null — создание нового */
  store: StoreSummary | null
  onClose: () => void
  /** Сохранено: родитель закрывает диалог и показывает уведомление */
  onSaved: (saved: { id: string; title: string }) => void
}

export function StoreFormDialog({
  store,
  onClose,
  onSaved,
}: StoreFormDialogProps) {
  if (store === null) {
    return (
      <StoreFormContent
        isNew
        initial={emptyStoreForm()}
        onClose={onClose}
        onSaved={onSaved}
      />
    )
  }
  return (
    <StoreEditLoader
      key={store.id}
      store={store}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

function StoreEditLoader({
  store,
  onClose,
  onSaved,
}: {
  store: StoreSummary
  onClose: () => void
  onSaved: (saved: { id: string; title: string }) => void
}) {
  const { t } = useTranslation(['stores', 'common'])
  const query = useQuery({
    queryKey: storeKeys.document(store.id),
    queryFn: () => api.getStore(store.id),
  })
  const title = t('editor.editTitle', { title: store.title || store.id })

  if (query.isPending) {
    return (
      <Dialog
        open
        onClose={onClose}
        title={title}
        size="md"
        footer={
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.close')}
          </Button>
        }
      >
        <LoadingState label={t('editor.loading')} />
      </Dialog>
    )
  }

  if (query.isError) {
    const error = storesErrorBody(query.error)
    return (
      <Dialog
        open
        onClose={onClose}
        title={title}
        size="md"
        footer={
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.close')}
          </Button>
        }
      >
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('editor.loadFailed')}
            error={error}
            namespaces={ISSUE_NAMESPACES}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      </Dialog>
    )
  }

  const envelope = query.data
  return (
    <StoreFormContent
      key={`${store.id}:${envelope.hash}`}
      isNew={false}
      storeId={store.id}
      titleFallback={store.title || store.id}
      initial={storeFormFromDocument(store.id, envelope.document)}
      initialHash={envelope.hash}
      hasSavedPassword={store.credentialPresent === true}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

interface StoreFormContentProps {
  isNew: boolean
  storeId?: string
  titleFallback?: string
  initial: StoreFormState
  initialHash?: string
  /** У хранилища уже есть сохранённый пароль: при правке поле можно не заполнять */
  hasSavedPassword?: boolean
  onClose: () => void
  onSaved: (saved: { id: string; title: string }) => void
}

function StoreFormContent({
  isNew,
  storeId = '',
  titleFallback = '',
  initial,
  initialHash,
  hasSavedPassword = false,
  onClose,
  onSaved,
}: StoreFormContentProps) {
  const { t, i18n } = useTranslation(['stores', 'common'])
  const queryClient = useQueryClient()

  const [form, setForm] = useState<StoreFormState>(initial)
  const [baseHash, setBaseHash] = useState<string | undefined>(initialHash)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [fieldIssues, setFieldIssues] = useState<Map<string, ErrorDetail>>(
    new Map(),
  )
  const [fileChanged, setFileChanged] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [reloadError, setReloadError] = useState<ErrorBody | null>(null)
  const [idTaken, setIdTaken] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [manualFields, setManualFields] = useState<Set<string>>(new Set())
  const takenRef = useRef<string[] | null>(null)

  const certificatesQuery = useQuery({
    queryKey: ['certificates', 'list'],
    queryFn: () => api.listCertificates(),
    staleTime: 5_000,
  })

  // Занятые идентификаторы для генерации имени нового хранилища читаются один раз
  useEffect(() => {
    if (!isNew) return
    let cancelled = false
    const apply = (ids: string[]) => {
      if (cancelled) return
      takenRef.current = ids
      setForm((previous) =>
        previous.idTouched
          ? previous
          : {
              ...previous,
              id: uniqueStoreId(slugFromTitle(previous.title), ids),
            },
      )
    }
    api.listStores().then(
      (stores) => apply(stores.map((store) => store.id)),
      () => apply([]),
    )
    return () => {
      cancelled = true
    }
  }, [isNew])

  const touch = () => {
    setSaveError(null)
    setFieldIssues(new Map())
    setReloadError(null)
  }

  const markManual = (fields: string[]) => {
    setManualFields((previous) => {
      if (fields.every((field) => previous.has(field))) return previous
      const next = new Set(previous)
      for (const field of fields) next.add(field)
      return next
    })
  }

  const patch = (changes: Partial<StoreFormState>) => {
    touch()
    if (changes.id !== undefined) setIdTaken(false)
    setForm((previous) => ({ ...previous, ...changes }))
  }

  const handleTitleChange = (value: string) => {
    if (isNew && !form.idTouched) {
      patch({
        title: value,
        id: uniqueStoreId(slugFromTitle(value), takenRef.current ?? []),
      })
      return
    }
    patch({ title: value })
  }

  const handlePresetChange = (preset: StorePreset) => {
    if (preset === 'nexus') {
      const parsed = parseNexusAddress(form.address)
      if (parsed) {
        // Пресет заполняет только незаполненные вручную поля: введённые
        // в режиме «Другое» значения не затираются
        patch({
          preset,
          ...(!manualFields.has('kind') && form.kind === 'oci'
            ? { kind: parsed.kind }
            : {}),
          ...(!manualFields.has('endpoint') && form.endpoint.trim() === ''
            ? { endpoint: parsed.endpoint }
            : {}),
          ...(!manualFields.has('pathPrefix') && form.pathPrefix.trim() === ''
            ? { pathPrefix: parsed.pathPrefix }
            : {}),
          ...(!manualFields.has('repository') && form.repository.trim() === ''
            ? { repository: parsed.repository }
            : {}),
          ...(!manualFields.has('fileType') &&
          parsed.fileType &&
          form.fileType === 'nexus-raw'
            ? { fileType: parsed.fileType }
            : {}),
        })
        return
      }
    }
    patch({ preset })
  }

  const handleAddressChange = (value: string) => {
    const parsed = parseNexusAddress(value)
    if (!parsed) {
      patch({ address: value })
      return
    }
    patch({
      address: value,
      kind: parsed.kind,
      endpoint: parsed.endpoint,
      pathPrefix: parsed.pathPrefix,
      repository: parsed.repository,
      ...(parsed.fileType ? { fileType: parsed.fileType } : {}),
    })
  }

  const fieldError = (key: string): string | undefined => {
    const detail = fieldIssues.get(key)
    return detail ? issueText(i18n, detail, ISSUE_NAMESPACES) : undefined
  }

  const idTrimmed = form.id.trim()
  const idClientError = !isNew
    ? undefined
    : idTrimmed === ''
      ? t('editor.idRequired')
      : !isValidStoreId(idTrimmed)
        ? t('editor.idInvalid')
        : idTaken
          ? t('editor.idTaken', { id: idTrimmed })
          : undefined
  const titleClientError =
    form.title.trim() === ''
      ? t('editor.titleRequired')
      : form.title.trim().length > 120
        ? t('editor.titleTooLong')
        : undefined
  const parsedAddress =
    isNew && form.preset === 'nexus' ? parseNexusAddress(form.address) : null
  const addressClientError =
    isNew && form.preset === 'nexus'
      ? form.address.trim() === ''
        ? t('editor.endpointRequired')
        : parsedAddress === null
          ? t('editor.addressInvalid')
          : undefined
      : undefined
  const endpointClientError =
    form.endpoint.trim() === '' ? t('editor.endpointRequired') : undefined
  const namespaceClientError =
    form.namespace.trim() === '' ? t('editor.namespaceRequired') : undefined
  const repositoryClientError =
    form.kind === 'file' && form.repository.trim() === ''
      ? t('editor.repositoryRequired')
      : undefined
  // OCI-хранилище подключается по личной учётной записи (FR-REG-16):
  // логин обязателен всегда, пароль — при создании и если сохранённого нет.
  const isOci = form.kind === 'oci'
  const passwordSaved = !isNew && hasSavedPassword
  const loginClientError =
    isOci && form.username.trim() === '' ? t('editor.loginRequired') : undefined
  const passwordClientError =
    isOci && form.secret === '' && (isNew || !passwordSaved)
      ? t('editor.passwordRequired')
      : undefined

  const idError = idClientError ?? (isNew ? fieldError('id') : undefined)
  const titleError = titleClientError ?? fieldError('title')
  const addressError =
    isNew && form.preset === 'nexus'
      ? (addressClientError ?? fieldError('endpoint'))
      : undefined
  const endpointError = endpointClientError ?? fieldError('endpoint')
  const namespaceError = namespaceClientError ?? fieldError('namespace')
  const repositoryError = repositoryClientError ?? fieldError('file.repository')
  const loginError =
    loginClientError ?? (isOci ? fieldError('auth.username') : undefined)
  const passwordError =
    passwordClientError ?? (isOci ? fieldError('secret') : undefined)

  const hasClientErrors = Boolean(
    idClientError ??
    titleClientError ??
    addressClientError ??
    endpointClientError ??
    namespaceClientError ??
    repositoryClientError ??
    loginClientError ??
    passwordClientError,
  )
  const canSubmit = !saving && !reloading && !hasClientErrors

  const knownCertificates = (
    certificatesQuery.data?.map((certificate) => certificate.name) ?? []
  ).slice()
  const caOptions = [
    ...new Set([
      ...knownCertificates.sort((left, right) => left.localeCompare(right)),
      ...(form.ca !== '' && !knownCertificates.includes(form.ca)
        ? [form.ca]
        : []),
    ]),
  ]

  const handleClose = () => {
    // Пока сохранение в полёте, диалог не закрывается: ответ не потеряется
    if (saving || reloading) return
    onClose()
  }

  const reload = async () => {
    if (isNew || storeId === '' || reloading) return
    setReloading(true)
    setReloadError(null)
    try {
      const envelope: DocumentEnvelope = await api.getStore(storeId)
      setForm(storeFormFromDocument(storeId, envelope.document))
      setManualFields(new Set())
      setBaseHash(envelope.hash)
      setFileChanged(false)
      setSaveError(null)
      setFieldIssues(new Map())
      setIdTaken(false)
      queryClient.setQueryData(storeKeys.document(storeId), envelope)
    } catch (error) {
      setReloadError(storesErrorBody(error))
    } finally {
      setReloading(false)
    }
  }

  const submit = async () => {
    if (saving || hasClientErrors) return
    const finalId = isNew ? idTrimmed : storeId
    const document = buildStoreDocument(form)
    const secretValue =
      form.kind === 'oci' || form.authMethod === 'credentials'
        ? form.secret
        : ''
    setSaving(true)
    setSaveError(null)
    setFieldIssues(new Map())
    setFileChanged(false)
    setIdTaken(false)
    setReloadError(null)
    if (secretValue !== '') {
      // Значение отправлено — в состоянии формы его больше не держим
      setForm((previous) =>
        previous.secret === '' ? previous : { ...previous, secret: '' },
      )
    }
    try {
      if (isNew) {
        const existing = await api.listStores().catch(() => null)
        if (existing?.some((item) => item.id === finalId)) {
          setIdTaken(true)
          setSaving(false)
          return
        }
      }
      let saved: DocumentEnvelope
      if (isNew) {
        saved =
          secretValue !== ''
            ? await api.saveStore(finalId, document, undefined, secretValue)
            : await api.saveStore(finalId, document)
      } else {
        saved =
          secretValue !== ''
            ? await api.saveStore(finalId, document, baseHash, secretValue)
            : await api.saveStore(finalId, document, baseHash)
      }
      setBaseHash(saved.hash)
      await queryClient.invalidateQueries({ queryKey: storeKeys.list })
      await queryClient.invalidateQueries({
        queryKey: storeKeys.document(finalId),
      })
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      const savedRecord = saved.document as Record<string, unknown>
      const savedTitle =
        typeof savedRecord.title === 'string' && savedRecord.title !== ''
          ? savedRecord.title
          : document.title
      onSaved({ id: finalId, title: savedTitle })
    } catch (error) {
      const body = storesErrorBody(error)
      if (body.code === 'library.validation_failed') {
        const mapped = new Map<string, ErrorDetail>()
        for (const detail of body.details ?? []) {
          if (detail.key != null && detail.key !== '') {
            mapped.set(detail.key, detail)
          }
        }
        setFieldIssues(mapped)
        setSaveError(body)
      } else if (body.code === 'library.file_changed') {
        if (isNew) {
          setIdTaken(true)
        } else {
          setFileChanged(true)
        }
      } else {
        setSaveError(body)
      }
    } finally {
      setSaving(false)
    }
  }

  const dialogTitle = isNew
    ? t('editor.newTitle')
    : t('editor.editTitle', {
        title: form.title || titleFallback || storeId,
      })

  const idField = (
    <Field
      label={t('editor.idLabel')}
      hint={
        isNew
          ? t('editor.idHint')
          : `${t('editor.idReadonlyHint')} ${t('editor.filePath', { id: storeId })}`
      }
      error={idError}
    >
      <Input
        mono
        autoComplete="off"
        spellCheck={false}
        value={isNew ? form.id : storeId}
        disabled={!isNew || saving}
        aria-invalid={idError ? true : undefined}
        onChange={(event) => patch({ id: event.target.value, idTouched: true })}
      />
    </Field>
  )

  const titleField = (
    <Field
      label={t('editor.titleLabel')}
      required={isNew}
      hint={t('editor.titleHint')}
      error={titleError}
    >
      <Input
        autoComplete="off"
        maxLength={120}
        value={form.title}
        disabled={saving}
        aria-invalid={titleError ? true : undefined}
        onChange={(event) => handleTitleChange(event.target.value)}
      />
    </Field>
  )

  const kindField = (
    <Field
      label={t('editor.kindLabel')}
      hint={t('editor.kindHint')}
      error={fieldError('kind')}
    >
      <Select
        value={form.kind}
        disabled={saving || (isNew && form.preset === 'nexus')}
        onChange={(event) => {
          const kind = event.target.value as StoreKind
          patch({
            kind,
            ...(kind === 'oci' ? { authMethod: 'credentials' as const } : {}),
          })
          markManual(['kind'])
        }}
      >
        <option value="oci">{t('kinds.oci')}</option>
        <option value="file">{t('kinds.file')}</option>
      </Select>
    </Field>
  )

  const endpointField = (
    <Field
      label={t('editor.endpointLabel')}
      required={isNew}
      hint={
        form.kind === 'file'
          ? t('editor.endpointHintFile')
          : t('editor.endpointHintOci')
      }
      warning={
        form.kind === 'oci' && isPlainHttpAddress(form.endpoint)
          ? t('editor.plainHttpWarning')
          : undefined
      }
      error={endpointError}
    >
      <Input
        mono
        autoComplete="off"
        spellCheck={false}
        placeholder={
          form.kind === 'file'
            ? 'https://nexus.corp.local'
            : 'nexus.corp.local:8443'
        }
        value={form.endpoint}
        disabled={saving}
        aria-invalid={endpointError ? true : undefined}
        onChange={(event) => {
          patch({ endpoint: event.target.value })
          markManual(['endpoint'])
        }}
      />
    </Field>
  )

  const addressSummary =
    parsedAddress === null
      ? null
      : parsedAddress.kind === 'file'
        ? t('editor.addressParsed.file', {
            endpoint: parsedAddress.endpoint,
            repository: parsedAddress.repository,
          })
        : t('editor.addressParsed.registry', {
            endpoint: parsedAddress.endpoint,
          })

  const addressField = (
    <>
      <Field
        label={t('editor.endpointLabel')}
        required
        hint={t('editor.addressHint')}
        warning={
          isPlainHttpAddress(form.address) &&
          (parsedAddress === null || parsedAddress.kind === 'oci')
            ? t('editor.plainHttpWarning')
            : undefined
        }
        error={addressError}
      >
        <Input
          mono
          autoComplete="off"
          spellCheck={false}
          placeholder={t('editor.addressPlaceholder')}
          value={form.address}
          disabled={saving}
          aria-invalid={addressError ? true : undefined}
          onChange={(event) => handleAddressChange(event.target.value)}
        />
      </Field>
      {addressSummary ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
          {addressSummary}
        </p>
      ) : null}
    </>
  )

  const namespaceField = (
    <Field
      label={t('editor.namespaceLabel')}
      hint={
        form.kind === 'file'
          ? t('editor.namespaceHintFile')
          : t('editor.namespaceHintOci')
      }
      error={namespaceError}
    >
      <Input
        mono
        autoComplete="off"
        spellCheck={false}
        placeholder="sbx"
        value={form.namespace}
        disabled={saving}
        aria-invalid={namespaceError ? true : undefined}
        onChange={(event) => patch({ namespace: event.target.value })}
      />
    </Field>
  )

  const pathPrefixField = (
    <Field
      label={t('editor.pathPrefixLabel')}
      hint={t('editor.pathPrefixHint')}
      error={fieldError('pathPrefix')}
    >
      <Input
        mono
        autoComplete="off"
        spellCheck={false}
        placeholder="/repository/sbx-templates"
        value={form.pathPrefix}
        disabled={saving}
        aria-invalid={fieldError('pathPrefix') ? true : undefined}
        onChange={(event) => {
          patch({ pathPrefix: event.target.value })
          markManual(['pathPrefix'])
        }}
      />
    </Field>
  )

  const fileTypeField = (
    <Field
      label={t('editor.fileTypeLabel')}
      hint={t('editor.fileTypeHint')}
      error={fieldError('file.type')}
    >
      <Select
        value={form.fileType}
        disabled={saving || (isNew && form.preset === 'nexus')}
        onChange={(event) => {
          patch({ fileType: event.target.value as StoreFileType })
          markManual(['fileType'])
        }}
      >
        {STORE_FILE_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(`kinds.fileType.${type}`)}
          </option>
        ))}
      </Select>
    </Field>
  )

  const repositoryField = (
    <Field
      label={t('editor.repositoryLabel')}
      hint={t('editor.repositoryHint')}
      error={repositoryError}
    >
      <Input
        mono
        autoComplete="off"
        spellCheck={false}
        placeholder="sbx-images"
        value={form.repository}
        disabled={saving}
        aria-invalid={repositoryError ? true : undefined}
        onChange={(event) => {
          patch({ repository: event.target.value })
          markManual(['repository'])
        }}
      />
    </Field>
  )

  const caField = (
    <Field
      label={t('editor.caLabel')}
      hint={
        certificatesQuery.isPending
          ? t('editor.caLoading')
          : certificatesQuery.isError
            ? `${t('editor.caLoadFailed')} ${t('editor.caHint')}`
            : t('editor.caHint')
      }
      error={fieldError('ca')}
    >
      {certificatesQuery.isError ? (
        <Input
          mono
          autoComplete="off"
          spellCheck={false}
          placeholder="corp-root-ca"
          value={form.ca}
          disabled={saving}
          onChange={(event) => patch({ ca: event.target.value })}
        />
      ) : (
        <Select
          value={form.ca}
          disabled={saving || certificatesQuery.isPending}
          onChange={(event) => patch({ ca: event.target.value })}
        >
          <option value="">{t('editor.caNone')}</option>
          {caOptions.map((name) => (
            <option key={name} value={name}>
              {knownCertificates.includes(name)
                ? name
                : t('editor.caMissing', { name })}
            </option>
          ))}
        </Select>
      )}
    </Field>
  )

  const authFields = isOci ? (
    <>
      <Field
        label={t('editor.loginLabel')}
        required
        hint={t('editor.loginHint')}
        error={loginError}
      >
        <Input
          mono
          autoComplete="off"
          spellCheck={false}
          value={form.username}
          disabled={saving}
          aria-invalid={loginError ? true : undefined}
          onChange={(event) => patch({ username: event.target.value })}
        />
      </Field>
      <Field
        label={t('editor.passwordLabel')}
        required={isNew || !passwordSaved}
        hint={isNew ? t('editor.passwordHint') : t('editor.passwordEditHint')}
        error={passwordError}
      >
        <Input
          type="password"
          mono
          autoComplete="new-password"
          spellCheck={false}
          value={form.secret}
          disabled={saving}
          aria-invalid={passwordError ? true : undefined}
          onChange={(event) => patch({ secret: event.target.value })}
        />
      </Field>
    </>
  ) : (
    <>
      <Field
        label={t('editor.authMethodLabel')}
        hint={t('editor.authMethodHint')}
        error={fieldError('auth.method')}
      >
        <Select
          value={form.authMethod}
          disabled={saving}
          onChange={(event) => {
            const method = event.target.value as StoreAuthMethod
            patch({
              authMethod: method,
              username: method === 'anonymous' ? '' : form.username,
              secret: method === 'anonymous' ? '' : form.secret,
            })
          }}
        >
          <option value="credentials">
            {t('editor.authMethods.credentials')}
          </option>
          <option value="anonymous">{t('editor.authMethods.anonymous')}</option>
        </Select>
      </Field>
      {form.authMethod === 'credentials' ? (
        <>
          <Field
            label={t('editor.usernameLabel')}
            hint={t('editor.usernameHint')}
            error={fieldError('auth.username')}
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={form.username}
              disabled={saving}
              onChange={(event) => patch({ username: event.target.value })}
            />
          </Field>
          <Field
            label={isNew ? t('editor.secretLabel') : t('editor.secretNewLabel')}
            hint={isNew ? t('editor.secretHint') : t('editor.secretEditHint')}
            error={fieldError('secret')}
          >
            <Input
              type="password"
              mono
              autoComplete="new-password"
              spellCheck={false}
              value={form.secret}
              disabled={saving}
              onChange={(event) => patch({ secret: event.target.value })}
            />
          </Field>
        </>
      ) : (
        <p role="note" className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('editor.secretAnonymousNote')}
        </p>
      )}
    </>
  )

  return (
    <Dialog
      open
      onClose={handleClose}
      title={dialogTitle}
      size="md"
      onPrimary={() => {
        if (canSubmit) void submit()
      }}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={handleClose}>
            {t('editor.cancel')}
          </Button>
          <Button
            type="submit"
            form="store-form"
            variant="primary"
            disabled={!canSubmit}
            loading={saving}
          >
            {t('editor.save')}
          </Button>
        </>
      }
    >
      <form
        id="store-form"
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {fileChanged ? (
          <Banner
            icon={FileWarning}
            title={t('editor.fileChangedTitle')}
            description={t('editor.fileChangedText', { id: storeId })}
            action={
              <Button
                variant="secondary"
                size="sm"
                loading={reloading}
                disabled={reloading}
                onClick={() => void reload()}
              >
                {t('editor.reload')}
              </Button>
            }
          />
        ) : null}

        {reloadError ? (
          <ApiErrorCard
            title={t('editor.reloadFailed')}
            error={reloadError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}

        {isNew ? (
          <>
            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('editor.section.main')}
              </h2>
              <Field label={t('editor.presetLabel')}>
                <Select
                  value={form.preset}
                  disabled={saving}
                  onChange={(event) =>
                    handlePresetChange(event.target.value as StorePreset)
                  }
                >
                  <option value="nexus">{t('editor.preset.nexus')}</option>
                  <option value="other">{t('editor.preset.other')}</option>
                </Select>
              </Field>
              {titleField}
              {form.preset === 'nexus' ? (
                addressField
              ) : (
                <>
                  {kindField}
                  {endpointField}
                </>
              )}
              {authFields}
            </section>

            <details
              className="rounded-sm border border-border p-3"
              open={advancedOpen}
            >
              <summary
                className="cursor-pointer text-sm font-medium"
                onClick={(event) => {
                  event.preventDefault()
                  setAdvancedOpen((previous) => !previous)
                }}
              >
                {t('editor.section.advanced')}
              </summary>
              {advancedOpen ? (
                <div className="mt-3 flex flex-col gap-3">
                  {form.preset === 'nexus' ? kindField : null}
                  {form.kind === 'file' ? fileTypeField : null}
                  {namespaceField}
                  {pathPrefixField}
                  {form.kind === 'file' ? repositoryField : null}
                  {caField}
                  {idField}
                </div>
              ) : null}
            </details>
          </>
        ) : (
          <>
            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('editor.section.main')}
              </h2>
              {idField}
              {titleField}
              {kindField}
              {endpointField}
              {namespaceField}
              {pathPrefixField}
            </section>

            {form.kind === 'file' ? (
              <section className="flex flex-col gap-3">
                <h2 className="m-0 text-lg font-medium">
                  {t('editor.fileSection')}
                </h2>
                {fileTypeField}
                {repositoryField}
              </section>
            ) : null}

            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('editor.authSection')}
              </h2>
              {authFields}
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('editor.caSection')}
              </h2>
              {caField}
            </section>
          </>
        )}

        {saveError ? (
          <ApiErrorCard
            title={t('editor.saveFailed')}
            error={saveError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}

        {hasClientErrors && !saving ? (
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('editor.fixBeforeSave')}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}
