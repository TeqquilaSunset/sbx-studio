// Вкладки редактора образа (5.2.5): основное, агент и сервер, инструменты,
// сеть, переменные. Каждый таб получает черновик документа и функцию правки;
// проверка полей — при вводе (FR-IMG-05), тексты ошибок — из словаря.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'

import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'

import { listNetworkGroups } from '@/features/network/api'
import { HostLines } from '@/features/network/HostLines'
import {
  checkHostService,
  collectHostIssues,
  type HostRule,
} from '@/features/network/host-entry'
import { issueText } from '@/features/network/issue-text'
import {
  toolEntryName,
  toolEntryParams,
  isValidEnvName,
  type ImageDocument,
  type ImageToolEntry,
} from './model'
import { TextArea } from './TextArea'

/** Общий вид пропсов вкладки: черновик и точечная правка */
export interface TabProps {
  draft: ImageDocument
  patch: (changes: Partial<ImageDocument>) => void
}

// --- Основное: название, версия, провайдер, сертификаты, инструкции ---

export interface GeneralTabProps extends TabProps {
  /** Тексты ошибок под полями: проверка при вводе и ошибки сохранения */
  errors?: {
    title?: string | null
    version?: string | null
    provider?: string | null
  }
}

export function GeneralTab({ draft, patch, errors }: GeneralTabProps) {
  const { t } = useTranslation('images')
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field
        label={t('editor.titleLabel')}
        hint={t('editor.titleHint')}
        error={errors?.title ?? undefined}
      >
        <Input
          value={draft.title}
          maxLength={120}
          aria-invalid={errors?.title ? true : undefined}
          onChange={(event) => patch({ title: event.target.value })}
        />
      </Field>
      <Field
        label={t('editor.versionLabel')}
        hint={t('editor.versionHint')}
        error={errors?.version ?? undefined}
      >
        <Input
          mono
          value={draft.version}
          placeholder="1.0.0"
          aria-invalid={errors?.version ? true : undefined}
          onChange={(event) => patch({ version: event.target.value })}
        />
      </Field>
      <Field
        label={t('editor.providerLabel')}
        hint={t('editor.providerHint')}
        error={errors?.provider ?? undefined}
      >
        <Input
          mono
          value={draft.provider ?? ''}
          placeholder="opencode"
          aria-invalid={errors?.provider ? true : undefined}
          onChange={(event) => patch({ provider: event.target.value })}
        />
      </Field>
      <Field
        label={t('editor.certificatesLabel')}
        hint={t('editor.certificatesHint')}
      >
        <Input
          mono
          value={draft.certificates.join(', ')}
          placeholder="corp-root.pem"
          onChange={(event) =>
            patch({
              certificates: event.target.value
                .split(',')
                .map((name) => name.trim())
                .filter((name) => name !== ''),
            })
          }
        />
      </Field>
      <Field
        label={t('editor.instructionsLabel')}
        hint={t('editor.instructionsHint')}
      >
        <TextArea
          value={draft.instructions ?? ''}
          rows={4}
          onChange={(event) => patch({ instructions: event.target.value })}
        />
      </Field>
    </div>
  )
}

// --- Агент и сервер ---

export function AgentTab({ draft, patch }: TabProps) {
  const { t } = useTranslation('images')
  const port = String(draft.server.port)
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field
        label={t('editor.agentKindLabel')}
        hint={t('editor.agentKindHint')}
      >
        <Select
          value={draft.agent.kind}
          onChange={(event) =>
            patch({
              agent: {
                kind: event.target.value as ImageDocument['agent']['kind'],
                release: draft.agent.release,
              },
            })
          }
        >
          <option value="opencode">opencode</option>
          <option value="shell">shell</option>
        </Select>
      </Field>
      {draft.agent.kind === 'opencode' ? (
        <Field
          label={t('editor.agentReleaseLabel')}
          hint={t('editor.agentReleaseHint')}
        >
          <Input
            mono
            value={draft.agent.release ?? ''}
            placeholder="2.5.0"
            onChange={(event) =>
              patch({
                agent: {
                  kind: draft.agent.kind,
                  release:
                    event.target.value === '' ? null : event.target.value,
                },
              })
            }
          />
        </Field>
      ) : null}
      <Switch
        label={t('editor.serverAutostartLabel')}
        checked={draft.server.autostart}
        onCheckedChange={(checked) =>
          patch({ server: { ...draft.server, autostart: checked } })
        }
      />
      <Field
        label={t('editor.serverPortLabel')}
        hint={t('editor.serverPortHint')}
      >
        <Input
          mono
          type="number"
          min={1}
          max={65535}
          value={port}
          onChange={(event) =>
            patch({
              server: {
                ...draft.server,
                port:
                  event.target.value === '' ? NaN : Number(event.target.value),
              },
            })
          }
        />
      </Field>
    </div>
  )
}

// --- Инструменты: имя или {имя: параметры}, порядок как в файле ---

interface ToolRowProps {
  entry: ImageToolEntry
  index: number
  duplicate: boolean
  onChange: (entry: ImageToolEntry) => void
  onRemove: () => void
}

function ToolRow({
  entry,
  index,
  duplicate,
  onChange,
  onRemove,
}: ToolRowProps) {
  const { t } = useTranslation('images')
  const name = toolEntryName(entry)
  const params = toolEntryParams(entry)
  const hasParams = entry !== null && typeof entry === 'object'

  // Текст параметров: правка пользователя действует, пока не изменилась
  // сама запись; иначе текст выводится из документа
  const serialised = hasParams ? JSON.stringify(params) : ''
  const [edit, setEdit] = useState<{
    serialised: string
    raw: string
    valid: boolean
  } | null>(null)
  const rawParams =
    edit?.serialised === serialised
      ? edit.raw
      : hasParams
        ? JSON.stringify(params, null, 2)
        : ''

  const isPlainObject = (value: unknown): boolean =>
    value !== null && typeof value === 'object' && !Array.isArray(value)

  const paramsInvalid =
    rawParams.trim() !== '' &&
    (edit?.serialised === serialised ? !edit.valid : !isPlainObject(params))

  const applyParams = (text: string) => {
    if (text.trim() === '') {
      setEdit({ serialised, raw: text, valid: true })
      onChange(name)
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
    const valid = isPlainObject(parsed)
    setEdit({ serialised, raw: text, valid })
    if (valid) {
      onChange({ [name]: parsed })
    }
  }

  return (
    <div className="flex flex-col gap-1 rounded-sm border border-border p-2">
      <div className="flex items-start gap-2">
        <Field
          label={
            <span className="sr-only">
              {t('editor.toolNameLabel', { number: index + 1 })}
            </span>
          }
          error={duplicate ? t('editor.toolDuplicate', { name }) : undefined}
          className="w-56 flex-none"
        >
          <Input
            mono
            value={name}
            aria-invalid={duplicate ? true : undefined}
            onChange={(event) => {
              const nextName = event.target.value
              onChange(
                hasParams && params !== null
                  ? { [nextName]: params }
                  : nextName,
              )
            }}
          />
        </Field>
        {!hasParams ? (
          <Button
            variant="ghost"
            size="sm"
            className="mt-1"
            onClick={() => onChange({ [name]: {} })}
          >
            {t('editor.toolAddParams')}
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" className="mt-1" onClick={onRemove}>
          <X aria-hidden />
          <span className="sr-only">
            {t('editor.toolRemove', { name, number: index + 1 })}
          </span>
        </Button>
      </div>
      {hasParams ? (
        <Field
          label={
            <span className="sr-only">
              {t('editor.toolParamsLabel', { name })}
            </span>
          }
          hint={t('editor.toolParamsHint')}
          error={paramsInvalid ? t('editor.toolParamsInvalid') : undefined}
        >
          <TextArea
            mono
            rows={3}
            value={rawParams}
            aria-invalid={paramsInvalid ? true : undefined}
            onChange={(event) => applyParams(event.target.value)}
          />
        </Field>
      ) : null}
    </div>
  )
}

export function ToolsTab({ draft, patch }: TabProps) {
  const { t } = useTranslation('images')
  const names = draft.tools.map(toolEntryName)
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <p className="sbx-muted m-0 text-md">{t('editor.toolsHint')}</p>
      <div className="flex flex-col gap-2">
        {draft.tools.map((entry, index) => (
          <ToolRow
            key={index}
            entry={entry}
            index={index}
            duplicate={names.indexOf(names[index] ?? '') !== index}
            onChange={(next) => {
              const tools = [...draft.tools]
              tools[index] = next
              patch({ tools })
            }}
            onRemove={() =>
              patch({
                tools: draft.tools.filter((_, current) => current !== index),
              })
            }
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {['dotnet', 'python', 'node'].map((tool) => (
          <Button
            key={tool}
            variant="secondary"
            size="sm"
            onClick={() => patch({ tools: [...draft.tools, tool] })}
          >
            <Plus aria-hidden />
            {tool}
          </Button>
        ))}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => patch({ tools: [...draft.tools, ''] })}
        >
          <Plus aria-hidden />
          {t('editor.toolCustom')}
        </Button>
      </div>
    </div>
  )
}

// --- Сеть: группы, разрешить, запретить, службы хоста ---

export interface NetworkTabProps extends TabProps {
  /** Ошибки сохранения по спискам сети: allow/deny/hostServices */
  serverLines?: {
    allow?: Map<number, string>
    deny?: Map<number, string>
    services?: Map<number, string>
  }
}

export function NetworkTab({ draft, patch, serverLines }: NetworkTabProps) {
  const { t } = useTranslation('images')
  const groups = useQuery({
    queryKey: ['library', 'network', 'ids'],
    queryFn: listNetworkGroups,
    staleTime: 5_000,
  })

  const serviceRule = (entry: string): HostRule | null =>
    checkHostService(entry)

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <fieldset
        className="flex flex-col gap-1"
        aria-label={t('editor.groupsLabel')}
      >
        <legend className="font-medium text-fg">
          {t('editor.groupsLabel')}
        </legend>
        <p className="text-sm text-fg-muted">{t('editor.groupsHint')}</p>
        {groups.isPending ? (
          <p className="text-md text-fg-muted">{t('editor.groupsLoading')}</p>
        ) : null}
        {groups.isError ? (
          <p className="text-md text-danger">{t('editor.groupsLoadFailed')}</p>
        ) : null}
        {groups.isSuccess
          ? [
              ...groups.data.map((summary) => summary.id),
              ...draft.network.groups.filter(
                (id) => !groups.data.some((summary) => summary.id === id),
              ),
            ].map((id) => (
              <Checkbox
                key={id}
                label={
                  groups.data.some((summary) => summary.id === id)
                    ? id
                    : t('editor.groupMissing', { id })
                }
                inputProps={{
                  checked: draft.network.groups.includes(id),
                  onChange: (event) =>
                    patch({
                      network: {
                        ...draft.network,
                        groups: event.target.checked
                          ? [...draft.network.groups, id]
                          : draft.network.groups.filter(
                              (current) => current !== id,
                            ),
                      },
                    }),
                }}
              />
            ))
          : null}
      </fieldset>
      <HostLines
        entries={draft.network.allow.length > 0 ? draft.network.allow : ['']}
        label={t('editor.allowLabel')}
        hint={t('editor.allowHint')}
        onChange={(allow) => patch({ network: { ...draft.network, allow } })}
        serverErrors={serverLines?.allow}
        validateEntry={undefined}
        ariaLabel={t('editor.allowLabel')}
      />
      <HostLines
        entries={draft.network.deny.length > 0 ? draft.network.deny : ['']}
        label={t('editor.denyLabel')}
        hint={t('editor.denyHint')}
        onChange={(deny) => patch({ network: { ...draft.network, deny } })}
        serverErrors={serverLines?.deny}
      />
      <HostLines
        entries={
          draft.network.hostServices.length > 0
            ? draft.network.hostServices
            : ['']
        }
        label={t('editor.servicesLabel')}
        hint={t('editor.servicesHint')}
        placeholder="localhost:1234"
        validateEntry={serviceRule}
        onChange={(hostServices) =>
          patch({ network: { ...draft.network, hostServices } })
        }
        serverErrors={serverLines?.services}
      />
    </div>
  )
}

// --- Переменные окружения ---

export interface EnvTabProps extends TabProps {
  /** Ошибки сохранения по именам переменных: env.<имя> → код */
  serverEnv?: Map<string, string>
}

export function EnvTab({ draft, patch, serverEnv }: EnvTabProps) {
  const { t, i18n } = useTranslation('images')
  const names = Object.keys(draft.env)

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <p className="sbx-muted m-0 text-md">{t('editor.envHint')}</p>
      <div className="flex flex-col gap-2">
        {names.map((name) => {
          const badName = !isValidEnvName(name)
          const server = serverEnv?.get(name)
          return (
            <div key={name} className="flex items-start gap-2">
              <Field
                label={
                  <span className="sr-only">{t('editor.envNameLabel')}</span>
                }
                error={
                  badName
                    ? t('editor.envNameInvalid', { name })
                    : server
                      ? issueText(i18n, { code: server, params: { name } }, [
                          'images',
                          'network',
                        ])
                      : undefined
                }
                className="w-56 flex-none"
              >
                <Input
                  mono
                  value={name}
                  aria-invalid={badName ? true : undefined}
                  onChange={(event) => {
                    const next = event.target.value
                    const env: Record<string, string> = {}
                    for (const [key, value] of Object.entries(draft.env)) {
                      env[key === name ? next : key] = value
                    }
                    patch({ env })
                  }}
                />
              </Field>
              <Field
                label={
                  <span className="sr-only">{t('editor.envValueLabel')}</span>
                }
                className="flex-1"
              >
                <Input
                  mono
                  value={draft.env[name] ?? ''}
                  onChange={(event) =>
                    patch({ env: { ...draft.env, [name]: event.target.value } })
                  }
                />
              </Field>
              <Button
                variant="ghost"
                size="sm"
                className="mt-1"
                onClick={() => {
                  const env: Record<string, string> = { ...draft.env }
                  delete env[name]
                  patch({ env })
                }}
              >
                <X aria-hidden />
                <span className="sr-only">
                  {t('editor.envRemove', { name })}
                </span>
              </Button>
            </div>
          )
        })}
      </div>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => patch({ env: { ...draft.env, '': '' } })}
        >
          <Plus aria-hidden />
          {t('editor.envAdd')}
        </Button>
      </div>
    </div>
  )
}

/** Есть ли ошибки в списках хостов образа (для блокировки сохранения) */
export function networkListsHaveErrors(draft: ImageDocument): boolean {
  return (
    collectHostIssues(draft.network.allow).hasErrors ||
    collectHostIssues(draft.network.deny).hasErrors ||
    draft.network.hostServices.some(
      (service) => checkHostService(service) !== null,
    )
  )
}
