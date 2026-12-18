// Мастер создания песочницы (SC-07, T-2.5.3, T-2.5.4, T-2.5.9, FR-SBX-02,
// FR-SBX-03, FR-SBX-04, FR-GEN-08): источник из шаблонов sbx (образы без
// шаблона выключены с подсказкой), имя с мгновенной проверкой правил и
// занятости, основная и дополнительные папки с браузером каталогов ядра и
// предупреждениями о сетевых и облачных папках, ресурсы, переменные, порты,
// агент, провайдер и режим. Создание — операция `sandbox.create`; по её
// завершении открывается карточка песочницы. В демо кнопка выключена.

import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, applyOperation, type Operation } from '@/shared/api'
import type { ErrorBody, SkillsMode } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import {
  imageListInfoKey,
  loadImageListInfo,
} from '@/features/images/image-list-info'
import { useTemplates } from '@/features/distribution/use-distribution'
import { FolderPicker } from '@/features/onboarding/FolderPicker'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { messageText } from '@/features/shell/message-text'
import { ErrorCard, LoadingState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { StatusChip } from '@/features/operations/status'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { sandboxErrorBody, unknownOperationError } from './error-body'
import {
  buildSandboxCreateRequest,
  buildWorkspaceSpec,
  folderWarnings,
  parseCpus,
  parseMemory,
  parsePort,
  portPublishSpec,
  validateSandboxName,
  type FolderWarningKind,
} from './model'
import { useSandboxes } from './use-sandboxes'
import { useSandboxOperation } from './use-sandboxes-actions'

interface AdditionalFolderRow {
  id: number
  path: string
  target: string
  readOnly: boolean
}

interface EnvRow {
  id: number
  key: string
  value: string
}

interface PortRow {
  id: number
  sandboxPort: string
  hostPort: string
}

interface FolderWarningItem {
  id: string
  kind: FolderWarningKind
  path: string
}

type PickerTarget = { kind: 'primary' } | { kind: 'additional'; id: number }

function translateNameReason(
  error: ErrorBody,
  translate: (key: string) => string,
): ErrorBody {
  if (error.code !== 'sandbox.name_invalid') return error
  const reason =
    typeof error.params?.reason === 'string' ? error.params.reason : ''
  if (
    reason === 'length' ||
    reason === 'characters' ||
    reason === 'part' ||
    reason === 'reserved'
  ) {
    return {
      ...error,
      params: {
        ...error.params,
        reason: translate(`wizard.name.reason.${reason}`),
      },
    }
  }
  return error
}

export function SandboxWizard() {
  const { t, i18n } = useTranslation('sandboxes')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const environment = useEnvironment()
  const demo = useSystemStatus().data?.demo === true
  const sandboxes = useSandboxes()
  const templatesQuery = useTemplates(environment.kind === 'ok')
  const imagesQuery = useQuery({
    queryKey: imageListInfoKey,
    queryFn: loadImageListInfo,
    enabled: environment.kind === 'ok',
    staleTime: 5_000,
  })

  const nextRowId = useRef(1)
  const createRowId = () => {
    const id = nextRowId.current
    nextRowId.current += 1
    return id
  }

  const [source, setSource] = useState('')
  const [name, setName] = useState('')
  const [primaryPath, setPrimaryPath] = useState('')
  const [noFolder, setNoFolder] = useState(false)
  const [additionalFolders, setAdditionalFolders] = useState<
    AdditionalFolderRow[]
  >([])
  const [picker, setPicker] = useState<PickerTarget | null>(null)
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set())
  const [cpus, setCpus] = useState('')
  const [memory, setMemory] = useState('')
  const [envRows, setEnvRows] = useState<EnvRow[]>([])
  const [portRows, setPortRows] = useState<PortRow[]>([])
  const [agent, setAgent] = useState('shell')
  const [skills, setSkills] = useState<SkillsMode | null>(null)

  const [submitting, setSubmitting] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const createdNameRef = useRef('')

  const tracked = useSandboxOperation(operation, (done) => {
    if (done.status !== 'succeeded') return
    const targetName =
      done.object && done.object !== '' ? done.object : createdNameRef.current
    if (targetName !== '') {
      void navigate({
        to: '/sandboxes/$name',
        params: { name: targetName },
      })
    }
  })

  const templates = useMemo(
    () => templatesQuery.data ?? [],
    [templatesQuery.data],
  )
  const defaultSource =
    templates.find((template) => template.images.length > 0)?.reference ??
    templates[0]?.reference ??
    ''
  const effectiveSource = templates.some(
    (template) => template.reference === source,
  )
    ? source
    : defaultSource
  const selectedTemplate =
    templates.find((template) => template.reference === effectiveSource) ?? null
  const imagesWithoutTemplate = useMemo(
    () =>
      (imagesQuery.data ?? []).filter(
        (row) => row.templateKnown && row.template === null,
      ),
    [imagesQuery.data],
  )

  const trimmedName = name.trim()
  const nameReason =
    trimmedName === '' ? null : validateSandboxName(trimmedName)
  const nameTaken =
    trimmedName !== '' &&
    (sandboxes.data ?? []).some((sandbox) => sandbox.name === trimmedName)
  const nameError =
    trimmedName === ''
      ? t('wizard.name.required')
      : nameReason !== null
        ? t(`wizard.name.reason.${nameReason}`)
        : nameTaken
          ? t('wizard.name.taken', { name: trimmedName })
          : null

  const sourceError =
    templatesQuery.isSuccess && templates.length === 0
      ? t('wizard.source.none')
      : templatesQuery.isSuccess &&
          templates.length > 0 &&
          effectiveSource === ''
        ? t('wizard.source.required')
        : null

  const cpusTrimmed = cpus.trim()
  const cpusValue = cpusTrimmed === '' ? null : parseCpus(cpusTrimmed)
  const cpusError =
    cpusTrimmed !== '' && cpusValue === null
      ? t('wizard.resources.cpusInvalid')
      : null

  const memoryParsed = parseMemory(memory)
  const memoryValue = memory.trim() === '' ? null : memory.trim()
  const memoryError = memoryParsed.ok
    ? null
    : memoryParsed.problem === 'minimum'
      ? t('wizard.resources.memoryMin')
      : t('wizard.resources.memoryInvalid')

  const workspaces = useMemo(() => {
    const list: string[] = []
    if (!noFolder && primaryPath.trim() !== '') list.push(primaryPath.trim())
    for (const row of additionalFolders) {
      if (row.path.trim() === '') continue
      list.push(buildWorkspaceSpec(row.path, row.target, row.readOnly))
    }
    return list
  }, [noFolder, primaryPath, additionalFolders])

  const warnings = useMemo<FolderWarningItem[]>(() => {
    const items: FolderWarningItem[] = []
    const add = (rowId: string, path: string) => {
      const trimmed = path.trim()
      if (trimmed === '') return
      for (const kind of folderWarnings(trimmed)) {
        items.push({
          id: `${rowId}:${kind}:${trimmed}`,
          kind,
          path: trimmed,
        })
      }
    }
    if (!noFolder) add('primary', primaryPath)
    for (const row of additionalFolders) {
      add(`additional:${row.id}`, row.path)
    }
    return items
  }, [noFolder, primaryPath, additionalFolders])
  const pendingWarnings = warnings.filter(
    (warning) => !acknowledged.has(warning.id),
  )

  const envComputed = useMemo(() => {
    const env: Record<string, string> = {}
    const errors = new Map<number, string>()
    for (const row of envRows) {
      const key = row.key.trim()
      if (key === '') {
        if (row.value.trim() !== '') {
          errors.set(row.id, t('wizard.env.keyRequired'))
        }
        continue
      }
      if (Object.prototype.hasOwnProperty.call(env, key)) {
        errors.set(row.id, t('wizard.env.duplicate', { key }))
        continue
      }
      env[key] = row.value
    }
    return { env, errors }
  }, [envRows, t])

  const portsComputed = useMemo(() => {
    const publish: string[] = []
    const errors = new Map<number, { sandbox?: string; host?: string }>()
    for (const row of portRows) {
      const sandboxText = row.sandboxPort.trim()
      const hostText = row.hostPort.trim()
      if (sandboxText === '' && hostText === '') continue
      if (sandboxText === '') {
        errors.set(row.id, {
          sandbox: t('wizard.ports.sandboxPortRequired'),
        })
        continue
      }
      const sandboxPort = parsePort(sandboxText)
      if (sandboxPort === null) {
        errors.set(row.id, { sandbox: t('wizard.ports.portInvalid') })
        continue
      }
      if (hostText === '') {
        publish.push(portPublishSpec(sandboxPort))
        continue
      }
      const hostPort = parsePort(hostText)
      if (hostPort === null) {
        errors.set(row.id, { host: t('wizard.ports.portInvalid') })
        continue
      }
      publish.push(portPublishSpec(sandboxPort, hostPort))
    }
    return { publish, errors }
  }, [portRows, t])

  const hasEnvErrors = envComputed.errors.size > 0
  const hasPortErrors = portsComputed.errors.size > 0
  const operationError =
    tracked.error ??
    submitError ??
    (tracked.current?.status === 'failed'
      ? unknownOperationError('sandbox create failed')
      : null)
  const localizedError = operationError
    ? translateNameReason(operationError, (key) => t(key))
    : null

  const canSubmit =
    environment.kind === 'ok' &&
    !demo &&
    templatesQuery.isSuccess &&
    templates.length > 0 &&
    effectiveSource !== '' &&
    nameError === null &&
    cpusError === null &&
    memoryError === null &&
    !hasEnvErrors &&
    !hasPortErrors &&
    pendingWarnings.length === 0 &&
    !submitting &&
    !tracked.active

  const submit = () => {
    if (!canSubmit) return
    setSubmitError(null)
    setOperation(null)
    createdNameRef.current = trimmedName
    const request = buildSandboxCreateRequest({
      name: trimmedName,
      template: effectiveSource === '' ? null : effectiveSource,
      agent,
      workspaces,
      env: envComputed.env,
      cpus: cpusValue,
      memory: memoryValue,
      publish: portsComputed.publish,
      skills,
    })
    setSubmitting(true)
    void api
      .createSandbox(request)
      .then((next) => {
        applyOperation(queryClient, next)
        setOperation(next)
      })
      .catch((error: unknown) => {
        setSubmitError(sandboxErrorBody(error))
      })
      .finally(() => {
        setSubmitting(false)
      })
  }

  const acknowledgeWarning = (id: string) => {
    setAcknowledged((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const backLink = (
    <Link
      to="/sandboxes"
      className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
    >
      {t('wizard.back')}
    </Link>
  )

  if (environment.kind === 'loading') {
    return <LoadingState label={t('wizard.title')} />
  }
  if (environment.kind !== 'ok') {
    return (
      <div className="flex flex-col gap-3">
        {backLink}
        <EnvironmentNotice kind={environment.kind} />
      </div>
    )
  }

  const pickerInitialPath =
    picker === null
      ? ''
      : picker.kind === 'primary'
        ? primaryPath
        : (additionalFolders.find((row) => row.id === picker.id)?.path ?? '')

  return (
    <section aria-label={t('wizard.title')} className="flex flex-col gap-4">
      {backLink}
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('wizard.title')}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('wizard.subtitle')}
        </p>
      </div>

      <form
        className="flex max-w-4xl flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.section.source')}
          </h2>
          <Field
            label={t('wizard.source.label')}
            hint={t('wizard.source.hint')}
            error={sourceError ?? undefined}
            className="max-w-xl"
          >
            <Select
              value={effectiveSource}
              disabled={
                demo || templatesQuery.isPending || templates.length === 0
              }
              onChange={(event) => setSource(event.target.value)}
            >
              <option value="" disabled>
                {t('wizard.source.placeholder')}
              </option>
              {templates.map((template) => (
                <option key={template.reference} value={template.reference}>
                  {template.images.length > 0
                    ? t('wizard.source.optionWithImages', {
                        reference: template.reference,
                        images: template.images.join(', '),
                      })
                    : t('wizard.source.optionNoImages', {
                        reference: template.reference,
                      })}
                </option>
              ))}
              {imagesWithoutTemplate.map((image) => (
                <option
                  key={`image:${image.id}`}
                  value={`image:${image.id}`}
                  disabled
                >
                  {t('wizard.source.optionNoTemplate', { image: image.id })}
                </option>
              ))}
            </Select>
          </Field>
          {templatesQuery.isPending ? (
            <p className="sbx-muted m-0 text-sm">
              {t('wizard.source.loading')}
            </p>
          ) : null}
          {templatesQuery.isError ? (
            <div className="flex flex-col items-start gap-2">
              <p className="m-0 text-sm font-medium">
                {t('wizard.source.loadFailed')}
              </p>
              <ErrorCard error={sandboxErrorBody(templatesQuery.error)} />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void templatesQuery.refetch()}
              >
                {t('list.retry')}
              </Button>
            </div>
          ) : null}
          {selectedTemplate ? (
            <p className="sbx-muted m-0 text-sm">
              {selectedTemplate.images.length > 0
                ? t('wizard.source.images', {
                    images: selectedTemplate.images.join(', '),
                  })
                : t('wizard.source.noImages')}
            </p>
          ) : null}
          {imagesWithoutTemplate.length > 0 ? (
            <p className="sbx-muted m-0 text-sm">
              {t('wizard.source.separateHint')}
            </p>
          ) : null}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.section.main')}
          </h2>
          <Field
            label={t('wizard.name.label')}
            hint={t('wizard.name.hint')}
            error={nameError ?? undefined}
            className="max-w-xl"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={name}
              disabled={submitting}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.section.folders')}
          </h2>
          <p className="sbx-muted m-0 max-w-[70ch] text-md">
            {t('wizard.folders.mainHint')}
          </p>
          <Field label={t('wizard.folders.mainLabel')} className="max-w-2xl">
            <div className="flex items-center gap-2">
              <Input
                mono
                autoComplete="off"
                placeholder={t('wizard.folders.pathPlaceholder')}
                value={primaryPath}
                disabled={noFolder || submitting}
                onChange={(event) => setPrimaryPath(event.target.value)}
              />
              <Button
                variant="secondary"
                disabled={noFolder || submitting}
                onClick={() => setPicker({ kind: 'primary' })}
              >
                {t('wizard.folders.choose')}
              </Button>
            </div>
          </Field>
          <Checkbox
            label={t('wizard.folders.noFolder')}
            inputProps={{
              checked: noFolder,
              disabled: submitting,
              onChange: (event) => setNoFolder(event.target.checked),
            }}
          />

          <div className="flex flex-col gap-2">
            <p className="m-0 font-medium">
              {t('wizard.folders.additionalTitle')}
            </p>
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('wizard.folders.additionalHint')}
            </p>
            {additionalFolders.map((row, index) => {
              const number = index + 1
              return (
                <div
                  key={row.id}
                  className="flex flex-wrap items-start gap-3 rounded-sm border border-border p-2"
                >
                  <Field
                    label={t('wizard.folders.pathLabel', { number })}
                    className="min-w-[16rem] flex-1"
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        mono
                        autoComplete="off"
                        placeholder={t(
                          'wizard.folders.additionalPathPlaceholder',
                        )}
                        value={row.path}
                        disabled={submitting}
                        onChange={(event) =>
                          setAdditionalFolders((prev) =>
                            prev.map((item) =>
                              item.id === row.id
                                ? { ...item, path: event.target.value }
                                : item,
                            ),
                          )
                        }
                      />
                      <Button
                        variant="secondary"
                        disabled={submitting}
                        onClick={() =>
                          setPicker({ kind: 'additional', id: row.id })
                        }
                      >
                        {t('wizard.folders.choose')}
                      </Button>
                    </div>
                  </Field>
                  <Field
                    label={t('wizard.folders.targetLabel', { number })}
                    hint={t('wizard.folders.targetHint')}
                    className="min-w-[14rem] flex-1"
                  >
                    <Input
                      mono
                      autoComplete="off"
                      placeholder={t('wizard.folders.targetPlaceholder')}
                      value={row.target}
                      disabled={submitting}
                      onChange={(event) =>
                        setAdditionalFolders((prev) =>
                          prev.map((item) =>
                            item.id === row.id
                              ? { ...item, target: event.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                  </Field>
                  <div className="flex items-center gap-2 pt-5">
                    <Checkbox
                      label={t('wizard.folders.readOnly')}
                      inputProps={{
                        checked: row.readOnly,
                        disabled: submitting,
                        onChange: (event) =>
                          setAdditionalFolders((prev) =>
                            prev.map((item) =>
                              item.id === row.id
                                ? { ...item, readOnly: event.target.checked }
                                : item,
                            ),
                          ),
                      }}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={submitting}
                      onClick={() =>
                        setAdditionalFolders((prev) =>
                          prev.filter((item) => item.id !== row.id),
                        )
                      }
                    >
                      {t('wizard.folders.removeAdditional', { number })}
                    </Button>
                  </div>
                </div>
              )
            })}
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={submitting}
                onClick={() =>
                  setAdditionalFolders((prev) => [
                    ...prev,
                    {
                      id: createRowId(),
                      path: '',
                      target: '',
                      readOnly: false,
                    },
                  ])
                }
              >
                {t('wizard.folders.addAdditional')}
              </Button>
            </div>
          </div>

          {pendingWarnings.map((warning) => (
            <div
              key={warning.id}
              role="alert"
              className="sbx-banner flex max-w-3xl flex-col items-start gap-1"
              data-tone="warning"
            >
              <p className="m-0 font-medium">
                {warning.kind === 'network'
                  ? t('wizard.folders.warningNetworkTitle')
                  : t('wizard.folders.warningCloudTitle')}
              </p>
              <p className="sbx-muted m-0 text-sm">
                {warning.kind === 'network'
                  ? t('wizard.folders.warningNetworkText', {
                      path: warning.path,
                    })
                  : t('wizard.folders.warningCloudText', {
                      path: warning.path,
                    })}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => acknowledgeWarning(warning.id)}
              >
                {t('wizard.folders.warningContinue')}
              </Button>
            </div>
          ))}
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('wizard.folders.fixedNote')}
          </p>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.section.resources')}
          </h2>
          <div className="flex flex-wrap gap-4">
            <Field
              label={t('wizard.resources.cpusLabel')}
              hint={t('wizard.resources.cpusHint')}
              error={cpusError ?? undefined}
              className="max-w-[14rem]"
            >
              <Input
                mono
                inputMode="numeric"
                autoComplete="off"
                value={cpus}
                disabled={submitting}
                onChange={(event) => setCpus(event.target.value)}
              />
            </Field>
            <Field
              label={t('wizard.resources.memoryLabel')}
              hint={t('wizard.resources.memoryHint')}
              error={memoryError ?? undefined}
              className="max-w-[14rem]"
            >
              <Input
                mono
                autoComplete="off"
                value={memory}
                disabled={submitting}
                onChange={(event) => setMemory(event.target.value)}
              />
            </Field>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">{t('wizard.section.env')}</h2>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('wizard.env.hint')}
          </p>
          {envRows.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">{t('wizard.env.empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label={t('wizard.section.env')}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">
                      {t('wizard.env.columnKey')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('wizard.env.columnValue')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('wizard.env.columnActions')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {envRows.map((row, index) => {
                    const number = index + 1
                    const error = envComputed.errors.get(row.id)
                    return (
                      <TableRow key={row.id}>
                        <TableCell>
                          <Input
                            mono
                            autoComplete="off"
                            aria-label={t('wizard.env.keyLabel', { number })}
                            placeholder={t('wizard.env.keyPlaceholder')}
                            value={row.key}
                            disabled={submitting}
                            aria-invalid={error ? true : undefined}
                            onChange={(event) =>
                              setEnvRows((prev) =>
                                prev.map((item) =>
                                  item.id === row.id
                                    ? { ...item, key: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          />
                          {error ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {error}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Input
                            mono
                            autoComplete="off"
                            aria-label={t('wizard.env.valueLabel', { number })}
                            placeholder={t('wizard.env.valuePlaceholder')}
                            value={row.value}
                            disabled={submitting}
                            onChange={(event) =>
                              setEnvRows((prev) =>
                                prev.map((item) =>
                                  item.id === row.id
                                    ? { ...item, value: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={submitting}
                            onClick={() =>
                              setEnvRows((prev) =>
                                prev.filter((item) => item.id !== row.id),
                              )
                            }
                          >
                            {t('wizard.env.remove', { number })}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={() =>
                setEnvRows((prev) => [
                  ...prev,
                  { id: createRowId(), key: '', value: '' },
                ])
              }
            >
              {t('wizard.env.add')}
            </Button>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.section.ports')}
          </h2>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('wizard.ports.hint')}
          </p>
          {portRows.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">{t('wizard.ports.empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label={t('wizard.section.ports')}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">
                      {t('wizard.ports.columnSandboxPort')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('wizard.ports.columnHostPort')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('wizard.ports.columnActions')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {portRows.map((row, index) => {
                    const number = index + 1
                    const error = portsComputed.errors.get(row.id)
                    const sandboxErrorText = error?.sandbox
                    const hostErrorText = error?.host
                    return (
                      <TableRow key={row.id}>
                        <TableCell>
                          <Input
                            mono
                            inputMode="numeric"
                            autoComplete="off"
                            aria-label={t('wizard.ports.sandboxPortLabel', {
                              number,
                            })}
                            value={row.sandboxPort}
                            disabled={submitting}
                            aria-invalid={sandboxErrorText ? true : undefined}
                            onChange={(event) =>
                              setPortRows((prev) =>
                                prev.map((item) =>
                                  item.id === row.id
                                    ? {
                                        ...item,
                                        sandboxPort: event.target.value,
                                      }
                                    : item,
                                ),
                              )
                            }
                          />
                          {sandboxErrorText ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {sandboxErrorText}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Input
                            mono
                            inputMode="numeric"
                            autoComplete="off"
                            aria-label={t('wizard.ports.hostPortLabel', {
                              number,
                            })}
                            value={row.hostPort}
                            disabled={submitting}
                            aria-invalid={hostErrorText ? true : undefined}
                            onChange={(event) =>
                              setPortRows((prev) =>
                                prev.map((item) =>
                                  item.id === row.id
                                    ? { ...item, hostPort: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          />
                          {hostErrorText ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {hostErrorText}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={submitting}
                            onClick={() =>
                              setPortRows((prev) =>
                                prev.filter((item) => item.id !== row.id),
                              )
                            }
                          >
                            {t('wizard.ports.remove', { number })}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={() =>
                setPortRows((prev) => [
                  ...prev,
                  { id: createRowId(), sandboxPort: '', hostPort: '' },
                ])
              }
            >
              {t('wizard.ports.add')}
            </Button>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">
            {t('wizard.section.agentMode')}
          </h2>
          <Field
            label={t('wizard.agent.label')}
            hint={t('wizard.agent.hint')}
            className="max-w-xs"
          >
            <Select
              value={agent}
              disabled={submitting}
              onChange={(event) => setAgent(event.target.value)}
            >
              <option value="shell">{t('wizard.agent.shell')}</option>
              <option value="opencode">{t('wizard.agent.opencode')}</option>
            </Select>
          </Field>
          <Field
            label={t('wizard.skills.label')}
            hint={t('wizard.skills.hint')}
            className="max-w-xs"
          >
            <Select
              value={skills ?? ''}
              disabled={submitting}
              onChange={(event) =>
                setSkills(
                  event.target.value === ''
                    ? null
                    : (event.target.value as SkillsMode),
                )
              }
            >
              <option value="">{t('wizard.skills.default')}</option>
              <option value="off">{t('wizard.skills.off')}</option>
              <option value="readonly">{t('wizard.skills.readonly')}</option>
              <option value="readwrite">{t('wizard.skills.readwrite')}</option>
            </Select>
          </Field>
          <Field
            label={t('wizard.provider.label')}
            hint={t('wizard.provider.hint')}
            className="max-w-xs"
          >
            <Select value="" disabled>
              <option value="">{t('wizard.provider.default')}</option>
            </Select>
          </Field>
          <Field
            label={t('wizard.mode.label')}
            hint={t('wizard.mode.hint')}
            className="max-w-xs"
          >
            <Select value="create" disabled>
              <option value="create">{t('wizard.mode.option')}</option>
            </Select>
          </Field>
        </section>

        {demo ? (
          <p role="status" className="sbx-muted m-0 text-md">
            {t('wizard.demoHint')}
          </p>
        ) : null}

        {tracked.current ? (
          <div
            role="status"
            data-testid="wizard-operation-status"
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            <Link
              to="/operations/$id"
              params={{ id: tracked.current.id }}
              className="underline underline-offset-2 hover:text-fg-muted"
            >
              {messageText(i18n, tracked.current.title)}
            </Link>
            <StatusChip status={tracked.current.status} />
          </div>
        ) : null}

        {localizedError ? (
          <div className="flex flex-col items-start gap-2">
            <p className="m-0 text-md font-medium text-danger">
              {t('wizard.operationFailed')}
            </p>
            <ErrorCard error={localizedError} />
            <div className="flex flex-wrap items-center gap-3">
              {tracked.current ? (
                <Link
                  to="/operations/$id"
                  params={{ id: tracked.current.id }}
                  className="text-sm underline underline-offset-2 hover:text-fg-muted"
                >
                  {t('wizard.openLog')}
                </Link>
              ) : null}
              {!demo ? (
                <Button variant="secondary" size="sm" onClick={submit}>
                  {t('wizard.retry')}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {!canSubmit && !demo && !submitting ? (
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('wizard.fixBeforeCreate')}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            variant="primary"
            disabled={demo || !canSubmit}
            loading={submitting}
          >
            {t('wizard.create')}
          </Button>
          <Button
            variant="secondary"
            disabled={submitting}
            onClick={() => void navigate({ to: '/sandboxes' })}
          >
            {t('wizard.cancel')}
          </Button>
          {submitting ? (
            <span role="status" className="sbx-muted text-sm">
              {t('wizard.creating')}
            </span>
          ) : null}
        </div>
      </form>

      {picker ? (
        <FolderPicker
          key={
            picker.kind === 'primary' ? 'primary' : `additional-${picker.id}`
          }
          open
          initialPath={pickerInitialPath}
          onClose={() => setPicker(null)}
          onChoose={(path) => {
            if (picker.kind === 'primary') {
              setPrimaryPath(path)
            } else {
              setAdditionalFolders((prev) =>
                prev.map((row) =>
                  row.id === picker.id ? { ...row, path } : row,
                ),
              )
            }
            setPicker(null)
          }}
        />
      ) : null}
    </section>
  )
}
