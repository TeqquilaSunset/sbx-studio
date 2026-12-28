// Мастер создания образа (T-2.2.3, FR-IMG-02, FR-GEN-08; T-3.12.18/19/20/21):
// свой маршрут /images/new, значения полей — одним объектом-черновиком,
// в открытом виде только обязательное («Общее» и «Агент»), остальное — в
// свёрнутом «Дополнительно». Ошибки полей показываются после ввода или
// попытки создать; действия — в закреплённой полосе внизу. Создание пишет
// файл через PUT /images/{id} и открывает редактор; «Создать и собрать» —
// редактор с предпроверкой сборки (build=1).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { ApiError } from '@/shared/api'
import type { ErrorBody, ErrorDetail } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { issueText } from '@/features/network/issue-text'
import { listNetworkGroups } from '@/features/network/api'
import { useDraftForm } from '@/features/shell/use-draft-form'
import { useTouchedFields } from '@/shared/lib/use-touched-fields'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Field, useFieldAria } from '@/shared/ui/field'
import { FormActionBar } from '@/shared/ui/form-action-bar'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'

import { listImages, saveImage } from './api'
import {
  defaultWizardState,
  isValidImageId,
  isValidImageVersion,
  normalizeImageDocumentForSave,
  wizardImageDocument,
  type AgentKind,
  type ImageWizardState,
} from './model'
import { ToolsEditor } from './ToolsEditor'
import { useCatalog } from './useCatalog'
import { isVolumeIssueKey } from './volumes-model'
import { VolumesBlock } from './VolumesTab'

interface ServerIssues {
  fields: Map<string, ErrorDetail>
  volumes: ErrorDetail[]
  rest: ErrorBody | null
}

type WizardFieldKey =
  | 'id'
  | 'title'
  | 'version'
  | 'agentKind'
  | 'agentRelease'
  | 'tools'
  | 'groups'
  | 'volumes'
  | 'provider'
  | 'autostart'
  | 'port'

interface WizardErrorEntry {
  key: WizardFieldKey
  /** Ошибка в разделе «Дополнительно» — его нужно раскрыть перед переходом */
  inExtra: boolean
}

const EXTRA_FIELDS = new Set<WizardFieldKey>([
  'tools',
  'groups',
  'volumes',
  'provider',
  'autostart',
  'port',
])

const FIELD_KEYS = new Set([
  'title',
  'version',
  'provider',
  'agent.kind',
  'agent.release',
  'server.port',
  'server.autostart',
])

function fieldKeyOf(detailKey: string): string | null {
  if (FIELD_KEYS.has(detailKey)) return detailKey
  if (detailKey === 'network.groups' || detailKey.startsWith('network.groups.'))
    return 'groups'
  if (detailKey.startsWith('tools')) return 'tools'
  if (detailKey === 'agent') return 'agent.kind'
  return null
}

function mapServerDetails(body: ErrorBody): ServerIssues {
  const fields = new Map<string, ErrorDetail>()
  const volumes: ErrorDetail[] = []
  const rest: ErrorDetail[] = []
  for (const detail of body.details ?? []) {
    const key = detail.key ?? ''
    if (isVolumeIssueKey(key)) {
      volumes.push(detail)
      continue
    }
    const mapped = fieldKeyOf(key)
    if (mapped !== null) {
      fields.set(mapped, detail)
    } else {
      rest.push(detail)
    }
  }
  return {
    fields,
    volumes,
    rest: rest.length > 0 ? { ...body, details: rest } : null,
  }
}

/** Ошибки сохранения есть в разделе «Дополнительно» — его нужно раскрыть */
function issuesInExtra(issues: ServerIssues): boolean {
  return (
    issues.fields.has('tools') ||
    issues.fields.has('groups') ||
    issues.fields.has('provider') ||
    issues.fields.has('server.autostart') ||
    issues.fields.has('server.port') ||
    issues.volumes.length > 0
  )
}

/** В «Дополнительно» уже что-то заполнено (черновик) — раздел раскрывается сам */
function hasExtraValues(state: ImageWizardState): boolean {
  return (
    state.tools.length > 0 ||
    state.groups.length > 0 ||
    state.volumes.length > 0 ||
    state.provider.trim() !== '' ||
    state.autostart !== true ||
    state.port !== 4096
  )
}

/** Запоминает DOM-id поля из Field — для перехода к первому ошибочному полю */
function FocusFieldId({
  fieldKey,
  fieldIds,
}: {
  fieldKey: WizardFieldKey
  fieldIds: { current: Map<WizardFieldKey, string> }
}) {
  const field = useFieldAria()
  useEffect(() => {
    if (field) fieldIds.current.set(fieldKey, field.inputId)
  }, [field, fieldKey, fieldIds])
  return null
}

export function ImageWizard() {
  const { t, i18n } = useTranslation('images')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const catalog = useCatalog()
  const fields = useTouchedFields()
  const groupsQuery = useQuery({
    queryKey: ['library', 'network', 'ids'],
    queryFn: listNetworkGroups,
    staleTime: 5_000,
  })

  const {
    value: state,
    set: setState,
    discard,
  } = useDraftForm<ImageWizardState>({
    formKey: 'image-new',
    draftKey: 'new',
    saved: null,
    initial: defaultWizardState(),
  })
  const [saving, setSaving] = useState(false)
  const [idExists, setIdExists] = useState(false)
  const [serverIssues, setServerIssues] = useState<ServerIssues | null>(null)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [extraOpen, setExtraOpen] = useState(false)
  const [autoOpenedExtra, setAutoOpenedExtra] = useState(false)
  const [focusTick, setFocusTick] = useState(0)
  const pendingFocus = useRef<WizardFieldKey | null>(null)
  const fieldIds = useRef(new Map<WizardFieldKey, string>())

  const agents = catalog.data?.agents ?? []
  const selectedAgent = agents.find((agent) => agent.id === state.agentKind)

  const clearSavingErrors = () => {
    setServerIssues(null)
    setSaveError(null)
    setIdExists(false)
  }

  const defaultRelease =
    selectedAgent?.releases.find((release) => release.default) ??
    selectedAgent?.releases[0]
  const effectiveRelease =
    state.agentKind === 'opencode'
      ? (state.agentRelease ?? defaultRelease?.version ?? null)
      : null

  const trimmedId = state.id.trim()
  const clientErrors = useMemo(() => {
    const idError =
      trimmedId === ''
        ? t('wizard.idRequired')
        : !isValidImageId(trimmedId)
          ? t('wizard.idInvalid')
          : idExists
            ? t('wizard.idExists', { id: trimmedId })
            : null
    const titleError =
      state.title.trim() === '' ? t('wizard.titleRequired') : null
    const versionError = isValidImageVersion(state.version.trim())
      ? null
      : t('wizard.versionInvalid')
    const agentError =
      catalog.isSuccess && selectedAgent === undefined
        ? t('wizard.agentRequired')
        : null
    const portValid =
      Number.isInteger(state.port) && state.port >= 1 && state.port <= 65535
    const portError = portValid ? null : t('wizard.portInvalid')
    const hasErrors =
      idError !== null ||
      titleError !== null ||
      versionError !== null ||
      agentError !== null ||
      portError !== null
    return {
      idError,
      titleError,
      versionError,
      agentError,
      portError,
      hasErrors,
    }
  }, [
    trimmedId,
    state.title,
    state.version,
    state.port,
    catalog.isSuccess,
    selectedAgent,
    idExists,
    t,
  ])

  const fieldError = (key: string): string | null => {
    const detail = serverIssues?.fields.get(key)
    return detail ? issueText(i18n, detail, ['images', 'network']) : null
  }

  const serverMessages = {
    id: fieldError('id'),
    title: fieldError('title'),
    version: fieldError('version'),
    agentKind: fieldError('agent.kind'),
    agentRelease: fieldError('agent.release'),
    tools: fieldError('tools'),
    groups: fieldError('groups'),
    provider: fieldError('provider'),
    autostart: fieldError('server.autostart'),
    port: fieldError('server.port'),
  }

  const errors: WizardErrorEntry[] = []
  if (clientErrors.idError !== null || serverMessages.id !== null) {
    errors.push({ key: 'id', inExtra: false })
  }
  if (clientErrors.titleError !== null || serverMessages.title !== null) {
    errors.push({ key: 'title', inExtra: false })
  }
  if (clientErrors.versionError !== null || serverMessages.version !== null) {
    errors.push({ key: 'version', inExtra: false })
  }
  if (clientErrors.agentError !== null || serverMessages.agentKind !== null) {
    errors.push({ key: 'agentKind', inExtra: false })
  }
  if (serverMessages.agentRelease !== null) {
    errors.push({ key: 'agentRelease', inExtra: false })
  }
  if (serverMessages.tools !== null) {
    errors.push({ key: 'tools', inExtra: true })
  }
  if (serverMessages.groups !== null) {
    errors.push({ key: 'groups', inExtra: true })
  }
  const volumeIssueCount = serverIssues?.volumes.length ?? 0
  for (let index = 0; index < volumeIssueCount; index += 1) {
    errors.push({ key: 'volumes', inExtra: true })
  }
  if (serverMessages.provider !== null) {
    errors.push({ key: 'provider', inExtra: true })
  }
  if (serverMessages.autostart !== null) {
    errors.push({ key: 'autostart', inExtra: true })
  }
  if (clientErrors.portError !== null || serverMessages.port !== null) {
    errors.push({ key: 'port', inExtra: true })
  }

  // Ошибка поля видна после ввода в поле или попытки создать; серверные
  // ошибки показываются сразу, как пришли с сохранения
  const visibleError = (
    key: WizardFieldKey,
    client: string | null,
    server: string | null,
  ): string | null =>
    client !== null && fields.showError(key) ? client : server

  const idError = visibleError('id', clientErrors.idError, serverMessages.id)
  const titleError = visibleError(
    'title',
    clientErrors.titleError,
    serverMessages.title,
  )
  const versionError = visibleError(
    'version',
    clientErrors.versionError,
    serverMessages.version,
  )
  const agentError = visibleError(
    'agentKind',
    clientErrors.agentError,
    serverMessages.agentKind,
  )
  const releaseError = serverMessages.agentRelease
  const toolsError = serverMessages.tools
  const groupsError = serverMessages.groups
  const providerError = serverMessages.provider
  const autostartError = serverMessages.autostart
  const portError = visibleError(
    'port',
    clientErrors.portError,
    serverMessages.port,
  )

  const extraDraft = hasExtraValues(state)
  if (extraDraft && !autoOpenedExtra) {
    setAutoOpenedExtra(true)
    setExtraOpen(true)
  }

  const focusField = useCallback((key: WizardFieldKey) => {
    if (key === 'tools' || key === 'groups' || key === 'volumes') {
      document.getElementById(`wizard-${key}`)?.focus()
      return
    }
    if (key === 'autostart') {
      const wrapper = document.getElementById('wizard-autostart')
      const control = wrapper?.querySelector<HTMLElement>('button')
      ;(control ?? wrapper)?.focus()
      return
    }
    const inputId = fieldIds.current.get(key)
    if (inputId !== undefined) document.getElementById(inputId)?.focus()
  }, [])

  useEffect(() => {
    const key = pendingFocus.current
    if (key === null) return
    if (EXTRA_FIELDS.has(key) && !extraOpen) return
    pendingFocus.current = null
    focusField(key)
  }, [focusTick, extraOpen, focusField])

  const selectAgent = (nextId: string) => {
    const nextAgent = agents.find((agent) => agent.id === nextId)
    const kind: AgentKind = nextId === 'shell' ? 'shell' : 'opencode'
    setState({
      agentKind: kind,
      agentRelease:
        kind === 'opencode'
          ? (nextAgent?.releases.find((release) => release.default)?.version ??
            nextAgent?.releases[0]?.version ??
            null)
          : null,
      ...(nextAgent?.serverPort != null ? { port: nextAgent.serverPort } : {}),
    })
  }

  const createImage = async (build: boolean) => {
    fields.markSubmitted()
    if (clientErrors.hasErrors || saving || !catalog.isSuccess) return
    setSaving(true)
    setServerIssues(null)
    setSaveError(null)
    setIdExists(false)
    try {
      // Имя занято проверяется по списку; ядро отклонит конфликт при записи
      const summaries = await queryClient.ensureQueryData({
        queryKey: ['library', 'images', 'ids'],
        queryFn: listImages,
        staleTime: 5_000,
      })
      if (summaries.some((summary) => summary.id === trimmedId)) {
        setIdExists(true)
        return
      }
      const document = normalizeImageDocumentForSave(
        wizardImageDocument({
          id: trimmedId,
          title: state.title,
          version: state.version,
          agentKind: state.agentKind,
          agentRelease: effectiveRelease,
          tools: state.tools,
          groups: state.groups,
          provider: state.provider,
          autostart: state.autostart,
          port: state.port,
          volumes: state.volumes,
        }),
      )
      await saveImage(trimmedId, document)
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      queryClient.removeQueries({ queryKey: ['library', 'images', 'list'] })
      // Черновик новой записи после создания больше не нужен
      discard()
      void navigate({
        to: '/images',
        search: build ? { image: trimmedId, build: '1' } : { image: trimmedId },
      })
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.body.code === 'library.validation_failed') {
          const mapped = mapServerDetails(error.body)
          setServerIssues(mapped)
          if (issuesInExtra(mapped)) setExtraOpen(true)
        } else if (error.body.code === 'image.name_invalid') {
          setServerIssues({
            fields: new Map([
              ['id', { code: error.body.code, params: error.body.params }],
            ]),
            volumes: [],
            rest: null,
          })
        } else {
          setSaveError(error.body)
        }
      } else {
        setSaveError({
          code: 'api.unknown',
          technical: String(error),
          details: [],
          hints: [],
          output: '',
        })
      }
    } finally {
      setSaving(false)
    }
  }

  const handleErrorClick = () => {
    const first = errors[0]
    if (first === undefined) return
    pendingFocus.current = first.key
    if (first.inExtra) setExtraOpen(true)
    setFocusTick((tick) => tick + 1)
  }

  const groupList = groupsQuery.data ?? []

  return (
    <form
      id="image-wizard"
      className="flex min-h-full flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        void createImage(false)
      }}
    >
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('wizard.title')}
      </h1>

      {saveError ? (
        <ApiErrorCard
          title={t('wizard.createFailed')}
          error={saveError}
          namespaces={['images', 'network']}
        />
      ) : null}
      {serverIssues?.rest ? (
        <ApiErrorCard
          title={t('wizard.createFailed')}
          error={serverIssues.rest}
          namespaces={['images', 'network']}
        />
      ) : null}

      <div className="flex max-w-[680px] flex-col gap-6">
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.generalTitle')}
          </h2>
          <Field
            label={t('wizard.idLabel')}
            hint={t('wizard.idHint')}
            required
            error={idError ?? undefined}
          >
            <FocusFieldId fieldKey="id" fieldIds={fieldIds} />
            <Input
              mono
              value={state.id}
              placeholder="python-tools"
              spellCheck={false}
              aria-invalid={idError ? true : undefined}
              onChange={(event) => {
                setState({ id: event.target.value })
                fields.touch('id')
                clearSavingErrors()
              }}
            />
          </Field>
          <Field
            label={t('wizard.titleLabel')}
            hint={t('wizard.titleHint')}
            required
            error={titleError ?? undefined}
          >
            <FocusFieldId fieldKey="title" fieldIds={fieldIds} />
            <Input
              value={state.title}
              maxLength={120}
              aria-invalid={titleError ? true : undefined}
              onChange={(event) => {
                setState({ title: event.target.value })
                fields.touch('title')
                clearSavingErrors()
              }}
            />
          </Field>
          <Field
            label={t('wizard.versionLabel')}
            hint={t('wizard.versionHint')}
            required
            error={versionError ?? undefined}
          >
            <FocusFieldId fieldKey="version" fieldIds={fieldIds} />
            <Input
              mono
              value={state.version}
              placeholder="1.0.0"
              aria-invalid={versionError ? true : undefined}
              onChange={(event) => {
                setState({ version: event.target.value })
                fields.touch('version')
                clearSavingErrors()
              }}
            />
          </Field>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">{t('wizard.agentTitle')}</h2>
          {catalog.isPending ? (
            <p className="sbx-muted m-0 text-md">
              {t('editor.catalogLoading')}
            </p>
          ) : null}
          {catalog.isError ? (
            <div className="flex flex-col items-start gap-2">
              <ApiErrorCard
                title={t('editor.catalogLoadFailed')}
                error={
                  catalog.error instanceof ApiError
                    ? catalog.error.body
                    : {
                        code: 'api.unknown',
                        params: {},
                        technical: String(catalog.error),
                        details: [],
                        hints: [],
                        output: '',
                      }
                }
                namespaces={['images', 'network']}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void catalog.refetch()}
              >
                {t('common:actions.retry')}
              </Button>
            </div>
          ) : null}
          <Field
            label={t('wizard.agentLabel')}
            hint={
              selectedAgent
                ? `${selectedAgent.summary} ${t('wizard.agentHint')}`
                : t('wizard.agentHint')
            }
            required
            error={agentError ?? undefined}
          >
            <FocusFieldId fieldKey="agentKind" fieldIds={fieldIds} />
            <Select
              value={state.agentKind}
              disabled={catalog.isPending || catalog.isError}
              aria-invalid={agentError ? true : undefined}
              onChange={(event) => {
                selectAgent(event.target.value)
                fields.touch('agentKind')
                clearSavingErrors()
              }}
            >
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.title}
                </option>
              ))}
            </Select>
          </Field>
          {state.agentKind === 'opencode' ? (
            selectedAgent && selectedAgent.releases.length > 0 ? (
              <Field
                label={t('wizard.agentReleaseLabel')}
                hint={t('wizard.agentReleaseHint')}
                optional
                error={releaseError ?? undefined}
              >
                <FocusFieldId fieldKey="agentRelease" fieldIds={fieldIds} />
                <Select
                  value={effectiveRelease ?? ''}
                  aria-invalid={releaseError ? true : undefined}
                  onChange={(event) => {
                    setState({ agentRelease: event.target.value || null })
                    fields.touch('agentRelease')
                    clearSavingErrors()
                  }}
                >
                  {selectedAgent.releases.map((release) => (
                    <option key={release.version} value={release.version}>
                      {release.default
                        ? t('editor.toolVersionDefaultOption', {
                            version: release.version,
                          })
                        : release.version}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <p className="sbx-muted m-0 text-md">
                {t('wizard.agentNoReleases')}
              </p>
            )
          ) : null}
        </section>

        <details
          data-testid="wizard-extra"
          open={extraOpen}
          className="flex flex-col gap-3"
        >
          <summary
            className="cursor-pointer select-none text-lg font-medium"
            onClick={(event) => {
              event.preventDefault()
              setExtraOpen((current) => !current)
            }}
          >
            {t('wizard.extraTitle')}
          </summary>
          <div className="mt-3 flex flex-col gap-6">
            <section
              id="wizard-tools"
              tabIndex={-1}
              className="flex flex-col gap-3 outline-none"
            >
              <ToolsEditor
                heading={t('wizard.toolsTitle')}
                tools={state.tools}
                onChange={(next) => {
                  setState({ tools: next })
                  fields.touch('tools')
                  clearSavingErrors()
                }}
              />
              <p className="sbx-muted m-0 text-md">{t('wizard.toolsHint')}</p>
              {toolsError ? (
                <p role="alert" className="m-0 text-sm text-danger">
                  {toolsError}
                </p>
              ) : null}
            </section>

            <section
              id="wizard-groups"
              tabIndex={-1}
              className="flex flex-col gap-3 outline-none"
            >
              <h2 className="m-0 text-lg font-medium">
                {t('wizard.networkTitle')}
              </h2>
              <fieldset className="flex flex-col gap-1">
                <legend className="font-medium text-fg">
                  {t('wizard.groupsLabel')}
                </legend>
                <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
                  {t('wizard.groupsHint')}
                </p>
                {groupsQuery.isPending ? (
                  <p className="sbx-muted m-0 text-md">
                    {t('wizard.groupsLoading')}
                  </p>
                ) : null}
                {groupsQuery.isError ? (
                  <p className="m-0 text-md text-danger">
                    {t('wizard.groupsLoadFailed')}
                  </p>
                ) : null}
                {groupsQuery.isSuccess && groupList.length === 0 ? (
                  <p className="sbx-muted m-0 text-md">
                    {t('wizard.groupsEmpty')}
                  </p>
                ) : null}
                {groupsQuery.isSuccess
                  ? groupList.map((summary) => (
                      <Checkbox
                        key={summary.id}
                        label={
                          <span>
                            {summary.title}
                            <span className="sbx-mono sbx-muted ml-2 text-base">
                              {summary.id}
                            </span>
                          </span>
                        }
                        inputProps={{
                          checked: state.groups.includes(summary.id),
                          onChange: (event) => {
                            setState((current) => ({
                              ...current,
                              groups: event.target.checked
                                ? [...current.groups, summary.id]
                                : current.groups.filter(
                                    (id) => id !== summary.id,
                                  ),
                            }))
                            fields.touch('groups')
                            clearSavingErrors()
                          },
                        }}
                      />
                    ))
                  : null}
                {groupsError ? (
                  <p role="alert" className="m-0 text-sm text-danger">
                    {groupsError}
                  </p>
                ) : null}
              </fieldset>
            </section>

            <section
              id="wizard-volumes"
              tabIndex={-1}
              className="flex flex-col gap-3 outline-none"
            >
              <VolumesBlock
                volumes={state.volumes}
                onChange={(next) => {
                  setState({ volumes: next })
                  fields.touch('volumes')
                  clearSavingErrors()
                }}
                serverIssues={serverIssues?.volumes}
                heading={t('wizard.volumesTitle')}
                hint={t('wizard.volumesHint')}
              />
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('wizard.providerTitle')}
              </h2>
              <Field
                label={t('wizard.providerLabel')}
                hint={t('wizard.providerHint')}
                optional
                error={providerError ?? undefined}
              >
                <FocusFieldId fieldKey="provider" fieldIds={fieldIds} />
                <Input
                  mono
                  value={state.provider}
                  placeholder="opencode"
                  aria-invalid={providerError ? true : undefined}
                  onChange={(event) => {
                    setState({ provider: event.target.value })
                    fields.touch('provider')
                    clearSavingErrors()
                  }}
                />
              </Field>
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('wizard.serverTitle')}
              </h2>
              <div
                id="wizard-autostart"
                tabIndex={-1}
                className="flex flex-col gap-1 outline-none"
              >
                <Switch
                  label={t('wizard.serverAutostartLabel')}
                  checked={state.autostart}
                  onCheckedChange={(checked) => {
                    setState({ autostart: checked })
                    fields.touch('autostart')
                    clearSavingErrors()
                  }}
                />
                <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
                  {t('wizard.serverAutostartHint')}
                </p>
                {autostartError ? (
                  <p role="alert" className="m-0 text-sm text-danger">
                    {autostartError}
                  </p>
                ) : null}
              </div>
              <Field
                label={t('wizard.serverPortLabel')}
                hint={t('wizard.serverPortHint')}
                required
                error={portError ?? undefined}
              >
                <FocusFieldId fieldKey="port" fieldIds={fieldIds} />
                <Input
                  mono
                  type="number"
                  min={1}
                  max={65535}
                  value={Number.isFinite(state.port) ? String(state.port) : ''}
                  aria-invalid={portError ? true : undefined}
                  onChange={(event) => {
                    setState({
                      port:
                        event.target.value === ''
                          ? Number.NaN
                          : Number(event.target.value),
                    })
                    fields.touch('port')
                    clearSavingErrors()
                  }}
                />
              </Field>
            </section>
          </div>
        </details>
      </div>

      <FormActionBar
        onBack={() => {
          void navigate({ to: '/images' })
        }}
        backAria={t('wizard.backAria')}
        submitLabel={t('wizard.create')}
        onSubmit={() => {
          void createImage(false)
        }}
        disabled={false}
        loading={saving}
        errorCount={errors.length}
        showErrorCount={fields.hasInteracted}
        requiredCount={errors.length}
        onErrorClick={handleErrorClick}
      >
        <Button
          variant="secondary"
          onClick={() => {
            void createImage(true)
          }}
        >
          {t('wizard.createAndBuild')}
        </Button>
      </FormActionBar>
    </form>
  )
}
