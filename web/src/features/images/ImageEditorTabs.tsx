// Вкладки редактора образа (5.2.5): основное, агент и сервер, инструменты,
// сеть, переменные. Каждый таб получает черновик документа и функцию правки;
// проверка полей — при вводе (FR-IMG-05), тексты ошибок — из словаря.

import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { Checkbox } from '@/shared/ui/checkbox'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'

import type { EnvRow } from '@/features/environment/env-model'
import { listNetworkGroups } from '@/features/network/api'
import { EffectiveHosts } from '@/features/network/EffectiveHosts'
import { HostLines } from '@/features/network/HostLines'
import { checkHostService, type HostRule } from '@/features/network/host-entry'
import type { ImageDocument } from './model'
import { EnvRowsEditor } from './EnvRowsEditor'
import { TextArea } from './TextArea'
import { ToolsEditor } from './ToolsEditor'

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
  /** Поля для перехода к первой ошибке из полосы действий */
  titleInputRef?: React.Ref<HTMLInputElement>
  versionInputRef?: React.Ref<HTMLInputElement>
  providerInputRef?: React.Ref<HTMLInputElement>
}

export function GeneralTab({
  draft,
  patch,
  errors,
  titleInputRef,
  versionInputRef,
  providerInputRef,
}: GeneralTabProps) {
  const { t } = useTranslation('images')
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field
        label={t('editor.titleLabel')}
        hint={t('editor.titleHint')}
        required
        error={errors?.title ?? undefined}
      >
        <Input
          ref={titleInputRef}
          value={draft.title}
          maxLength={120}
          aria-invalid={errors?.title ? true : undefined}
          onChange={(event) => patch({ title: event.target.value })}
        />
      </Field>
      <Field
        label={t('editor.versionLabel')}
        hint={t('editor.versionHint')}
        required
        error={errors?.version ?? undefined}
      >
        <Input
          ref={versionInputRef}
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
        optional
        error={errors?.provider ?? undefined}
      >
        <Input
          ref={providerInputRef}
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
        optional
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
        optional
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

export interface AgentTabProps extends TabProps {
  /** Ошибка порта сервера агента: проверка при вводе и ошибки сохранения */
  errors?: { port?: string | null }
  portInputRef?: React.Ref<HTMLInputElement>
}

export function AgentTab({
  draft,
  patch,
  errors,
  portInputRef,
}: AgentTabProps) {
  const { t } = useTranslation('images')
  const port = String(draft.server.port)
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <Field
        label={t('editor.agentKindLabel')}
        hint={t('editor.agentKindHint')}
        optional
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
          <option value="opencode">{t('editor.agentOpencode')}</option>
          <option value="shell">{t('editor.agentShell')}</option>
        </Select>
      </Field>
      {draft.agent.kind === 'opencode' ? (
        <Field
          label={t('editor.agentReleaseLabel')}
          hint={t('editor.agentReleaseHint')}
          optional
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
        required
        error={errors?.port ?? undefined}
      >
        <Input
          ref={portInputRef}
          mono
          type="number"
          min={1}
          max={65535}
          value={port}
          aria-invalid={errors?.port ? true : undefined}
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

// --- Инструменты: каталог, порядок слоёв, версия и параметры ---

export function ToolsTab({ draft, patch }: TabProps) {
  const { t } = useTranslation('images')
  return (
    <div className="flex max-w-[680px] flex-col gap-3">
      <ToolsEditor
        heading={t('editor.toolsTitle')}
        tools={draft.tools}
        onChange={(tools) => patch({ tools })}
      />
      <p className="sbx-muted m-0 text-md">{t('editor.toolsHint')}</p>
    </div>
  )
}

// --- Сеть: группы, разрешить, запретить, службы хоста ---

export interface NetworkTabProps extends TabProps {
  /** Имя файла образа для списка эффективных хостов (у нового — нет) */
  imageId?: string
  /** Ошибки сохранения по спискам сети: allow/deny/hostServices */
  serverLines?: {
    allow?: Map<number, string>
    deny?: Map<number, string>
    services?: Map<number, string>
  }
  /** Показывать ошибку строки: до ввода/ухода или попытки сохранить — нет */
  showLineError?: (
    list: 'allow' | 'deny' | 'hostServices',
    index: number,
  ) => boolean
  /** Ввод или уход из строки — отметить строку тронутой */
  onLineTouched?: (
    list: 'allow' | 'deny' | 'hostServices',
    index: number,
  ) => void
  allowInputsRef?: React.RefObject<(HTMLInputElement | null)[]>
  denyInputsRef?: React.RefObject<(HTMLInputElement | null)[]>
  serviceInputsRef?: React.RefObject<(HTMLInputElement | null)[]>
}

export function NetworkTab({
  draft,
  patch,
  serverLines,
  imageId,
  showLineError,
  onLineTouched,
  allowInputsRef,
  denyInputsRef,
  serviceInputsRef,
}: NetworkTabProps) {
  const { t } = useTranslation('images')
  const groups = useQuery({
    queryKey: ['library', 'network', 'ids'],
    queryFn: listNetworkGroups,
    staleTime: 5_000,
  })

  const serviceRule = (entry: string): HostRule | null =>
    checkHostService(entry)

  const lineShow = (
    list: 'allow' | 'deny' | 'hostServices',
    index: number,
  ): boolean => showLineError?.(list, index) ?? true

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <p className="sbx-muted m-0 text-sm">{t('editor.networkWhen')}</p>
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
        showError={(index) => lineShow('allow', index)}
        onLineTouched={(index) => onLineTouched?.('allow', index)}
        lineInputsRef={allowInputsRef}
      />
      <HostLines
        entries={draft.network.deny.length > 0 ? draft.network.deny : ['']}
        label={t('editor.denyLabel')}
        hint={t('editor.denyHint')}
        onChange={(deny) => patch({ network: { ...draft.network, deny } })}
        serverErrors={serverLines?.deny}
        showError={(index) => lineShow('deny', index)}
        onLineTouched={(index) => onLineTouched?.('deny', index)}
        lineInputsRef={denyInputsRef}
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
        showError={(index) => lineShow('hostServices', index)}
        onLineTouched={(index) => onLineTouched?.('hostServices', index)}
        lineInputsRef={serviceInputsRef}
      />
      <EffectiveHosts imageId={imageId} />
    </div>
  )
}

// --- Переменные окружения ---
// Полный редактор поля env (FR-ENV-01/02) — таблица, порядок, вставка
// KEY=VALUE; раньше он был и на «Окружении», теперь только здесь (T-3.11.8)

export interface EnvTabProps extends TabProps {
  /** Ошибки сохранения по именам переменных: env.<имя> → код */
  serverEnv?: Map<string, string>
  /** Строки таблицы — состояние редактора образа (переживают уход с вкладки);
   *  null — строки ещё не строились, берутся из поля env */
  rows: EnvRow[] | null
  onRowsChange: (rows: EnvRow[]) => void
  showError?: (index: number) => boolean
  onRowTouched?: (index: number) => void
  rowInputsRef?: React.RefObject<(HTMLInputElement | null)[]>
}

export function EnvTab({
  draft,
  patch,
  serverEnv,
  rows,
  onRowsChange,
  showError,
  onRowTouched,
  rowInputsRef,
}: EnvTabProps) {
  const { t } = useTranslation('images')
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <p className="sbx-muted m-0 text-md">{t('editor.envHint')}</p>
      <EnvRowsEditor
        value={draft.env}
        onChange={(env) => patch({ env })}
        serverEnv={serverEnv}
        rows={rows}
        onRowsChange={onRowsChange}
        showError={showError}
        onRowTouched={onRowTouched}
        rowInputsRef={rowInputsRef}
      />
    </div>
  )
}
