// Мастер создания образа (T-2.2.3, FR-IMG-02, FR-GEN-08): имя, название,
// версия, агент и его выпуск, инструменты из каталога по порядку, сетевые
// группы библиотеки, необязательный провайдер и сервер. Создание пишет файл
// через PUT /images/{id} документом формы; ошибки проверки ядра остаются у
// полей, мастер не закрывается. После создания открывается редактор.

import { ArrowLeft } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError } from '@/shared/api'
import type { ErrorBody, ErrorDetail } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { issueText } from '@/features/network/issue-text'
import { listNetworkGroups } from '@/features/network/api'
import { Checkbox } from '@/shared/ui/checkbox'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'

import { listImages, saveImage } from './api'
import {
  isValidImageId,
  isValidImageVersion,
  normalizeImageDocumentForSave,
  wizardImageDocument,
  type AgentKind,
  type ImageToolEntry,
  type ImageVolumeDocument,
} from './model'
import { ToolsEditor } from './ToolsEditor'
import { useCatalog } from './useCatalog'
import { isVolumeIssueKey } from './volumes-model'
import { VolumesBlock } from './VolumesTab'

export interface ImageWizardProps {
  onClose: () => void
  /** Образ создан: открыть редактор файла */
  onCreated: (id: string) => void
}

interface ServerIssues {
  fields: Map<string, ErrorDetail>
  volumes: ErrorDetail[]
  rest: ErrorBody | null
}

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

export function ImageWizard({ onClose, onCreated }: ImageWizardProps) {
  const { t, i18n } = useTranslation('images')
  const queryClient = useQueryClient()
  const catalog = useCatalog()
  const groupsQuery = useQuery({
    queryKey: ['library', 'network', 'ids'],
    queryFn: listNetworkGroups,
    staleTime: 5_000,
  })

  const [id, setId] = useState('')
  const [title, setTitle] = useState('')
  const [version, setVersion] = useState('1.0.0')
  const [agentKind, setAgentKind] = useState<AgentKind>('opencode')
  const [agentRelease, setAgentRelease] = useState<string | null>(null)
  const [tools, setTools] = useState<ImageToolEntry[]>([])
  const [groups, setGroups] = useState<string[]>([])
  const [volumes, setVolumes] = useState<ImageVolumeDocument[]>([])
  const [provider, setProvider] = useState('')
  const [autostart, setAutostart] = useState(true)
  const [port, setPort] = useState(4096)
  const [saving, setSaving] = useState(false)
  const [idExists, setIdExists] = useState(false)
  const [serverIssues, setServerIssues] = useState<ServerIssues | null>(null)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)

  const agents = catalog.data?.agents ?? []
  const selectedAgent = agents.find((agent) => agent.id === agentKind)

  const clearSavingErrors = () => {
    setServerIssues(null)
    setSaveError(null)
    setIdExists(false)
  }

  const defaultRelease =
    selectedAgent?.releases.find((release) => release.default) ??
    selectedAgent?.releases[0]
  const effectiveRelease =
    agentKind === 'opencode'
      ? (agentRelease ?? defaultRelease?.version ?? null)
      : null

  const trimmedId = id.trim()
  const clientErrors = useMemo(() => {
    const idError =
      trimmedId === ''
        ? t('wizard.idRequired')
        : !isValidImageId(trimmedId)
          ? t('wizard.idInvalid')
          : idExists
            ? t('wizard.idExists', { id: trimmedId })
            : null
    const titleError = title.trim() === '' ? t('wizard.titleRequired') : null
    const versionError = isValidImageVersion(version.trim())
      ? null
      : t('wizard.versionInvalid')
    const agentError =
      catalog.isSuccess && selectedAgent === undefined
        ? t('wizard.agentRequired')
        : null
    const portValid = Number.isInteger(port) && port >= 1 && port <= 65535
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
    title,
    version,
    port,
    catalog.isSuccess,
    selectedAgent,
    idExists,
    t,
  ])

  const fieldError = (key: string): string | null => {
    const detail = serverIssues?.fields.get(key)
    return detail ? issueText(i18n, detail, ['images', 'network']) : null
  }

  const selectAgent = (nextId: string) => {
    const nextAgent = agents.find((agent) => agent.id === nextId)
    const kind: AgentKind = nextId === 'shell' ? 'shell' : 'opencode'
    setAgentKind(kind)
    setAgentRelease(
      kind === 'opencode'
        ? (nextAgent?.releases.find((release) => release.default)?.version ??
            nextAgent?.releases[0]?.version ??
            null)
        : null,
    )
    if (nextAgent?.serverPort != null) setPort(nextAgent.serverPort)
  }

  const submit = async () => {
    if (clientErrors.hasErrors || saving || !catalog.isSuccess) return
    setSaving(true)
    setServerIssues(null)
    setSaveError(null)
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
          title,
          version,
          agentKind,
          agentRelease: effectiveRelease,
          tools,
          groups,
          provider,
          autostart,
          port,
          volumes,
        }),
      )
      await saveImage(trimmedId, document)
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      queryClient.removeQueries({ queryKey: ['library', 'images', 'list'] })
      onCreated(trimmedId)
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.body.code === 'library.validation_failed') {
          setServerIssues(mapServerDetails(error.body))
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

  const groupList = groupsQuery.data ?? []
  const idError = clientErrors.idError ?? fieldError('id')
  const titleError = clientErrors.titleError ?? fieldError('title')
  const versionError = clientErrors.versionError ?? fieldError('version')
  const agentError = clientErrors.agentError ?? fieldError('agent.kind')
  const releaseError = fieldError('agent.release')
  const toolsError = fieldError('tools')
  const groupsError = fieldError('groups')
  const providerError = fieldError('provider')
  const portError = clientErrors.portError ?? fieldError('server.port')
  const autostartError = fieldError('server.autostart')

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" type="button" onClick={onClose}>
          <ArrowLeft aria-hidden />
          {t('wizard.back')}
        </Button>
        <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {t('wizard.title')}
        </h1>
        <Button
          type="submit"
          variant="primary"
          loading={saving}
          disabled={clientErrors.hasErrors || !catalog.isSuccess}
        >
          {t('wizard.create')}
        </Button>
      </div>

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
      {clientErrors.hasErrors ? (
        <p role="status" className="m-0 text-md text-warning">
          {t('wizard.fixBeforeCreate')}
        </p>
      ) : null}

      <div className="flex max-w-[680px] flex-col gap-6">
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.generalTitle')}
          </h2>
          <Field
            label={t('wizard.idLabel')}
            hint={t('wizard.idHint')}
            error={idError ?? undefined}
          >
            <Input
              mono
              value={id}
              placeholder="python-tools"
              spellCheck={false}
              aria-invalid={idError ? true : undefined}
              onChange={(event) => {
                setId(event.target.value)
                clearSavingErrors()
              }}
            />
          </Field>
          <Field
            label={t('wizard.titleLabel')}
            hint={t('wizard.titleHint')}
            error={titleError ?? undefined}
          >
            <Input
              value={title}
              maxLength={120}
              aria-invalid={titleError ? true : undefined}
              onChange={(event) => {
                setTitle(event.target.value)
                clearSavingErrors()
              }}
            />
          </Field>
          <Field
            label={t('wizard.versionLabel')}
            hint={t('wizard.versionHint')}
            error={versionError ?? undefined}
          >
            <Input
              mono
              value={version}
              placeholder="1.0.0"
              aria-invalid={versionError ? true : undefined}
              onChange={(event) => {
                setVersion(event.target.value)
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
            <p className="m-0 text-md text-danger">
              {t('editor.catalogLoadFailed')}
            </p>
          ) : null}
          <Field
            label={t('wizard.agentLabel')}
            hint={
              selectedAgent
                ? `${selectedAgent.summary} ${t('wizard.agentHint')}`
                : t('wizard.agentHint')
            }
            error={agentError ?? undefined}
          >
            <Select
              value={agentKind}
              disabled={catalog.isPending || catalog.isError}
              aria-invalid={agentError ? true : undefined}
              onChange={(event) => {
                selectAgent(event.target.value)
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
          {agentKind === 'opencode' ? (
            selectedAgent && selectedAgent.releases.length > 0 ? (
              <Field
                label={t('wizard.agentReleaseLabel')}
                hint={t('wizard.agentReleaseHint')}
                error={releaseError ?? undefined}
              >
                <Select
                  value={effectiveRelease ?? ''}
                  aria-invalid={releaseError ? true : undefined}
                  onChange={(event) => {
                    setAgentRelease(event.target.value || null)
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

        <section className="flex flex-col gap-3">
          <ToolsEditor
            heading={t('wizard.toolsTitle')}
            tools={tools}
            onChange={(next) => {
              setTools(next)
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

        <section className="flex flex-col gap-3">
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
              <p className="sbx-muted m-0 text-md">{t('wizard.groupsEmpty')}</p>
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
                      checked: groups.includes(summary.id),
                      onChange: (event) => {
                        setGroups((current) =>
                          event.target.checked
                            ? [...current, summary.id]
                            : current.filter((id) => id !== summary.id),
                        )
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

        <section className="flex flex-col gap-3">
          <VolumesBlock
            volumes={volumes}
            onChange={(next) => {
              setVolumes(next)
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
            error={providerError ?? undefined}
          >
            <Input
              mono
              value={provider}
              placeholder="opencode"
              aria-invalid={providerError ? true : undefined}
              onChange={(event) => {
                setProvider(event.target.value)
                clearSavingErrors()
              }}
            />
          </Field>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">{t('wizard.serverTitle')}</h2>
          <div className="flex flex-col gap-1">
            <Switch
              label={t('wizard.serverAutostartLabel')}
              checked={autostart}
              onCheckedChange={(checked) => {
                setAutostart(checked)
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
            error={portError ?? undefined}
          >
            <Input
              mono
              type="number"
              min={1}
              max={65535}
              value={String(port)}
              aria-invalid={portError ? true : undefined}
              onChange={(event) => {
                setPort(
                  event.target.value === ''
                    ? Number.NaN
                    : Number(event.target.value),
                )
                clearSavingErrors()
              }}
            />
          </Field>
        </section>
      </div>
    </form>
  )
}
