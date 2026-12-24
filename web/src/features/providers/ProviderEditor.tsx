// Редактор провайдера (SC-17, FR-PRV-02, FR-GEN-08, T-2.7.12): все поля
// документа 5.2.3 - основное, привязка ключа, сетевые группы и службы
// хоста, сертификаты, модели с лимитами и перестановкой, модель по
// умолчанию, параметры агента OpenCode. Подсказка у каждого поля; у полей,
// попадающих в кит образа, указан уровень «образ → песочница → сеанс».
// Ошибки сохранения - карточкой, предупреждения проверки библиотеки -
// рядом с формой.

import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Plus,
  TriangleAlert,
  X,
} from 'lucide-react'

import { ApiError, api } from '@/shared/api'
import type { ErrorBody, ErrorDetail, Issue } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { listNetworkGroups } from '@/features/network/api'
import { checkHostService } from '@/features/network/host-entry'
import { issueText } from '@/features/network/issue-text'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { useDraftForm } from '@/features/shell/use-draft-form'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import {
  buildProviderDocument,
  emptyProviderForm,
  isValidProviderName,
  moveModelRow,
  providerToForm,
  validateModelRows,
  type ProviderFormState,
  type ProviderModelRow,
} from './model'
import { KeyCheckDialog } from '@/features/environment/KeyCheckDialog'
import { ModelsFetchDialog } from './ModelsFetchDialog'
import {
  providerDocumentKey,
  providerListKey,
  useProviderDocument,
} from './use-providers'

const ISSUE_NAMESPACES = ['providers', 'network', 'common']

function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

/** Следующий свободный ключ строки модели — с учётом восстановленного черновика */
function nextModelKey(rows: ProviderModelRow[]): number {
  return rows.reduce((max, row) => Math.max(max, row.key), 999) + 1
}

function LevelCard({
  title,
  description,
  when,
}: {
  title: string
  description: string
  when: string
}) {
  return (
    <li className="flex flex-1 flex-col gap-1 rounded-sm border border-border p-3">
      <p className="m-0 text-md font-medium">{title}</p>
      <p className="sbx-muted m-0 text-sm">{description}</p>
      <p className="m-0 text-sm text-accent">{when}</p>
    </li>
  )
}

export function ProviderEditor({
  name,
  isNew = false,
}: {
  /** Имя файла провайдера; у нового пустое */
  name: string
  isNew?: boolean
}) {
  const { t } = useTranslation(['providers', 'common'])
  const query = useProviderDocument(isNew ? '' : name)

  if (isNew) {
    return <ProviderForm isNew initial={emptyProviderForm()} />
  }
  if (query.isPending) {
    return <LoadingState label={t('editor.loading')} />
  }
  if (query.isError) {
    const error = query.error
    const notFound =
      error instanceof ApiError &&
      (error.status === 404 || error.body.code === 'provider.not_found')
    if (notFound) {
      return (
        <div className="flex flex-col gap-3">
          <BackLink />
          <EmptyState
            title={t('editor.notFound')}
            hint={t('editor.notFoundHint', { name })}
            action={
              <Button asChild variant="secondary">
                <Link to="/environment/providers">{t('editor.toList')}</Link>
              </Button>
            }
          />
        </div>
      )
    }
    return (
      <div className="flex flex-col items-start gap-3">
        <BackLink />
        {error instanceof ApiError ? (
          <ApiErrorCard
            title={t('editor.loadFailed')}
            error={error.body}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : (
          <ErrorState error={error} retry={() => void query.refetch()} />
        )}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void query.refetch()}
        >
          {t('common:actions.retry')}
        </Button>
      </div>
    )
  }
  const envelope = query.data
  return (
    <ProviderForm
      isNew={false}
      providerName={name}
      initial={{ ...providerToForm(envelope.document), name }}
      initialHash={envelope.hash}
      initialWarnings={envelope.warnings ?? []}
    />
  )
}

function BackLink() {
  const { t } = useTranslation('providers')
  return (
    <Link
      to="/environment/providers"
      className="inline-flex items-center gap-1 self-start text-sm underline underline-offset-2 hover:text-fg-muted"
    >
      <ArrowLeft aria-hidden className="size-4" />
      {t('editor.back')}
    </Link>
  )
}

interface ProviderFormProps {
  isNew: boolean
  providerName?: string
  initial: ProviderFormState
  initialHash?: string
  initialWarnings?: Issue[]
}

function ProviderForm({
  isNew,
  providerName = '',
  initial,
  initialHash,
  initialWarnings = [],
}: ProviderFormProps) {
  const { t, i18n } = useTranslation(['providers', 'common'])
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const draft = useDraftForm<ProviderFormState>({
    formKey: 'provider',
    draftKey: isNew ? 'new' : providerName,
    saved: isNew ? null : initial,
    initial: emptyProviderForm(),
    // Форма монтируется, только когда документ прочитан (или для новой записи)
    ready: true,
  })
  const form = draft.value
  const saving = draft.saving
  const [baseHash, setBaseHash] = useState<string | undefined>(initialHash)
  const [warnings, setWarnings] = useState<Issue[]>(initialWarnings)
  const [savedMessage, setSavedMessage] = useState(false)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [serverIssues, setServerIssues] = useState<Map<string, ErrorDetail>>(
    new Map(),
  )
  const [nameTaken, setNameTaken] = useState(false)
  // Проверка ключа (FR-SEC-05) и загрузка моделей с сервера (FR-PRV-03):
  // диалоги открываются у сохранённого провайдера
  const [checkKeyOpen, setCheckKeyOpen] = useState(false)
  const [modelsFetchOpen, setModelsFetchOpen] = useState(false)

  const groupsQuery = useQuery({
    queryKey: ['library', 'network', 'ids'],
    queryFn: listNetworkGroups,
    staleTime: 5_000,
  })
  const certificatesQuery = useQuery({
    queryKey: ['certificates', 'list'],
    queryFn: () => api.listCertificates(),
    staleTime: 5_000,
  })

  const clearFeedback = () => {
    setSavedMessage(false)
    setSaveError(null)
    setServerIssues(new Map())
    setWarnings([])
  }

  const patch = (changes: Partial<ProviderFormState>) => {
    clearFeedback()
    if (changes.name !== undefined) setNameTaken(false)
    draft.set(changes)
  }

  const fieldError = (key: string): string | undefined => {
    const detail = serverIssues.get(key)
    return detail ? issueText(i18n, detail, ISSUE_NAMESPACES) : undefined
  }

  const modelErrors = useMemo(
    () => validateModelRows(form.models),
    [form.models],
  )
  const hostServiceRules = form.hostServices.map((entry) =>
    entry.trim() === '' ? null : checkHostService(entry),
  )
  const hostServicesInvalid = hostServiceRules.some((rule) => rule !== null)

  const nameTrimmed = form.name.trim()
  const nameClientError = isNew
    ? nameTrimmed === ''
      ? t('editor.nameRequired')
      : !isValidProviderName(nameTrimmed)
        ? t('editor.nameInvalid')
        : nameTaken
          ? t('editor.nameTaken', { name: nameTrimmed })
          : undefined
    : undefined
  const nameError = nameClientError ?? (isNew ? fieldError('name') : undefined)
  const titleClientError =
    form.title.trim() === ''
      ? t('editor.titleRequired')
      : form.title.trim().length > 120
        ? t('editor.titleTooLong')
        : undefined
  const titleError = titleClientError ?? fieldError('title')
  const endpointClientError =
    form.endpoint.trim() === '' ? t('editor.endpointRequired') : undefined
  const endpointError = endpointClientError ?? fieldError('endpoint')

  const modelIds = form.models
    .map((row) => row.id.trim())
    .filter((id) => id !== '')
  const defaultModelTrimmed = form.defaultModel.trim()
  const defaultModelClientError =
    defaultModelTrimmed !== '' && !modelIds.includes(defaultModelTrimmed)
      ? t('editor.defaultModelUnknown', { value: defaultModelTrimmed })
      : undefined
  const defaultModelError =
    defaultModelClientError ?? fieldError('defaultModel')

  const clientHasErrors =
    (isNew && nameClientError !== undefined) ||
    titleClientError !== undefined ||
    endpointClientError !== undefined ||
    hostServicesInvalid ||
    modelErrors.size > 0 ||
    defaultModelClientError !== undefined
  const canSubmit = !saving && !clientHasErrors

  const groupList = groupsQuery.data ?? []
  const groupIds = [
    ...groupList.map((group) => group.id),
    ...form.groups.filter((id) => !groupList.some((group) => group.id === id)),
  ]
  const knownCertificates =
    certificatesQuery.data?.map((certificate) => certificate.name) ?? []
  const certificateNames = [
    ...new Set([...knownCertificates, ...form.certificates]),
  ].sort((left, right) => left.localeCompare(right))

  const toggleGroup = (id: string, checked: boolean) => {
    patch({
      groups: checked
        ? [...form.groups, id]
        : form.groups.filter((current) => current !== id),
    })
  }

  const toggleCertificate = (name: string, checked: boolean) => {
    patch({
      certificates: checked
        ? [...form.certificates, name]
        : form.certificates.filter((current) => current !== name),
    })
  }

  const updateModel = (key: number, changes: Partial<ProviderModelRow>) => {
    clearFeedback()
    draft.set((previous) => {
      const row = previous.models.find((item) => item.key === key)
      const defaultModel =
        changes.id !== undefined &&
        row !== undefined &&
        previous.defaultModel === row.id
          ? changes.id
          : previous.defaultModel
      return {
        ...previous,
        defaultModel,
        models: previous.models.map((item) =>
          item.key === key ? { ...item, ...changes } : item,
        ),
      }
    })
  }

  const addModel = () => {
    clearFeedback()
    draft.set((previous) => ({
      ...previous,
      models: [
        ...previous.models,
        {
          key: nextModelKey(previous.models),
          id: '',
          title: '',
          context: '',
          output: '',
        },
      ],
    }))
  }

  // Загруженные с сервера модели дописываются к таблице: существующие строки
  // (и по совпадению идентификатора) не затираются (FR-PRV-03)
  const addFetchedModels = (ids: string[]) => {
    clearFeedback()
    draft.set((previous) => {
      const known = new Set(
        previous.models.map((row) => row.id.trim()).filter((id) => id !== ''),
      )
      const fresh = ids.filter((id) => !known.has(id))
      if (fresh.length === 0) return previous
      let key = nextModelKey(previous.models)
      const rows = fresh.map((id) => {
        const row = { key, id, title: '', context: '', output: '' }
        key += 1
        return row
      })
      return { ...previous, models: [...previous.models, ...rows] }
    })
  }

  const removeModel = (row: ProviderModelRow) => {
    clearFeedback()
    draft.set((previous) => ({
      ...previous,
      defaultModel:
        previous.defaultModel === row.id ? '' : previous.defaultModel,
      models: previous.models.filter((item) => item.key !== row.key),
    }))
  }

  const moveModel = (index: number, delta: -1 | 1) => {
    clearFeedback()
    draft.set((previous) => ({
      ...previous,
      models: moveModelRow(previous.models, index, delta),
    }))
  }

  const updateHostService = (index: number, value: string) => {
    clearFeedback()
    draft.set((previous) => ({
      ...previous,
      hostServices: previous.hostServices.map((entry, current) =>
        current === index ? value : entry,
      ),
    }))
  }

  const addHostService = () => {
    clearFeedback()
    draft.set((previous) => ({
      ...previous,
      hostServices: [...previous.hostServices, ''],
    }))
  }

  const removeHostService = (index: number) => {
    clearFeedback()
    draft.set((previous) => ({
      ...previous,
      hostServices: previous.hostServices.filter(
        (_, current) => current !== index,
      ),
    }))
  }

  const submit = async () => {
    if (saving) return
    if (clientHasErrors) return
    const finalName = isNew ? nameTrimmed : providerName
    draft.setSaving(true)
    setSaveError(null)
    setServerIssues(new Map())
    setWarnings([])
    setSavedMessage(false)
    try {
      if (isNew) {
        const existing = await api.listProviders().catch(() => null)
        if (existing?.some((item) => item.name === finalName)) {
          setNameTaken(true)
          draft.setSaving(false)
          return
        }
      }
      const saved = await api.saveProvider(
        finalName,
        buildProviderDocument(form),
        isNew ? undefined : baseHash,
      )
      setBaseHash(saved.hash)
      draft.markSaved({
        ...providerToForm(saved.document),
        name: finalName,
      })
      setWarnings(saved.warnings ?? [])
      setSavedMessage(true)
      await queryClient.invalidateQueries({ queryKey: providerListKey })
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      await queryClient.invalidateQueries({
        queryKey: providerDocumentKey(finalName),
      })
      if (isNew) {
        await navigate({ to: '/environment/providers' })
        return
      }
    } catch (error) {
      const body = toErrorBody(error)
      setSaveError(body)
      if (body.code === 'library.validation_failed') {
        const mapped = new Map<string, ErrorDetail>()
        for (const detail of body.details ?? []) {
          if (detail.key != null && detail.key !== '') {
            mapped.set(detail.key, detail)
          }
        }
        setServerIssues(mapped)
      }
    } finally {
      draft.setSaving(false)
    }
  }

  const pathName = isNew ? nameTrimmed || '<имя>' : providerName

  return (
    <div className="flex flex-col gap-4">
      <BackLink />
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-medium tracking-[-0.02em]">
          {isNew
            ? t('editor.newTitle')
            : t('editor.editTitle', {
                title: form.title || providerName,
              })}
        </h1>
        <p className="sbx-mono sbx-muted m-0 text-base">
          {`providers/${pathName}.yaml`}
        </p>
      </header>

      <details data-testid="provider-levels" className="flex flex-col gap-2">
        <summary className="cursor-pointer select-none text-lg font-medium">
          {t('levels.title')}
        </summary>
        <div className="flex flex-col gap-2">
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('levels.intro')}
          </p>
          <ol className="m-0 flex list-none flex-col gap-2 p-0 md:flex-row">
            <LevelCard
              title={t('levels.image.name')}
              description={t('levels.image.description')}
              when={t('levels.image.when')}
            />
            <LevelCard
              title={t('levels.sandbox.name')}
              description={t('levels.sandbox.description')}
              when={t('levels.sandbox.when')}
            />
            <LevelCard
              title={t('levels.session.name')}
              description={t('levels.session.description')}
              when={t('levels.session.when')}
            />
          </ol>
        </div>
      </details>

      <p className="sbx-muted m-0 max-w-[70ch] text-sm">{t('levels.rule')}</p>

      <form
        id="provider-editor-form"
        className="flex max-w-4xl flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('editor.section.main')}
          </h2>
          <Field
            label={t('editor.nameLabel')}
            hint={t('editor.nameHint')}
            error={nameError}
            className="max-w-xl"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={isNew ? form.name : providerName}
              disabled={!isNew || saving}
              aria-invalid={nameError ? true : undefined}
              onChange={(event) => patch({ name: event.target.value })}
            />
          </Field>
          <Field
            label={t('editor.titleLabel')}
            hint={t('editor.titleHint')}
            error={titleError}
            className="max-w-xl"
          >
            <Input
              autoComplete="off"
              maxLength={120}
              value={form.title}
              disabled={saving}
              aria-invalid={titleError ? true : undefined}
              onChange={(event) => patch({ title: event.target.value })}
            />
          </Field>
          <Field
            label={t('editor.endpointLabel')}
            hint={t('editor.endpointHint')}
            error={endpointError}
            className="max-w-xl"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder="https://api.example.test/v1"
              value={form.endpoint}
              disabled={saving}
              aria-invalid={endpointError ? true : undefined}
              onChange={(event) => patch({ endpoint: event.target.value })}
            />
          </Field>
          <div className="flex flex-col gap-1">
            <Switch
              label={t('editor.localLabel')}
              checked={form.local}
              disabled={saving}
              onCheckedChange={(checked) => patch({ local: checked })}
            />
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('editor.localHint')}
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('editor.section.auth')}
          </h2>
          <Field
            label={t('editor.secretHostLabel')}
            hint={t('editor.secretHostHint')}
            error={fieldError('auth.secret.host')}
            className="max-w-xl"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder="api.example.test"
              value={form.secretHost}
              disabled={saving}
              onChange={(event) => patch({ secretHost: event.target.value })}
            />
          </Field>
          <Field
            label={t('editor.secretEnvLabel')}
            hint={t('editor.secretEnvHint')}
            error={fieldError('auth.secret.env')}
            className="max-w-xl"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder="API_KEY"
              value={form.secretEnv}
              disabled={saving}
              onChange={(event) => patch({ secretEnv: event.target.value })}
            />
          </Field>
          <Field
            label={t('editor.headerLabel')}
            hint={t('editor.headerHint')}
            error={fieldError('auth.header')}
            className="max-w-xl"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder="X-Api-Key"
              value={form.header}
              disabled={saving}
              onChange={(event) => patch({ header: event.target.value })}
            />
          </Field>
          {isNew ? null : (
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => setCheckKeyOpen(true)}
              >
                {t('editor.checkKeyButton')}
              </Button>
            </div>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('editor.section.network')}
          </h2>
          <fieldset
            className="flex flex-col gap-1"
            aria-label={t('editor.groupsLabel')}
          >
            <legend className="font-medium text-fg">
              {t('editor.groupsLabel')}
            </legend>
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('editor.groupsHint')}
            </p>
            {groupsQuery.isPending ? (
              <p className="sbx-muted m-0 text-sm">
                {t('editor.groupsLoading')}
              </p>
            ) : null}
            {groupsQuery.isError ? (
              <p role="alert" className="m-0 text-sm text-danger">
                {t('editor.groupsLoadFailed')}
              </p>
            ) : null}
            {groupsQuery.isSuccess || groupList.length > 0 ? (
              groupIds.length === 0 ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('editor.groupsEmpty')}
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  {groupIds.map((id) => {
                    const summary = groupList.find((group) => group.id === id)
                    return (
                      <Checkbox
                        key={id}
                        label={
                          summary
                            ? summary.title && summary.title !== id
                              ? `${summary.id} — ${summary.title}`
                              : summary.id
                            : t('editor.groupMissing', { id })
                        }
                        inputProps={{
                          checked: form.groups.includes(id),
                          disabled: saving,
                          onChange: (event) =>
                            toggleGroup(id, event.target.checked),
                        }}
                      />
                    )
                  })}
                </div>
              )
            ) : null}
          </fieldset>

          <fieldset
            className="flex max-w-xl flex-col gap-2"
            aria-label={t('editor.hostServicesLabel')}
          >
            <legend className="font-medium text-fg">
              {t('editor.hostServicesLabel')}
            </legend>
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('editor.hostServicesHint')}
            </p>
            {form.hostServices.length === 0 ? (
              <p className="sbx-muted m-0 text-sm">
                {t('editor.hostServicesEmpty')}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {form.hostServices.map((entry, index) => {
                  const rule = hostServiceRules[index] ?? null
                  const serverDetail = serverIssues.get(
                    `network.hostServices.${index}`,
                  )
                  const error = rule
                    ? issueText(i18n, rule, ISSUE_NAMESPACES)
                    : serverDetail
                      ? issueText(i18n, serverDetail, ISSUE_NAMESPACES)
                      : undefined
                  return (
                    <div
                      key={`host-service-${index}`}
                      className="flex flex-col gap-1"
                    >
                      <div className="flex items-start gap-2">
                        <Input
                          mono
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="localhost:1234"
                          aria-label={t('editor.hostServiceAria', {
                            number: index + 1,
                          })}
                          aria-invalid={error ? true : undefined}
                          value={entry}
                          disabled={saving}
                          onChange={(event) =>
                            updateHostService(index, event.target.value)
                          }
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={saving}
                          onClick={() => removeHostService(index)}
                        >
                          <X aria-hidden />
                          <span className="sr-only">
                            {t('editor.hostServiceRemove', {
                              number: index + 1,
                            })}
                          </span>
                        </Button>
                      </div>
                      {error ? (
                        <p role="alert" className="m-0 text-sm text-danger">
                          {error}
                        </p>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={addHostService}
              >
                <Plus aria-hidden />
                {t('editor.hostServiceAdd')}
              </Button>
            </div>
          </fieldset>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('editor.section.certificates')}
          </h2>
          <fieldset
            className="flex flex-col gap-1"
            aria-label={t('editor.certificatesLabel')}
          >
            <legend className="font-medium text-fg">
              {t('editor.certificatesLabel')}
            </legend>
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('editor.certificatesHint')}
            </p>
            {certificatesQuery.isPending ? (
              <p className="sbx-muted m-0 text-sm">
                {t('editor.certificatesLoading')}
              </p>
            ) : null}
            {certificatesQuery.isError ? (
              <p role="alert" className="m-0 text-sm text-danger">
                {t('editor.certificatesLoadFailed')}
              </p>
            ) : null}
            {certificateNames.length === 0 ? (
              <p className="sbx-muted m-0 text-sm">
                {t('editor.certificatesEmpty')}{' '}
                <Link
                  to="/environment/certificates"
                  className="underline underline-offset-2 hover:text-fg-muted"
                >
                  {t('editor.certificatesOpen')}
                </Link>
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                {certificateNames.map((name) => {
                  const inStore = knownCertificates.includes(name)
                  return (
                    <Checkbox
                      key={name}
                      label={
                        inStore
                          ? name
                          : t('editor.certificateMissing', { name })
                      }
                      inputProps={{
                        checked: form.certificates.includes(name),
                        disabled: saving,
                        onChange: (event) =>
                          toggleCertificate(name, event.target.checked),
                      }}
                    />
                  )
                })}
              </div>
            )}
          </fieldset>
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="m-0 text-lg font-medium">
              {t('editor.section.models')}
            </h2>
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('editor.modelsHint')}
            </p>
          </div>
          {form.models.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">{t('editor.modelsEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label={t('editor.modelsTableLabel')}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">
                      {t('editor.modelColumnId')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('editor.modelColumnTitle')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('editor.modelColumnContext')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('editor.modelColumnOutput')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('editor.modelColumnActions')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {form.models.map((row, index) => {
                    const number = index + 1
                    const errors = modelErrors.get(row.key) ?? {}
                    const idError =
                      errors.id === 'required'
                        ? t('editor.modelIdRequired')
                        : errors.id === 'duplicate'
                          ? t('editor.modelIdDuplicate', {
                              id: row.id.trim(),
                            })
                          : fieldError(`models.${index}.id`)
                    const contextError = errors.context
                      ? t('editor.modelContextInvalid')
                      : fieldError(`models.${index}.context`)
                    const outputError = errors.output
                      ? t('editor.modelOutputInvalid')
                      : fieldError(`models.${index}.output`)
                    return (
                      <TableRow key={row.key}>
                        <TableCell>
                          <Input
                            mono
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={t('editor.modelIdAria', { number })}
                            aria-invalid={idError ? true : undefined}
                            value={row.id}
                            disabled={saving}
                            onChange={(event) =>
                              updateModel(row.key, {
                                id: event.target.value,
                              })
                            }
                          />
                          {idError ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {idError}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Input
                            autoComplete="off"
                            aria-label={t('editor.modelTitleAria', {
                              number,
                            })}
                            value={row.title}
                            disabled={saving}
                            onChange={(event) =>
                              updateModel(row.key, {
                                title: event.target.value,
                              })
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            mono
                            inputMode="numeric"
                            autoComplete="off"
                            aria-label={t('editor.modelContextAria', {
                              number,
                            })}
                            aria-invalid={contextError ? true : undefined}
                            value={row.context}
                            disabled={saving}
                            onChange={(event) =>
                              updateModel(row.key, {
                                context: event.target.value,
                              })
                            }
                          />
                          {contextError ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {contextError}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Input
                            mono
                            inputMode="numeric"
                            autoComplete="off"
                            aria-label={t('editor.modelOutputAria', {
                              number,
                            })}
                            aria-invalid={outputError ? true : undefined}
                            value={row.output}
                            disabled={saving}
                            onChange={(event) =>
                              updateModel(row.key, {
                                output: event.target.value,
                              })
                            }
                          />
                          {outputError ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {outputError}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={saving || index === 0}
                              onClick={() => moveModel(index, -1)}
                            >
                              <ArrowUp aria-hidden />
                              <span className="sr-only">
                                {t('editor.modelMoveUp', { number })}
                              </span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={
                                saving || index === form.models.length - 1
                              }
                              onClick={() => moveModel(index, 1)}
                            >
                              <ArrowDown aria-hidden />
                              <span className="sr-only">
                                {t('editor.modelMoveDown', { number })}
                              </span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={saving}
                              onClick={() => removeModel(row)}
                            >
                              <X aria-hidden />
                              <span className="sr-only">
                                {t('editor.modelRemove', {
                                  number,
                                  id: row.id || number,
                                })}
                              </span>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={addModel}
            >
              <Plus aria-hidden />
              {t('editor.modelAdd')}
            </Button>
            {isNew ? null : (
              <Button
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => setModelsFetchOpen(true)}
              >
                {t('editor.modelsFetch.button')}
              </Button>
            )}
          </div>
          <Field
            label={t('editor.defaultModelLabel')}
            hint={t('editor.defaultModelHint')}
            error={defaultModelError}
            className="max-w-xl"
          >
            <Select
              value={form.defaultModel}
              disabled={saving || form.models.length === 0}
              onChange={(event) => patch({ defaultModel: event.target.value })}
            >
              <option value="">{t('editor.defaultModelNone')}</option>
              {modelIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
              {defaultModelTrimmed !== '' &&
              !modelIds.includes(defaultModelTrimmed) ? (
                <option value={defaultModelTrimmed}>
                  {defaultModelTrimmed}
                </option>
              ) : null}
            </Select>
          </Field>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('editor.section.agent')}
          </h2>
          <Field
            label={t('editor.opencodeNameLabel')}
            hint={t('editor.opencodeNameHint')}
            error={fieldError('agent.opencode.name')}
            className="max-w-xl"
          >
            <Input
              autoComplete="off"
              value={form.opencodeName}
              disabled={saving}
              onChange={(event) => patch({ opencodeName: event.target.value })}
            />
          </Field>
          <Field
            label={t('editor.opencodeNpmLabel')}
            hint={t('editor.opencodeNpmHint')}
            error={fieldError('agent.opencode.npm')}
            className="max-w-xl"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder="@ai-sdk/openai-compatible"
              value={form.opencodeNpm}
              disabled={saving}
              onChange={(event) => patch({ opencodeNpm: event.target.value })}
            />
          </Field>
        </section>

        {saveError ? (
          <ApiErrorCard
            title={t('editor.saveFailed')}
            error={saveError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}

        {warnings.length > 0 ? (
          <div
            role="status"
            aria-label={t('editor.warningsTitle')}
            className="flex flex-col gap-1 rounded-xs border border-warning bg-surface px-3 py-2"
          >
            <p className="m-0 text-sm font-medium text-warning">
              {t('editor.warningsTitle')}
            </p>
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
              {warnings.map((issue, index) => (
                <li
                  key={`${issue.code}:${issue.key ?? ''}:${index}`}
                  className="flex items-start gap-2"
                >
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-4 flex-none text-warning"
                  />
                  <span>{issueText(i18n, issue, ISSUE_NAMESPACES)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {savedMessage ? (
          <p role="status" className="m-0 text-sm text-success">
            {t('editor.saved')}
          </p>
        ) : null}

        {clientHasErrors && !saving ? (
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('editor.fixBeforeSave')}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            variant="primary"
            disabled={!canSubmit}
            loading={saving}
          >
            {t('editor.save')}
          </Button>
          <Button asChild variant="secondary">
            <Link to="/environment/providers">{t('editor.cancel')}</Link>
          </Button>
        </div>
      </form>

      {/* Диалоги смонтированы только открытыми: прошлые итоги не остаются */}
      {checkKeyOpen ? (
        <KeyCheckDialog
          open
          onClose={() => setCheckKeyOpen(false)}
          target={{ kind: 'provider', provider: providerName }}
          // Ключ привязки задаётся полями раздела выше: действие «обновить
          // значение» закрывает диалог и возвращает к форме
          onEditKey={() => setCheckKeyOpen(false)}
        />
      ) : null}
      {modelsFetchOpen ? (
        <ModelsFetchDialog
          open
          onClose={() => setModelsFetchOpen(false)}
          providerName={providerName}
          existingIds={modelIds}
          onAdd={addFetchedModels}
        />
      ) : null}
    </div>
  )
}

export function ProviderNewPage() {
  return <ProviderEditor isNew name="" />
}

export function ProviderEditPage() {
  const { name } = useParams({
    from: '/environment/providers/$name',
  })
  return <ProviderEditor name={name} />
}
