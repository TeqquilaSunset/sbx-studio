// Экран «Ключи» (SC-16, FR-SEC-01…08): список сервисных и пользовательских
// ключей с фильтром по песочнице, добавление ключа с выбором источника
// (значение, переменная окружения, команда, ссылка на хранилище) операцией
// secret.set, удаление с подтверждением операцией secret.remove, сервисные
// ключи и OAuth (ServiceKeyPanel), ключи в окружении хоста (HostEnvSection)
// и пакетная настройка из файла (ImportFileDialog). Без sbx —
// EnvironmentNotice; в демо-режиме меняющие действия скрыты с пояснением.

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { FileUp, Plus } from 'lucide-react'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  CustomSecretView,
  ErrorBody,
  Operation,
  SecretRemoveRequest,
  SecretSetInput,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { checkHostEntry } from '@/features/network/host-entry'
import { issueText } from '@/features/network/issue-text'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { useDraftExists, useDraftForm } from '@/features/shell/use-draft-form'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Radio } from '@/shared/ui/radio'
import { Select } from '@/shared/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'
import { TextArea } from '@/features/images/TextArea'
import { isValidEnvName } from '@/features/images/model'

import { HostEnvSection } from './HostEnvSection'
import { ImportFileDialog } from './ImportFileDialog'
import { ServiceKeyPanel } from './ServiceKeyPanel'
import { SecretSourcePicker } from './SecretSourcePicker'
import {
  INITIAL_SOURCE_STATE,
  sourceMissingField,
  sourceRequestFields,
  type SecretSourceState,
} from './secret-source-model'
import {
  importSummary,
  isGlobalScope,
  splitHeaders,
  splitHosts,
} from './secrets-model'
import { KeyCheckDialog } from './KeyCheckDialog'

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

type ActionKind = 'set' | 'remove' | 'import'

/** Поля формы ключа, которые переживают уход со страницы (значение — нет) */
interface SecretDraftState {
  hosts: string
  env: string
  header: string
  placeholder: string
  scope: 'global' | 'sandbox'
  sandbox: string
}

const EMPTY_SECRET_DRAFT: SecretDraftState = {
  hosts: '',
  env: '',
  header: '',
  placeholder: '',
  scope: 'global',
  sandbox: '',
}

/** Сбрасывает мутацию записи ключа: её переменные с значением не остаются в кеше мутаций. */
function dropSetMutation(mutation: { reset: () => void }): void {
  queueMicrotask(() => mutation.reset())
}

export function SecretsPage() {
  const { t, i18n } = useTranslation(['environment', 'common'])
  const queryClient = useQueryClient()
  const environment = useEnvironment()
  const demo = useSystemStatus().data?.demo === true
  const sandboxes = useSandboxes()
  const sandboxList = useMemo(() => sandboxes.data ?? [], [sandboxes.data])

  // Переход с экрана провайдеров: ?host=…&env=… заполняет форму ключа
  const search = useSearch({ strict: false }) as {
    host?: unknown
    env?: unknown
  }
  const initialHost = typeof search.host === 'string' ? search.host : ''
  const initialEnv = typeof search.env === 'string' ? search.env : ''

  const [filterSandbox, setFilterSandbox] = useState('')
  const secrets = useQuery({
    queryKey: ['environment', 'secrets', filterSandbox],
    queryFn: () => api.listSecrets(filterSandbox || undefined),
    enabled: environment.kind === 'ok',
  })

  const initialDraft = useMemo<SecretDraftState>(
    () => ({ ...EMPTY_SECRET_DRAFT, hosts: initialHost, env: initialEnv }),
    [initialHost, initialEnv],
  )
  const draft = useDraftForm<SecretDraftState>({
    formKey: 'secret',
    draftKey: 'new',
    saved: null,
    initial: initialDraft,
  })
  const form = draft.value
  const setForm = draft.set
  const draftExists = useDraftExists('secret')
  const [formOpen, setFormOpen] = useState(
    initialHost !== '' || initialEnv !== '',
  )
  const [formDismissed, setFormDismissed] = useState(false)
  // Черновик формы, оставленный при уходе со страницы, снова открывает форму
  const formVisible = formOpen || (draftExists && !formDismissed)
  const openForm = () => {
    setFormOpen(true)
    setFormDismissed(false)
  }
  const [importOpen, setImportOpen] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [sourceState, setSourceState] =
    useState<SecretSourceState>(INITIAL_SOURCE_STATE)

  // Переменные окружения хоста для источника «из переменной окружения»
  const candidates = useQuery({
    queryKey: ['environment', 'secrets', 'env-candidates'],
    queryFn: () => api.listEnvCandidates(),
    enabled: environment.kind === 'ok',
  })

  const [operation, setOperation] = useState<Operation | null>(null)
  const [actionKind, setActionKind] = useState<ActionKind>('set')
  const [submitted, setSubmitted] = useState<{
    env: string
    hosts: string
  } | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CustomSecretView | null>(
    null,
  )
  // Проверка ключа запросом из песочницы (FR-SEC-05): цель — строка таблицы
  const [checkTarget, setCheckTarget] = useState<CustomSecretView | null>(null)

  const tracked = useSandboxOperation(operation, () => {
    void queryClient.invalidateQueries({ queryKey: ['environment', 'secrets'] })
  })

  const setMutation = useMutation({
    mutationFn: (variables: {
      request: SecretSetInput
      secret?: string
      checkAfter: boolean
    }) => api.setSecret(variables.request, variables.secret),
    onSuccess: (next, variables) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setActionKind('set')
      setSubmitted({
        env: variables.request.env,
        hosts: variables.request.hosts.join(', '),
      })
      setActionError(null)
      setSourceState(INITIAL_SOURCE_STATE)
      setAttempted(false)
      draft.markSaved(EMPTY_SECRET_DRAFT)
      if (variables.checkAfter) {
        setCheckTarget({
          scope: variables.request.sandbox ?? 'global',
          targets: variables.request.hosts,
          env: variables.request.env,
          placeholder: variables.request.placeholder ?? '',
          maskedValue: '',
          headerBinding: variables.request.headers?.join(', ') ?? null,
        })
      }
      // Кеш мутаций держал бы значение до сборки мусора: запрос отправлен - сбрасываем
      dropSetMutation(setMutation)
    },
    onError: (error) => {
      setActionKind('set')
      setOperation(null)
      setActionError(toErrorBody(error))
      dropSetMutation(setMutation)
    },
  })

  const removeMutation = useMutation({
    mutationFn: (request: SecretRemoveRequest) => api.removeSecret(request),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setActionKind('remove')
      setSubmitted(null)
      setActionError(null)
    },
    onError: (error) => {
      setActionKind('remove')
      setOperation(null)
      setActionError(toErrorBody(error))
    },
  })

  const selectedSandbox = sandboxList.some((item) => item.name === form.sandbox)
    ? form.sandbox
    : (sandboxList[0]?.name ?? '')
  const hosts = splitHosts(form.hosts)
  const headers = splitHeaders(form.header)
  const hostIssue = hosts
    .map((host) => ({ host, issue: checkHostEntry(host) }))
    .find((item) => item.issue !== null)
  const hostsError =
    hosts.length === 0
      ? attempted
        ? t('keys.form.hostsRequired')
        : undefined
      : hostIssue?.issue
        ? issueText(i18n, hostIssue.issue, ['environment', 'network', 'common'])
        : undefined
  const envTrimmed = form.env.trim()
  const envError =
    attempted && envTrimmed === ''
      ? t('keys.form.envRequired')
      : envTrimmed !== '' && !isValidEnvName(envTrimmed)
        ? t('keys.form.envInvalid', { name: envTrimmed })
        : undefined
  const sandboxError =
    attempted && form.scope === 'sandbox' && selectedSandbox === ''
      ? t('keys.form.sandboxRequired')
      : undefined
  const formValid =
    hosts.length > 0 &&
    hostIssue === undefined &&
    envTrimmed !== '' &&
    isValidEnvName(envTrimmed) &&
    (form.scope === 'global' || selectedSandbox !== '') &&
    sourceMissingField(sourceState) === null

  const submit = (checkAfter: boolean) => {
    if (!formValid) {
      setAttempted(true)
      return
    }
    setAttempted(false)
    if (setMutation.isPending) return
    openForm()
    const request: SecretSetInput = {
      hosts,
      env: envTrimmed,
      ...(headers.length > 0 ? { headers } : {}),
      ...(form.placeholder.trim() !== ''
        ? { placeholder: form.placeholder.trim() }
        : {}),
      ...(form.scope === 'sandbox' ? { sandbox: selectedSandbox } : {}),
      ...sourceRequestFields(sourceState),
    }
    // Значение больше не в состоянии формы: форма очищается при отправке
    const secret = sourceState.kind === 'value' ? sourceState.value : undefined
    setSourceState(INITIAL_SOURCE_STATE)
    setMutation.mutate({ request, secret, checkAfter })
  }

  const resetForm = () => {
    setFormOpen(false)
    setFormDismissed(true)
    setAttempted(false)
    setSourceState(INITIAL_SOURCE_STATE)
    draft.markSaved(EMPTY_SECRET_DRAFT)
  }

  const confirmRemove = () => {
    const target = deleteTarget
    setDeleteTarget(null)
    if (!target) return
    const request: SecretRemoveRequest = {
      env: target.env,
      ...(target.placeholder !== '' ? { placeholder: target.placeholder } : {}),
      ...(!isGlobalScope(target.scope) ? { sandbox: target.scope } : {}),
    }
    removeMutation.mutate(request)
  }

  /** Открыть форму ключа с полями строки таблицы (действие «Изменить» и вердикт проверки) */
  const openEdit = (row: CustomSecretView) => {
    setCheckTarget(null)
    setDeleteTarget(null)
    openForm()
    setAttempted(false)
    setSourceState(INITIAL_SOURCE_STATE)
    const globalScope = isGlobalScope(row.scope)
    setForm({
      hosts: row.targets.join(', '),
      env: row.env,
      header: row.headerBinding ?? '',
      placeholder: row.placeholder,
      scope: globalScope ? 'global' : 'sandbox',
      sandbox: globalScope ? '' : row.scope,
    })
  }

  if (environment.kind === 'loading') {
    return <LoadingState label={t('keys.loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }

  const currentOperation = tracked.current ?? operation
  const importResult = importSummary(currentOperation)
  const successText =
    currentOperation?.status === 'succeeded'
      ? actionKind === 'set' && submitted
        ? t('keys.form.submitted', {
            env: submitted.env,
            hosts: submitted.hosts,
          })
        : actionKind === 'remove'
          ? t('keys.remove.removed')
          : actionKind === 'import' && importResult
            ? t('keys.importSummary', {
                written: formatNumber(importResult.written, {
                  lang: i18n.language,
                }),
                skipped: formatNumber(importResult.skipped, {
                  lang: i18n.language,
                }),
                failed: formatNumber(importResult.failed, {
                  lang: i18n.language,
                }),
              })
            : undefined
      : undefined

  const view = secrets.data
  const scopeText = (scopeValue: string): string =>
    isGlobalScope(scopeValue) ? t('keys.scopeGlobal') : scopeValue
  const typeText = (typeValue: string): string =>
    t(`keys.types.${typeValue}`, { defaultValue: typeValue })
  const valueText = (value: string): string =>
    value === '(stored)' ? t('keys.storedValue') : value

  const sectionContent = () => {
    if (secrets.isPending) {
      return <LoadingState label={t('keys.loading')} />
    }
    if (secrets.isError) {
      if (
        secrets.error instanceof ApiError &&
        secrets.error.status === 503 &&
        secrets.error.body.code === 'system.no_sbx'
      ) {
        return <EnvironmentNotice kind="no_sbx" />
      }
      if (secrets.error instanceof ApiError) {
        return (
          <div className="flex flex-col items-start gap-2">
            <ErrorCard error={secrets.error.body} />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void secrets.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        )
      }
      return (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="m-0 text-sm text-danger">
            {t('keys.loadFailed')}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void secrets.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
    if (!view) return null
    const empty =
      view.service.length === 0 &&
      view.custom.length === 0 &&
      view.shadowedServices.length === 0

    if (empty) {
      return (
        <EmptyState
          title={t('keys.empty')}
          hint={t('keys.emptyHint')}
          action={
            demo ? undefined : (
              <Button variant="primary" onClick={openForm}>
                {t('keys.add')}
              </Button>
            )
          }
        />
      )
    }

    return (
      <div className="flex flex-col gap-5">
        <section className="flex flex-col gap-2">
          <h2 className="m-0 text-md font-medium">
            {t('keys.sectionService')}
          </h2>
          {view.service.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">{t('keys.serviceEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label={t('keys.sectionService')}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t('keys.columnScope')}</TableHead>
                    <TableHead scope="col">{t('keys.columnType')}</TableHead>
                    <TableHead scope="col">{t('keys.columnName')}</TableHead>
                    <TableHead scope="col">{t('keys.columnValue')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {view.service.map((item, index) => (
                    <TableRow
                      key={`${item.scope}:${item.type}:${item.name}:${index}`}
                    >
                      <TableCell>{scopeText(item.scope)}</TableCell>
                      <TableCell>{typeText(item.type)}</TableCell>
                      <TableCell className="sbx-mono">{item.name}</TableCell>
                      <TableCell className="sbx-mono">
                        {valueText(item.maskedValue)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="m-0 text-md font-medium">{t('keys.sectionCustom')}</h2>
          {view.custom.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">{t('keys.customEmpty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label={t('keys.sectionCustom')}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t('keys.columnScope')}</TableHead>
                    <TableHead scope="col">{t('keys.columnHosts')}</TableHead>
                    <TableHead scope="col">{t('keys.columnEnv')}</TableHead>
                    <TableHead scope="col">{t('keys.columnHeader')}</TableHead>
                    <TableHead scope="col">{t('keys.columnValue')}</TableHead>
                    <TableHead scope="col">{t('keys.columnActions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {view.custom.map((item, index) => (
                    <TableRow
                      key={`${item.scope}:${item.env}:${item.placeholder}:${index}`}
                    >
                      <TableCell>{scopeText(item.scope)}</TableCell>
                      <TableCell className="sbx-mono">
                        {item.targets.join(', ')}
                      </TableCell>
                      <TableCell className="sbx-mono">{item.env}</TableCell>
                      <TableCell className="sbx-mono">
                        {item.headerBinding ?? t('keys.headerAuto')}
                      </TableCell>
                      <TableCell className="sbx-mono">
                        {valueText(item.maskedValue)}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setCheckTarget(item)}
                          >
                            {t('keys.check.button')}
                          </Button>
                          {demo ? null : (
                            <>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openEdit(item)}
                              >
                                {t('keys.edit')}
                              </Button>
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={removeMutation.isPending}
                                onClick={() => setDeleteTarget(item)}
                              >
                                {t('keys.remove.button')}
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>

        {view.shadowedServices.length > 0 ? (
          <section className="flex flex-col gap-1">
            <h2 className="m-0 text-md font-medium">
              {t('keys.shadowedTitle')}
            </h2>
            <p className="sbx-muted m-0 text-sm">{t('keys.shadowedHint')}</p>
            <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
              {view.shadowedServices.map((name) => (
                <li key={name} className="sbx-mono text-sm">
                  {name}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {view.envOnlyCount > 0 ? (
          <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('keys.envOnly', {
              count: formatNumber(view.envOnlyCount, {
                lang: i18n.language,
              }),
            })}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {t('keys.title')}
          </h1>
          <p className="sbx-muted m-0 max-w-[70ch] text-md">
            {t('keys.subtitle')}
          </p>
        </div>
        {demo ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => setImportOpen(true)}>
              <FileUp aria-hidden />
              {t('keys.importFile.button')}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setAttempted(false)
                if (formVisible) {
                  setFormOpen(false)
                  setFormDismissed(true)
                } else {
                  openForm()
                }
              }}
            >
              <Plus aria-hidden />
              {t('keys.add')}
            </Button>
          </div>
        )}
      </header>

      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('keys.demo')}
        </p>
      ) : null}

      <Field label={t('keys.filterSandboxLabel')} className="max-w-xs">
        <Select
          value={
            sandboxList.some((item) => item.name === filterSandbox)
              ? filterSandbox
              : ''
          }
          onChange={(event) => setFilterSandbox(event.target.value)}
        >
          <option value="">{t('keys.filterAll')}</option>
          {sandboxList.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </Select>
      </Field>

      {formVisible && !demo ? (
        <form
          aria-label={t('keys.form.title')}
          className="flex max-w-2xl flex-col gap-3 rounded-sm border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault()
            submit(false)
          }}
        >
          <h2 className="m-0 text-md font-medium">{t('keys.form.title')}</h2>
          <Field
            label={t('keys.form.hostsLabel')}
            hint={t('keys.form.hostsHint')}
            error={hostsError}
          >
            <TextArea
              mono
              rows={2}
              value={form.hosts}
              placeholder={t('keys.form.hostsPlaceholder')}
              aria-invalid={hostsError ? true : undefined}
              onChange={(event) => setForm({ hosts: event.target.value })}
            />
          </Field>
          <Field
            label={t('keys.form.envLabel')}
            hint={t('keys.form.envHint')}
            error={envError}
          >
            <Input
              mono
              value={form.env}
              placeholder={t('keys.form.envPlaceholder')}
              aria-invalid={envError ? true : undefined}
              onChange={(event) => setForm({ env: event.target.value })}
            />
          </Field>
          <Field
            label={t('keys.form.headerLabel')}
            hint={t('keys.form.headerHint')}
          >
            <Input
              mono
              value={form.header}
              placeholder={t('keys.form.headerPlaceholder')}
              onChange={(event) => setForm({ header: event.target.value })}
            />
          </Field>
          <Field
            label={t('keys.form.placeholderLabel')}
            hint={t('keys.form.placeholderHint')}
          >
            <Input
              mono
              value={form.placeholder}
              placeholder={t('keys.form.placeholderPlaceholder')}
              onChange={(event) => setForm({ placeholder: event.target.value })}
            />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">
              {t('keys.form.scopeLabel')}
            </legend>
            <Radio
              label={t('keys.form.scopeGlobal')}
              name="secret-scope"
              inputProps={{
                value: 'global',
                checked: form.scope === 'global',
                onChange: () => setForm({ scope: 'global' }),
              }}
            />
            <Radio
              label={t('keys.form.scopeSandbox')}
              name="secret-scope"
              inputProps={{
                value: 'sandbox',
                checked: form.scope === 'sandbox',
                onChange: () => setForm({ scope: 'sandbox' }),
              }}
            />
            {form.scope === 'sandbox' ? (
              sandboxList.length === 0 ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('keys.form.noSandboxes')}
                </p>
              ) : (
                <Field
                  label={t('keys.form.sandboxLabel')}
                  hint={t('keys.form.sandboxHint')}
                  error={sandboxError}
                  className="max-w-xs"
                >
                  <Select
                    value={selectedSandbox}
                    onChange={(event) =>
                      setForm({ sandbox: event.target.value })
                    }
                  >
                    {sandboxList.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )
            ) : null}
          </fieldset>
          <SecretSourcePicker
            state={sourceState}
            onChange={setSourceState}
            candidates={candidates.data?.entries ?? []}
            attempted={attempted}
            namePrefix="custom-key"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              loading={setMutation.isPending}
            >
              {t('keys.form.submit')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={setMutation.isPending}
              onClick={() => submit(true)}
            >
              {t('keys.form.submitAndCheck')}
            </Button>
            <Button variant="secondary" onClick={resetForm}>
              {t('keys.form.cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      {actionError ? (
        <ApiErrorCard
          title={
            actionKind === 'set'
              ? t('keys.form.submitFailed')
              : t('keys.remove.failed')
          }
          error={actionError}
          namespaces={['environment', 'common']}
        />
      ) : null}

      {currentOperation ? (
        <OperationSummary
          operation={currentOperation}
          successText={successText}
        />
      ) : null}

      {sectionContent()}

      <ServiceKeyPanel
        demo={demo}
        sandboxNames={sandboxList.map((item) => item.name)}
      />

      <HostEnvSection demo={demo} />

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmRemove}
        destructive
        title={t('keys.remove.title', {
          env: deleteTarget?.env ?? '',
        })}
        description={t('keys.remove.description')}
        consequences={[
          t('keys.remove.consequence', {
            env: deleteTarget?.env ?? '',
            hosts: deleteTarget?.targets.join(', ') ?? '',
          }),
        ]}
        confirmLabel={t('keys.remove.confirm')}
      />

      <ImportFileDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={(next) => {
          applyOperation(queryClient, next)
          setOperation(next)
          setActionKind('import')
          setSubmitted(null)
          setActionError(null)
        }}
      />
      {/* Диалог смонтирован только открытым: прошлый итог не остаётся */}
      {checkTarget !== null ? (
        <KeyCheckDialog
          open
          onClose={() => setCheckTarget(null)}
          target={{ kind: 'env', env: checkTarget.env }}
          onEditKey={() => openEdit(checkTarget)}
        />
      ) : null}
    </div>
  )
}
