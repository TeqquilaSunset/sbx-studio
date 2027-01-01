// Форма профиля запуска (SC-04, FR-PRF-02, FR-GEN-08): создание и правка
// всех параметров ProfileRequest с подсказками у полей и проверкой на лету.
// С удалением мастера создания песочницы (D-31, T-3.11.7) это единственное
// место создания песочницы, и форма получила его умения: предупреждения о
// сетевых и облачных папках (FR-SBX-04) с продолжением — без них сохранить
// нельзя, и некритичные подсказки о занятости имени и порта хоста другой
// песочницей (блокирует только ядро — `launch.port_busy`).

import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { AlertTriangle } from 'lucide-react'

import { api, queryKeys } from '@/shared/api'
import type {
  ErrorBody,
  OpenClient,
  Profile,
  SandboxMode,
  SkillsMode,
} from '@/shared/api/contracts'
import { useLibraries, useSettings } from '@/shared/api/queries'
import { normalizeImageDocument } from '@/features/images/model'
import { KeyEntryDialog } from '@/features/onboarding/KeyEntryDialog'
import { FolderPicker } from '@/features/onboarding/FolderPicker'
import {
  providerListKey,
  useProviderCards,
} from '@/features/providers/use-providers'
import { useSimpleInterface } from '@/features/shell/interface-mode'
import { useDraftForm } from '@/features/shell/use-draft-form'
import { ErrorCard, LoadingState } from '@/features/shell/states'
import { formatNumber, formatSize } from '@/shared/lib/format'
import { slugFromTitle, uniqueSlug } from '@/shared/lib/slug'
import { useTouchedFields } from '@/shared/lib/use-touched-fields'
import {
  folderWarnings,
  memoryDisplay,
  parseCpus,
  parsePort,
  validateSandboxName,
  type FolderWarningKind,
} from '@/features/sandboxes/model'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { FormActionBar } from '@/shared/ui/form-action-bar'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { profileErrorBody } from './error-body'
import { useLaunch } from './launch-context'
import {
  buildProfileRequest,
  collectEnvRows,
  collectPortRows,
  emptyProfileForm,
  memoryError,
  parseEnvFileText,
  parseProfileValues,
  PROFILE_ID_PATTERN,
  profileToForm,
  validateProfileId,
  type ProfileFormState,
} from './model'
import { NetworkAllowEditor } from './NetworkAllowEditor'
import { summarizeResources, type ResourceWarning } from './resources'
import {
  useCreateProfile,
  useProviders,
  useUpdateProfile,
} from './use-profiles'
import { usePublishedPortOwners } from './use-port-owners'

type PickerTarget = { kind: 'primary' } | { kind: 'additional'; id: number }

/** Предупреждение FR-SBX-04 об одной папке формы */
interface FolderWarningItem {
  id: string
  kind: FolderWarningKind
  path: string
  source: { kind: 'primary' } | { kind: 'additional'; id: number }
}

/** Видимая ошибка формы: куда перейти по клику на счётчик в полосе действий */
type ErrorTarget =
  | {
      key: string
      inExtra: false
      kind: 'id' | 'image' | 'sandboxName' | 'cpus' | 'memory'
    }
  | { key: string; inExtra: false; kind: 'primaryPath' }
  | { key: string; inExtra: false; kind: 'additionalPath'; rowId: number }
  | {
      key: string
      inExtra: true
      kind: 'env' | 'portSandbox' | 'portHost'
      rowId: number
    }
  | { key: string; inExtra: true; kind: 'serverPort' }

const SUPPORTED_OPEN_CLIENTS: readonly OpenClient[] = [
  'browser',
  'terminal',
  'none',
]

/** Клиент после запуска из поддерживаемых; убранные значения — «не открывать» */
function supportedOpenClient(client: OpenClient): OpenClient {
  return SUPPORTED_OPEN_CLIENTS.includes(client) ? client : 'none'
}

export interface ProfileFormProps {
  /** Идентификатор при правке; при создании не задан */
  profileId?: string
  /** Сохранённый профиль для правки */
  initial?: Profile
  /** Предвыбранный образ при создании (переход после сборки образа) */
  initialImage?: string
  /** Основное действие — «Сохранить и запустить» (переход с «Песочниц») */
  launchAfterSave?: boolean
  /** Форма открыта сразу после сохранения нового профиля */
  savedNotice?: boolean
}

export function ProfileForm({
  profileId,
  initial,
  initialImage,
  launchAfterSave = false,
  savedNotice = false,
}: ProfileFormProps) {
  const { t, i18n } = useTranslation('runs')
  const lang = i18n.language
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const launchController = useLaunch()
  const simple = useSimpleInterface()
  const editing = profileId !== undefined && initial !== undefined
  const libraries = useLibraries()
  const providers = useProviders()
  const providerCards = useProviderCards()
  const settings = useSettings()
  const images = useQuery({
    queryKey: ['library', 'images', 'list'],
    queryFn: () => api.listImages(),
    staleTime: 5_000,
  })

  const profiles = useQuery({
    queryKey: queryKeys.profiles,
    queryFn: () => api.listProfiles(),
  })
  const systemResources = useQuery({
    queryKey: ['system', 'resources'],
    queryFn: () => api.systemResources(),
    staleTime: 10_000,
  })
  // Настройки читаются до формы: режим интерфейса решает, какие поля показать
  const catalogReady =
    !libraries.isPending && !images.isPending && !settings.isPending
  // Значения по умолчанию: текущая библиотека; образ — только предвыбранный
  const defaultLibrary =
    libraries.data?.find((library) => library.isCurrent)?.id ??
    libraries.data?.[0]?.id ??
    ''
  const presetImage =
    initialImage !== undefined && initialImage !== '' ? initialImage : ''
  const takenIds = useMemo(
    () => (profiles.data?.profiles ?? []).map((view) => view.profile.id),
    [profiles.data],
  )
  // В режиме сотрудника профиль создаётся по готовому образу: название и
  // идентификатор берутся из образа, поля скрыты от сотрудника
  const initialForm = useMemo(() => {
    const base = emptyProfileForm(defaultLibrary, presetImage)
    if (simple && !editing && presetImage !== '') {
      const title =
        images.data?.find((image) => image.id === presetImage)?.title ||
        presetImage
      base.title = title
      base.id = uniqueSlug(slugFromTitle(presetImage), takenIds)
    }
    return base
  }, [defaultLibrary, presetImage, simple, editing, images.data, takenIds])
  const savedForm = useMemo(() => {
    if (!editing || !initial) return null
    const saved = profileToForm(initial)
    return { ...saved, openClient: supportedOpenClient(saved.openClient) }
  }, [editing, initial])
  const draft = useDraftForm<ProfileFormState>({
    formKey: 'profile',
    draftKey: editing && initial ? initial.id : 'new',
    saved: savedForm,
    initial: initialForm,
    ready: catalogReady,
  })
  const setDraft = draft.set
  const [picker, setPicker] = useState<PickerTarget | null>(null)
  const [envImportOpen, setEnvImportOpen] = useState(false)
  const [envImportFileName, setEnvImportFileName] = useState('')
  const [envImportText, setEnvImportText] = useState('')
  const [envImportError, setEnvImportError] = useState<string | null>(null)
  const [keyDialogOpen, setKeyDialogOpen] = useState(false)
  const [submittingMode, setSubmittingMode] = useState<
    'save' | 'launch' | null
  >(null)
  const submitting = submittingMode !== null
  const [saved, setSaved] = useState(savedNotice)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set())
  const [idTouched, setIdTouched] = useState(false)
  const [imageConflictResolved, setImageConflictResolved] = useState(false)
  const fields = useTouchedFields()
  const idInputRef = useRef<HTMLInputElement>(null)
  const imageSelectRef = useRef<HTMLSelectElement>(null)
  const sandboxNameRef = useRef<HTMLInputElement>(null)
  const primaryPathRef = useRef<HTMLInputElement>(null)
  const additionalPathRefs = useRef(new Map<number, HTMLInputElement>())
  const cpusRef = useRef<HTMLInputElement>(null)
  const memoryRef = useRef<HTMLInputElement>(null)
  const envKeyRefs = useRef(new Map<number, HTMLInputElement>())
  const portSandboxRefs = useRef(new Map<number, HTMLInputElement>())
  const portHostRefs = useRef(new Map<number, HTMLInputElement>())
  const serverPortRef = useRef<HTMLInputElement>(null)
  const extraDetailsRef = useRef<HTMLDetailsElement>(null)
  const autoTitleRef = useRef<string | null>(null)
  const sandboxes = useSandboxes()
  const portOwners = usePublishedPortOwners()
  const nextRowId = useRef(100)
  const createRowId = () => {
    const id = nextRowId.current
    nextRowId.current += 1
    return id
  }

  const form = draft.value
  const envImportRows = useMemo(
    () => parseEnvFileText(envImportText),
    [envImportText],
  )
  const closeEnvImport = () => {
    setEnvImportOpen(false)
    setEnvImportFileName('')
    setEnvImportText('')
    setEnvImportError(null)
  }
  const applyEnvImport = () => {
    if (envImportRows.length === 0) return
    setForm((previous) => {
      if (previous === null) return previous
      const rows = previous.envRows.map((row) => ({ ...row }))
      for (const item of envImportRows) {
        const index = rows.findIndex((row) => row.key.trim() === item.key)
        const row = index === -1 ? undefined : rows[index]
        if (row !== undefined) {
          rows[index] = { ...row, key: item.key, value: item.value }
        } else {
          rows.push({ id: createRowId(), key: item.key, value: item.value })
        }
      }
      return { ...previous, envRows: rows }
    })
    closeEnvImport()
  }
  const patch = (changes: Partial<ProfileFormState>) => {
    setDraft(changes)
  }
  const setForm = (
    updater: (previous: ProfileFormState | null) => ProfileFormState | null,
  ) => {
    setDraft((previous) => updater(previous) ?? previous)
  }

  // Автозаполнение идентификатора при создании: пока его не правили вручную.
  // В режиме сотрудника идентификатор складывается из образа, в полном — из названия.
  useEffect(() => {
    if (editing || idTouched) return
    const source = simple ? form.image.trim() : form.title.trim()
    const nextId =
      source === '' ? '' : uniqueSlug(slugFromTitle(source), takenIds)
    if (form.id !== nextId) {
      setDraft({ id: nextId })
    }
  }, [
    editing,
    idTouched,
    simple,
    form.id,
    form.title,
    form.image,
    setDraft,
    takenIds,
  ])

  // В режиме сотрудника название скрыто и берётся из образа; пока название
  // не заполнено (или было подставлено автоматически) — следует за образом
  useEffect(() => {
    if (!simple || editing) return
    const image = form.image.trim()
    if (image === '') return
    const nextTitle =
      images.data?.find((item) => item.id === image)?.title || image
    if (form.title.trim() !== '' && form.title !== autoTitleRef.current) {
      return
    }
    if (form.title === nextTitle) return
    autoTitleRef.current = nextTitle
    setDraft({ title: nextTitle })
  }, [simple, editing, form.image, form.title, images.data, setDraft])

  // Черновик без образа не спорит с образом из ссылки: он применяется сразу
  useEffect(() => {
    if (editing || presetImage === '' || !catalogReady) return
    if (draft.value.image !== '') return
    const sandboxName =
      draft.value.sandboxName === '' ||
      draft.value.sandboxName === draft.value.image
        ? presetImage
        : draft.value.sandboxName
    setDraft({ image: presetImage, sandboxName })
  }, [
    catalogReady,
    draft.value.image,
    draft.value.sandboxName,
    editing,
    presetImage,
    setDraft,
  ])

  const changeTitle = (next: string) => {
    if (editing || idTouched) {
      patch({ title: next })
      return
    }
    const trimmed = next.trim()
    patch({
      title: next,
      id: trimmed === '' ? '' : uniqueSlug(slugFromTitle(trimmed), takenIds),
    })
  }

  const changeId = (next: string) => {
    fields.touch('id')
    setIdTouched(true)
    patch({ id: next })
  }

  const imageId = form.image
  const imageDocument = useQuery({
    queryKey: ['library', 'images', imageId, 'document'],
    queryFn: async () => {
      const envelope = await api.readImage(imageId)
      return normalizeImageDocument(envelope.document)
    },
    enabled: imageId !== '',
    staleTime: 5_000,
  })

  const createProfile = useCreateProfile()
  const updateProfile = useUpdateProfile()

  const libraryOptions = libraries.data ?? []
  const imageOptions = images.data ?? []
  const providerOptions = [...(providers.data ?? [])]
  if (form.provider && !providerOptions.includes(form.provider)) {
    providerOptions.push(form.provider)
  }

  // «Дополнительно» раскрыто, если в нём что-то задано, кроме значений
  // по умолчанию; пользователь может свернуть его сам
  const openClient = supportedOpenClient(form.openClient)
  const extraHasValues =
    form.envRows.length > 0 ||
    form.portRows.length > 0 ||
    openClient !== 'browser' ||
    !form.buildIfMissing ||
    !form.workspaceLink ||
    form.serverPort.trim() !== ''

  if (!catalogReady) {
    return <LoadingState label={t('form.loading')} />
  }

  // Предупреждения FR-SBX-04 по каждой папке формы; пока предупреждение не
  // признано («Продолжить»), сохранение недоступно
  const folderWarningItems: FolderWarningItem[] = []
  const addFolderWarnings = (
    source: FolderWarningItem['source'],
    rowId: string,
    path: string,
  ) => {
    const trimmed = path.trim()
    if (trimmed === '') return
    for (const kind of folderWarnings(trimmed)) {
      folderWarningItems.push({
        id: `${rowId}:${kind}:${trimmed}`,
        kind,
        path: trimmed,
        source,
      })
    }
  }
  addFolderWarnings({ kind: 'primary' }, 'primary', form.primaryPath)
  // Дополнительные папки в режиме сотрудника скрыты: их предупреждения не
  // показываются и не блокируют сохранение (значения сохраняются как есть)
  if (!simple) {
    for (const row of form.additional) {
      addFolderWarnings(
        { kind: 'additional', id: row.id },
        `additional:${row.id}`,
        row.path,
      )
    }
  }

  const changeImage = (next: string) => {
    fields.touch('image')
    setImageConflictResolved(true)
    setForm((previous) => {
      if (previous === null) return previous
      const sandboxName =
        previous.sandboxName === '' || previous.sandboxName === previous.image
          ? next
          : previous.sandboxName
      return { ...previous, image: next, sandboxName }
    })
  }

  const idProblem = editing ? null : validateProfileId(form.id.trim())
  const idError =
    idProblem === 'required'
      ? t('form.id.required')
      : idProblem === 'invalid'
        ? t('form.id.invalid')
        : undefined
  const visibleIdError = fields.showError('id') ? idError : undefined
  const imageError =
    form.image.trim() === '' ? t('form.image.required') : undefined
  const visibleImageError = fields.showError('image') ? imageError : undefined
  // Образов в библиотеке нет: в полном интерфейсе образ создают в «Образах»,
  // в упрощённом этот раздел скрыт (FR-APP-08) — остаётся импорт выпуска
  // из хранилища; ссылка ведёт туда, где образ появится
  const imageHint =
    images.data !== undefined && imageOptions.length === 0 ? (
      <>
        {t(simple ? 'form.image.emptySimple' : 'form.image.empty')}{' '}
        <Link
          to={simple ? '/distribution/stores' : '/images'}
          className="underline underline-offset-2"
        >
          {t(simple ? 'form.image.openStores' : 'form.image.createImage')}
        </Link>
      </>
    ) : (
      t('form.image.hint')
    )

  const imageVersionHint = imageDocument.data?.version
    ? t('form.imageVersion.hintWithVersion', {
        version: imageDocument.data.version,
      })
    : t('form.imageVersion.hint')
  const serverPortHint = imageDocument.data?.server.port
    ? t('form.server.portHintWithPort', {
        port: imageDocument.data.server.port,
      })
    : t('form.server.portHint')

  const cpusTrimmed = form.cpus.trim()
  const cpusValue = cpusTrimmed === '' ? null : parseCpus(cpusTrimmed)
  const cpusError =
    cpusTrimmed !== '' && cpusValue === null
      ? t('form.resources.cpusInvalid')
      : undefined
  const visibleCpusError = fields.showError('cpus') ? cpusError : undefined
  const memoryProblem = memoryError(form.memory)
  const memoryErrorText =
    memoryProblem === 'minimum'
      ? t('form.resources.memoryMin')
      : memoryProblem === 'invalid'
        ? t('form.resources.memoryInvalid')
        : undefined
  const visibleMemoryError = fields.showError('memory')
    ? memoryErrorText
    : undefined

  // —— Ресурсы: цепочка значений по умолчанию, плейсхолдеры, предупреждение ——
  const resourceSummary = summarizeResources({
    cpus: form.cpus,
    memory: form.memory,
    image: imageDocument.data?.resources ?? null,
    company: settings.data?.defaultResources ?? null,
    system: systemResources.data,
  })
  const cpuValueText = (value: number) =>
    t('form.resources.cpuPart', { cpus: formatNumber(value, { lang }) })
  const resourceParts = (cpus: number | null, memory: string | null) => {
    const parts: string[] = []
    if (cpus !== null) parts.push(cpuValueText(cpus))
    if (memory !== null && memory !== '') {
      parts.push(memoryDisplay(memory, lang))
    }
    return parts.join(', ')
  }
  const imageResourceText = resourceParts(
    imageDocument.data?.resources?.cpus ?? null,
    imageDocument.data?.resources?.memory ?? null,
  )
  const companyResources = settings.data?.defaultResources ?? null
  const companyResourceText = resourceParts(
    companyResources?.cpus ?? null,
    companyResources?.memory ?? null,
  )
  const systemData = systemResources.data
  const machineText = (() => {
    if (systemData === undefined) return null
    const cpus = cpuValueText(systemData.machine.cpus)
    const memoryBytes = systemData.machine.memoryBytes ?? null
    const machine =
      memoryBytes === null
        ? t('form.resources.machineCpus', { cpus })
        : t('form.resources.machineWithMemory', {
            cpus,
            memory: formatSize(memoryBytes, { lang }),
          })
    const used = systemData.used ?? null
    const usedText =
      used === null
        ? t('form.resources.usedUnknown')
        : t('form.resources.used', {
            values: [
              cpuValueText(used.cpus),
              formatSize(used.memoryBytes, { lang }),
              t('form.resources.sandboxesPart', {
                count: formatNumber(used.sandboxes, { lang }),
              }),
            ].join(', '),
          })
    return `${machine}${usedText}`
  })()
  const resourceWarningText = (warning: ResourceWarning): string => {
    switch (warning.kind) {
      case 'cpusOverMachine':
        return t('form.resources.warning.cpusOverMachine', {
          requested: formatNumber(warning.requested, { lang }),
          machine: formatNumber(warning.machine, { lang }),
        })
      case 'memoryOverMachine':
        return t('form.resources.warning.memoryOverMachine', {
          requested: formatSize(warning.requestedBytes, { lang }),
          machine: formatSize(warning.machineBytes, { lang }),
        })
      case 'cpusWithUsed':
        return t('form.resources.warning.cpusWithUsed', {
          requested: formatNumber(warning.requested, { lang }),
          used: formatNumber(warning.used, { lang }),
          total: formatNumber(warning.total, { lang }),
          machine: formatNumber(warning.machine, { lang }),
        })
      case 'memoryWithUsed':
        return t('form.resources.warning.memoryWithUsed', {
          requested: formatSize(warning.requestedBytes, { lang }),
          used: formatSize(warning.usedBytes, { lang }),
          total: formatSize(warning.totalBytes, { lang }),
          machine: formatSize(warning.machineBytes, { lang }),
        })
    }
  }

  // —— Провайдер и ключ (режим сотрудника) ——
  const effectiveProvider =
    form.provider.trim() || imageDocument.data?.provider || ''
  const providerCard =
    effectiveProvider === ''
      ? null
      : ((providerCards.data ?? []).find(
          (card) => card.name === effectiveProvider,
        ) ?? null)
  const providerNeedsKey =
    providerCard !== null &&
    providerCard.secretEnv !== null &&
    providerCard.secretEnv !== ''
  let keyTone: StatusTone = 'neutral'
  let keyText: string
  let keyAction: 'enter' | 'add' | null = null
  if (effectiveProvider === '') {
    keyText = t('form.key.noProvider')
  } else if (providerCards.isPending) {
    keyText = t('form.key.checking')
  } else if (providerCard === null) {
    keyText = t('form.key.unknown')
  } else if (!providerNeedsKey) {
    keyText = t('form.key.notNeeded')
  } else if (providerCard.keyPresent === true) {
    keyTone = 'success'
    keyText = t('form.key.present')
    keyAction = 'enter'
  } else if (providerCard.keyPresent === false) {
    keyTone = 'warning'
    keyText = t('form.key.absent')
    keyAction = 'add'
  } else {
    keyText = t('form.key.unknown')
    keyAction = 'enter'
  }

  const employeeImage = form.image.trim()
  const employeeImageTitle =
    imageOptions.find((image) => image.id === employeeImage)?.title?.trim() ??
    ''
  const employeeImageLabel =
    employeeImageTitle !== '' && employeeImageTitle !== employeeImage
      ? `${employeeImageTitle} (${employeeImage})`
      : employeeImage
  const showImageChoice = simple && !editing && presetImage === ''

  const envComputed = collectEnvRows(form.envRows)
  const portsComputed = collectPortRows(form.portRows)

  const serverPortTrimmed = form.serverPort.trim()
  const serverPortValue =
    serverPortTrimmed === '' ? null : parsePort(serverPortTrimmed)
  const serverPortError =
    serverPortTrimmed !== '' && serverPortValue === null
      ? t('form.server.portInvalid')
      : undefined
  const visibleServerPortError = fields.showError('serverPort')
    ? serverPortError
    : undefined

  const pendingWarnings = folderWarningItems.filter(
    (warning) => !acknowledged.has(warning.id),
  )
  const acknowledgeWarning = (id: string) => {
    setAcknowledged((previous) => {
      const next = new Set(previous)
      next.add(id)
      return next
    })
  }

  // Занятость имени и порта хоста — некритичные подсказки: имя песочницы,
  // которую создаст запуск, и порт хоста может совпадать с чужой песочницей
  const sandboxNameTrimmed = form.sandboxName.trim()
  const sandboxNameProblem =
    sandboxNameTrimmed === '' ? null : validateSandboxName(sandboxNameTrimmed)
  const sandboxNameError =
    sandboxNameProblem === null
      ? undefined
      : t(`form.sandboxName.reason.${sandboxNameProblem}`)
  const visibleSandboxNameError = fields.showError('sandboxName')
    ? sandboxNameError
    : undefined
  const ownSandboxName = initial?.sandbox?.name ?? ''
  const sandboxNameTaken =
    sandboxNameTrimmed !== '' &&
    sandboxNameTrimmed !== ownSandboxName &&
    (sandboxes.data ?? []).some(
      (sandbox) => sandbox.name === sandboxNameTrimmed,
    )
  const busyPortHint = (port: number): string | undefined => {
    const owner = portOwners.get(port)
    if (owner === undefined || owner === sandboxNameTrimmed) return undefined
    return t('form.ports.hostBusy', { port, sandbox: owner })
  }
  const serverPortBusyHint =
    serverPortValue === null ? undefined : busyPortHint(serverPortValue)

  // Видимые ошибки в порядке полей формы: счётчик полосы и переход к первой.
  // Скрытые в режиме сотрудника поля в счётчик не попадают.
  const errorTargets: ErrorTarget[] = []
  if (visibleIdError !== undefined && !simple) {
    errorTargets.push({ key: 'id', inExtra: false, kind: 'id' })
  }
  if (visibleImageError !== undefined) {
    errorTargets.push({ key: 'image', inExtra: false, kind: 'image' })
  }
  if (visibleSandboxNameError !== undefined && !simple) {
    errorTargets.push({
      key: 'sandboxName',
      inExtra: false,
      kind: 'sandboxName',
    })
  }
  for (const warning of pendingWarnings) {
    errorTargets.push(
      warning.source.kind === 'primary'
        ? { key: warning.id, inExtra: false, kind: 'primaryPath' }
        : {
            key: warning.id,
            inExtra: false,
            kind: 'additionalPath',
            rowId: warning.source.id,
          },
    )
  }
  if (visibleCpusError !== undefined) {
    errorTargets.push({ key: 'cpus', inExtra: false, kind: 'cpus' })
  }
  if (visibleMemoryError !== undefined) {
    errorTargets.push({ key: 'memory', inExtra: false, kind: 'memory' })
  }
  form.envRows.forEach((row, index) => {
    if (envComputed.issues.has(row.id) && fields.showError(`env.${index}`)) {
      errorTargets.push({
        key: `env.${index}`,
        inExtra: true,
        kind: 'env',
        rowId: row.id,
      })
    }
  })
  form.portRows.forEach((row, index) => {
    const issue = portsComputed.issues.get(row.id)
    if (issue !== undefined && fields.showError(`ports.${index}`)) {
      errorTargets.push({
        key: `ports.${index}`,
        inExtra: true,
        kind: issue.sandbox ? 'portSandbox' : 'portHost',
        rowId: row.id,
      })
    }
  })
  if (visibleServerPortError !== undefined && !simple) {
    errorTargets.push({ key: 'serverPort', inExtra: true, kind: 'serverPort' })
  }
  const errorCount = errorTargets.length
  const focusFirstError = () => {
    const first = errorTargets[0]
    if (first === undefined) return
    const focus = () => {
      switch (first.kind) {
        case 'id':
          idInputRef.current?.focus()
          break
        case 'image':
          imageSelectRef.current?.focus()
          break
        case 'sandboxName':
          sandboxNameRef.current?.focus()
          break
        case 'primaryPath':
          primaryPathRef.current?.focus()
          break
        case 'additionalPath':
          additionalPathRefs.current.get(first.rowId)?.focus()
          break
        case 'cpus':
          cpusRef.current?.focus()
          break
        case 'memory':
          memoryRef.current?.focus()
          break
        case 'env':
          envKeyRefs.current.get(first.rowId)?.focus()
          break
        case 'portSandbox':
          portSandboxRefs.current.get(first.rowId)?.focus()
          break
        case 'portHost':
          portHostRefs.current.get(first.rowId)?.focus()
          break
        case 'serverPort':
          serverPortRef.current?.focus()
          break
      }
    }
    if (first.inExtra) {
      if (extraDetailsRef.current !== null) {
        extraDetailsRef.current.open = true
      }
      window.setTimeout(focus, 0)
    } else {
      focus()
    }
  }

  const hasErrors =
    idError !== undefined ||
    imageError !== undefined ||
    sandboxNameError !== undefined ||
    cpusError !== undefined ||
    memoryErrorText !== undefined ||
    envComputed.issues.size > 0 ||
    portsComputed.issues.size > 0 ||
    serverPortError !== undefined ||
    pendingWarnings.length > 0

  const canSubmit = !submitting && !hasErrors && draft.dirty

  const save = async (intent: 'save' | 'launch') => {
    fields.markSubmitted()
    if (!canSubmit) return
    setSubmitError(null)
    setSaved(false)
    const normalizedForm = { ...form, openClient }
    const values = parseProfileValues(normalizedForm)
    const request = buildProfileRequest(normalizedForm, values)
    setSubmittingMode(intent)
    try {
      const view = editing
        ? await updateProfile.mutateAsync({
            profileId: profileId as string,
            request: { ...request, id: profileId as string },
          })
        : await createProfile.mutateAsync(request)
      draft.markSaved(normalizedForm)
      setSaved(true)
      if (intent === 'launch') {
        void launchController.launch(view.profile)
      }
      // Действие сохранения не уводит со страницы (FR-NAV-05): у нового
      // профиля адрес заменяется на карточку-форму объекта, у существующего
      // форма остаётся на месте и показывает «Сохранено»
      if (!editing) {
        const nextId = view.profile.id || request.id || ''
        if (nextId !== '') {
          void navigate({
            to: '/runs/$id',
            params: { id: nextId },
            replace: true,
            state: (previous) => ({
              ...previous,
              profileSaved: true,
            }),
          })
        }
      }
    } catch (error) {
      setSubmitError(profileErrorBody(error))
    } finally {
      setSubmittingMode(null)
    }
  }

  const submit = () => {
    void save(launchAfterSave ? 'launch' : 'save')
  }
  const saveOnly = () => {
    void save('save')
  }
  const saveAndLaunch = () => {
    void save('launch')
  }

  // Правки профиля с уже созданной песочницей: часть полей фиксируется при
  // создании, остальное применяется при следующем запуске или перезапуске
  const existingSandboxName = editing
    ? initial?.sandbox?.name || initial?.image || initial?.id || ''
    : ''
  const existingSandbox =
    existingSandboxName !== '' &&
    (sandboxes.data ?? []).some(
      (sandbox) => sandbox.name === existingSandboxName,
    )
  const imageConflict =
    !editing &&
    presetImage !== '' &&
    !imageConflictResolved &&
    draft.value.image !== '' &&
    draft.value.image !== presetImage

  const libraryMissing =
    form.library !== '' &&
    !libraryOptions.some((library) => library.id === form.library)
  const imageMissing =
    form.image !== '' && !imageOptions.some((image) => image.id === form.image)

  const pickerInitialPath =
    picker === null
      ? ''
      : picker.kind === 'primary'
        ? form.primaryPath
        : (form.additional.find((row) => row.id === picker.id)?.path ?? '')

  // Место хранения пароля сервера — настройка приложения, общая для всех профилей
  const passwordStore = settings.data?.serverPasswordStore ?? 'keyring'

  const imageField = (
    <Field
      label={t('form.image.label')}
      required
      hint={imageHint}
      error={visibleImageError}
      className="md:col-span-2"
    >
      <Select
        ref={imageSelectRef}
        value={form.image}
        disabled={submitting || images.isPending || imageOptions.length === 0}
        onChange={(event) => changeImage(event.target.value)}
      >
        <option value="" disabled>
          {t('form.image.placeholder')}
        </option>
        {imageOptions.map((image) => (
          <option key={image.id} value={image.id}>
            {t('form.image.option', { title: image.title, id: image.id })}
          </option>
        ))}
        {imageMissing ? <option value={form.image}>{form.image}</option> : null}
      </Select>
    </Field>
  )

  const providerField = (
    <Field
      label={t('form.provider.label')}
      optional
      hint={
        providerOptions.length === 0
          ? t('form.provider.none')
          : t('form.provider.hint')
      }
    >
      <Select
        value={form.provider}
        disabled={
          submitting || providers.isPending || providerOptions.length === 0
        }
        onChange={(event) => patch({ provider: event.target.value })}
      >
        <option value="">{t('form.provider.default')}</option>
        {providerOptions.map((provider) => (
          <option key={provider} value={provider}>
            {provider}
          </option>
        ))}
      </Select>
    </Field>
  )

  const primaryFolderField = (
    <Field
      label={t(
        simple ? 'form.folders.projectLabel' : 'form.folders.primaryLabel',
      )}
      optional
      hint={t(simple ? 'form.folders.projectHint' : 'form.folders.primaryHint')}
      className="max-w-2xl"
    >
      <div className="flex items-center gap-2">
        <Input
          ref={primaryPathRef}
          mono
          autoComplete="off"
          placeholder={t('form.folders.pathPlaceholder')}
          value={form.primaryPath}
          disabled={submitting}
          onChange={(event) => patch({ primaryPath: event.target.value })}
        />
        <Button
          variant="secondary"
          disabled={submitting}
          onClick={() => setPicker({ kind: 'primary' })}
        >
          {t('form.folders.choose')}
        </Button>
      </div>
    </Field>
  )

  const warningsBlock = pendingWarnings.map((warning) => (
    <div
      key={warning.id}
      role="alert"
      className="sbx-banner flex max-w-3xl flex-col items-start gap-1"
      data-tone="warning"
    >
      <p className="m-0 font-medium">
        {warning.kind === 'network'
          ? t('form.folders.warningNetworkTitle')
          : t('form.folders.warningCloudTitle')}
      </p>
      <p className="sbx-muted m-0 text-sm">
        {warning.kind === 'network'
          ? t('form.folders.warningNetworkText', { path: warning.path })
          : t('form.folders.warningCloudText', { path: warning.path })}
      </p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => acknowledgeWarning(warning.id)}
      >
        {t('form.folders.warningContinue')}
      </Button>
    </div>
  ))

  const resourcesSection = (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 text-lg font-medium">{t('form.section.resources')}</h2>
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
        <Field
          label={t('form.resources.cpusLabel')}
          optional
          hint={t('form.resources.cpusHint')}
          error={visibleCpusError}
        >
          <Input
            ref={cpusRef}
            mono
            inputMode="numeric"
            autoComplete="off"
            placeholder={
              resourceSummary.placeholderCpus === null
                ? undefined
                : String(resourceSummary.placeholderCpus)
            }
            value={form.cpus}
            disabled={submitting}
            onChange={(event) => {
              fields.touch('cpus')
              patch({ cpus: event.target.value })
            }}
          />
        </Field>
        <Field
          label={t('form.resources.memoryLabel')}
          optional
          hint={t('form.resources.memoryHint')}
          error={visibleMemoryError}
        >
          <Input
            ref={memoryRef}
            mono
            autoComplete="off"
            placeholder={resourceSummary.placeholderMemory ?? undefined}
            value={form.memory}
            disabled={submitting}
            onChange={(event) => {
              fields.touch('memory')
              patch({ memory: event.target.value })
            }}
          />
        </Field>
      </div>
      {imageResourceText !== '' ? (
        <p
          className="sbx-muted m-0 max-w-[70ch] text-sm"
          data-testid="resources-image-hint"
        >
          {t('form.resources.imageHint', { values: imageResourceText })}
        </p>
      ) : null}
      {companyResourceText !== '' ? (
        <p
          className="sbx-muted m-0 max-w-[70ch] text-sm"
          data-testid="resources-company-hint"
        >
          {t('form.resources.companyHint', { values: companyResourceText })}
        </p>
      ) : null}
      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('form.resources.defaultHint')}
      </p>
      {machineText !== null ? (
        <p
          className="sbx-muted m-0 max-w-[70ch] text-sm"
          data-testid="resources-machine"
        >
          {machineText}
        </p>
      ) : null}
      {resourceSummary.warnings.length > 0 ? (
        <div
          role="status"
          data-testid="profile-resources-warning"
          className="flex max-w-3xl flex-col gap-1 rounded-sm border border-warning bg-surface-2 p-3 text-sm text-warning"
        >
          <p className="m-0 flex items-center gap-2 font-medium">
            <AlertTriangle size={16} aria-hidden />
            {t('form.resources.warningTitle')}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
            {resourceSummary.warnings.map((warning, index) => (
              <li key={index}>{resourceWarningText(warning)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )

  const networkSection = (
    <NetworkAllowEditor
      hosts={form.extraAllow}
      disabled={submitting}
      onChange={(hosts) => patch({ extraAllow: hosts })}
    />
  )

  const employeeImageSection = showImageChoice ? (
    <section className="flex flex-col gap-3">{imageField}</section>
  ) : null

  const employeeImageLine =
    simple && employeeImage !== '' && !showImageChoice ? (
      <p className="sbx-muted m-0 text-sm" data-testid="profile-employee-image">
        {t('form.employee.image', { image: employeeImageLabel })}
      </p>
    ) : null

  const employeeFolderSection = (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 text-lg font-medium">
        {t('form.section.workspaces')}
      </h2>
      {primaryFolderField}
      {warningsBlock}
    </section>
  )

  const employeeProviderSection = (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 text-lg font-medium">
        {t('form.section.providerKey')}
      </h2>
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
        {providerField}
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t('form.key.label')}</span>
          <div
            className="flex min-h-9 flex-wrap items-center gap-2"
            role="status"
            data-testid="profile-key-state"
          >
            <StatusBadge tone={keyTone} variant="pill">
              {keyText}
            </StatusBadge>
            {keyAction !== null ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={submitting}
                onClick={() => setKeyDialogOpen(true)}
              >
                {keyAction === 'add' ? t('form.key.add') : t('form.key.enter')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  )

  const extraDetails = (
    <details
      ref={extraDetailsRef}
      data-testid="profile-extra"
      open={simple ? true : extraHasValues}
    >
      {!simple ? (
        <summary className="cursor-pointer text-lg font-medium">
          {t('form.extraTitle')}
        </summary>
      ) : null}
      <div className="mt-4 flex flex-col gap-6">
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">{t('form.section.env')}</h2>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('form.env.hint')}
          </p>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('form.env.applyHint')}
          </p>
          {form.envRows.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">{t('form.env.empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label={t('form.section.env')}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t('form.env.columnKey')}</TableHead>
                    <TableHead scope="col">
                      {t('form.env.columnValue')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('form.env.columnActions')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {form.envRows.map((row, index) => {
                    const number = index + 1
                    const issue = envComputed.issues.get(row.id)
                    const errorText =
                      issue === undefined
                        ? undefined
                        : issue.kind === 'required'
                          ? t('form.env.keyRequired')
                          : t('form.env.duplicate', { key: issue.key })
                    const shownError = fields.showError(`env.${index}`)
                      ? errorText
                      : undefined
                    return (
                      <TableRow key={row.id}>
                        <TableCell>
                          <Input
                            ref={(element) => {
                              if (element) {
                                envKeyRefs.current.set(row.id, element)
                              } else {
                                envKeyRefs.current.delete(row.id)
                              }
                            }}
                            mono
                            autoComplete="off"
                            aria-label={t('form.env.keyLabel', { number })}
                            placeholder={t('form.env.keyPlaceholder')}
                            value={row.key}
                            disabled={submitting}
                            aria-invalid={shownError ? true : undefined}
                            onChange={(event) => {
                              fields.touch(`env.${index}`)
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      envRows: previous.envRows.map((item) =>
                                        item.id === row.id
                                          ? {
                                              ...item,
                                              key: event.target.value,
                                            }
                                          : item,
                                      ),
                                    },
                              )
                            }}
                          />
                          {shownError ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {shownError}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Input
                            mono
                            autoComplete="off"
                            aria-label={t('form.env.valueLabel', {
                              number,
                            })}
                            placeholder={t('form.env.valuePlaceholder')}
                            value={row.value}
                            disabled={submitting}
                            onChange={(event) => {
                              fields.touch(`env.${index}`)
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      envRows: previous.envRows.map((item) =>
                                        item.id === row.id
                                          ? {
                                              ...item,
                                              value: event.target.value,
                                            }
                                          : item,
                                      ),
                                    },
                              )
                            }}
                          />
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={submitting}
                            aria-label={t('form.env.remove', { number })}
                            onClick={() =>
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      envRows: previous.envRows.filter(
                                        (item) => item.id !== row.id,
                                      ),
                                    },
                              )
                            }
                          >
                            {t('form.env.remove', { number })}
                          </Button>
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
              disabled={submitting}
              aria-label={t('form.env.add')}
              onClick={() =>
                setForm((previous) =>
                  previous === null
                    ? previous
                    : {
                        ...previous,
                        envRows: [
                          ...previous.envRows,
                          { id: createRowId(), key: '', value: '' },
                        ],
                      },
                )
              }
            >
              {t('form.env.add')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={submitting}
              aria-label={t('form.env.import')}
              onClick={() => {
                setEnvImportOpen(true)
              }}
            >
              {t('form.env.import')}
            </Button>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-lg font-medium">{t('form.section.ports')}</h2>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('form.ports.hint')}
          </p>
          {form.portRows.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">{t('form.ports.empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label={t('form.section.ports')}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">
                      {t('form.ports.columnSandbox')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('form.ports.columnHost')}
                    </TableHead>
                    <TableHead scope="col">
                      {t('form.ports.columnActions')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {form.portRows.map((row, index) => {
                    const number = index + 1
                    const issue = portsComputed.issues.get(row.id)
                    const sandboxError = issue?.sandbox
                      ? issue.sandbox === 'required'
                        ? t('form.ports.sandboxRequired')
                        : t('form.ports.portInvalid')
                      : undefined
                    const hostError = issue?.host
                      ? t('form.ports.portInvalid')
                      : undefined
                    const visible = fields.showError(`ports.${index}`)
                    const shownSandboxError = visible ? sandboxError : undefined
                    const shownHostError = visible ? hostError : undefined
                    // Пустой порт хоста публикуется на порт песочницы
                    const effectiveHost =
                      parsePort(row.hostPort.trim()) ??
                      parsePort(row.sandboxPort.trim())
                    const hostBusyHint =
                      hostError === undefined && effectiveHost !== null
                        ? busyPortHint(effectiveHost)
                        : undefined
                    return (
                      <TableRow key={row.id}>
                        <TableCell>
                          <Input
                            ref={(element) => {
                              if (element) {
                                portSandboxRefs.current.set(row.id, element)
                              } else {
                                portSandboxRefs.current.delete(row.id)
                              }
                            }}
                            mono
                            inputMode="numeric"
                            autoComplete="off"
                            aria-label={t('form.ports.sandboxLabel', {
                              number,
                            })}
                            value={row.sandboxPort}
                            disabled={submitting}
                            aria-invalid={shownSandboxError ? true : undefined}
                            onChange={(event) => {
                              fields.touch(`ports.${index}`)
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      portRows: previous.portRows.map((item) =>
                                        item.id === row.id
                                          ? {
                                              ...item,
                                              sandboxPort: event.target.value,
                                            }
                                          : item,
                                      ),
                                    },
                              )
                            }}
                          />
                          {shownSandboxError ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {shownSandboxError}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Input
                            ref={(element) => {
                              if (element) {
                                portHostRefs.current.set(row.id, element)
                              } else {
                                portHostRefs.current.delete(row.id)
                              }
                            }}
                            mono
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder={t('form.ports.hostPlaceholder')}
                            aria-label={t('form.ports.hostLabel', {
                              number,
                            })}
                            value={row.hostPort}
                            disabled={submitting}
                            aria-invalid={shownHostError ? true : undefined}
                            onChange={(event) => {
                              fields.touch(`ports.${index}`)
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      portRows: previous.portRows.map((item) =>
                                        item.id === row.id
                                          ? {
                                              ...item,
                                              hostPort: event.target.value,
                                            }
                                          : item,
                                      ),
                                    },
                              )
                            }}
                          />
                          {shownHostError ? (
                            <p
                              role="alert"
                              className="mt-1 mb-0 text-sm text-danger"
                            >
                              {shownHostError}
                            </p>
                          ) : null}
                          {hostBusyHint ? (
                            <p
                              role="status"
                              className="mt-1 mb-0 text-sm text-warning"
                            >
                              {hostBusyHint}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={submitting}
                            aria-label={t('form.ports.remove', { number })}
                            onClick={() =>
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      portRows: previous.portRows.filter(
                                        (item) => item.id !== row.id,
                                      ),
                                    },
                              )
                            }
                          >
                            {t('form.ports.remove', { number })}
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
              aria-label={t('form.ports.add')}
              onClick={() =>
                setForm((previous) =>
                  previous === null
                    ? previous
                    : {
                        ...previous,
                        portRows: [
                          ...previous.portRows,
                          {
                            id: createRowId(),
                            sandboxPort: '',
                            hostPort: '',
                          },
                        ],
                      },
                )
              }
            >
              {t('form.ports.add')}
            </Button>
          </div>
        </section>

        {!simple ? (
          <section className="flex flex-col gap-3">
            <h2 className="m-0 text-lg font-medium">
              {t('form.section.launch')}
            </h2>
            <Field
              label={t('form.launch.openClientLabel')}
              optional
              hint={
                openClient === 'terminal'
                  ? t('form.launch.terminalHint')
                  : t('form.launch.openClientHint')
              }
              className="max-w-xl"
            >
              <Select
                value={openClient}
                disabled={submitting}
                onChange={(event) =>
                  patch({ openClient: event.target.value as OpenClient })
                }
              >
                <option value="browser">{t('form.launch.browser')}</option>
                <option value="terminal">{t('form.launch.terminal')}</option>
                <option value="none">{t('form.launch.none')}</option>
              </Select>
            </Field>
            <div className="flex flex-col gap-1">
              <Checkbox
                label={t('form.launch.buildIfMissing')}
                inputProps={{
                  checked: form.buildIfMissing,
                  disabled: submitting,
                  onChange: (event) =>
                    patch({ buildIfMissing: event.target.checked }),
                }}
              />
              <p className="sbx-muted m-0 max-w-[70ch] text-sm">
                {t('form.launch.buildIfMissingHint')}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <Checkbox
                label={t('form.launch.workspaceLink')}
                inputProps={{
                  checked: form.workspaceLink,
                  disabled: submitting,
                  onChange: (event) =>
                    patch({ workspaceLink: event.target.checked }),
                }}
              />
              <p className="sbx-muted m-0 max-w-[70ch] text-sm">
                {t('form.launch.workspaceLinkHint')}
              </p>
            </div>
          </section>
        ) : null}

        {!simple ? (
          <section className="flex flex-col gap-3">
            <h2 className="m-0 text-lg font-medium">
              {t('form.section.server')}
            </h2>
            <Field
              label={t('form.server.portLabel')}
              optional
              hint={serverPortHint}
              error={visibleServerPortError}
              className="max-w-[14rem]"
            >
              <Input
                ref={serverPortRef}
                mono
                inputMode="numeric"
                autoComplete="off"
                placeholder={
                  imageDocument.data?.server.port != null
                    ? String(imageDocument.data.server.port)
                    : t('form.server.portPlaceholder')
                }
                value={form.serverPort}
                disabled={submitting}
                onChange={(event) => {
                  fields.touch('serverPort')
                  patch({ serverPort: event.target.value })
                }}
              />
            </Field>
            {serverPortBusyHint ? (
              <p
                role="status"
                className="m-0 max-w-[70ch] text-sm text-warning"
              >
                {serverPortBusyHint}
              </p>
            ) : null}
            <div className="flex max-w-[70ch] flex-col gap-2">
              <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
                {t('form.server.passwordHint', {
                  store: t(`form.server.store.${passwordStore}`),
                })}{' '}
                <Link
                  to="/settings"
                  aria-label={t('form.server.passwordSettings')}
                  className="underline underline-offset-2"
                >
                  {t('form.server.passwordSettings')}
                </Link>
              </p>
            </div>
            {passwordStore === 'file' ? (
              <p
                role="alert"
                className="m-0 max-w-[70ch] rounded-sm border border-warning bg-surface-2 p-3 text-sm text-warning"
              >
                {t('form.server.fileWarning')}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    </details>
  )

  return (
    <section
      aria-label={
        editing
          ? t('form.editTitle', { title: initial?.title || initial?.id || '' })
          : t('form.newTitle')
      }
      className="flex min-h-full flex-col gap-6"
    >
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {editing
            ? t('form.editTitle', {
                title: initial?.title || initial?.id || '',
              })
            : t('form.newTitle')}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {simple
            ? t('form.employeeSubtitle')
            : editing
              ? t('form.editSubtitle')
              : t('form.newSubtitle')}
        </p>
        {employeeImageLine}
      </div>

      {existingSandbox ? (
        <div
          role="status"
          data-testid="profile-sandbox-banner"
          className="sbx-banner flex max-w-3xl flex-col gap-1"
          data-tone="warning"
        >
          <p className="m-0 font-medium">
            {t('form.existingSandbox.title', { name: existingSandboxName })}
          </p>
          <p className="sbx-muted m-0 text-sm">
            {t('form.existingSandbox.text', { name: existingSandboxName })}
          </p>
          <p className="sbx-muted m-0 text-sm">
            {t('form.existingSandbox.onRestart')}
          </p>
        </div>
      ) : null}

      {imageConflict ? (
        <div
          role="status"
          data-testid="profile-image-conflict"
          className="sbx-banner flex max-w-3xl flex-col items-start gap-1"
          data-tone="warning"
        >
          <p className="m-0 font-medium">{t('form.image.draftConflict')}</p>
          <p className="sbx-muted m-0 text-sm">
            {t('form.image.draftConflictText', {
              draft: draft.value.image,
              url: presetImage,
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => changeImage(presetImage)}
            >
              {t('form.image.useFromLink', { image: presetImage })}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setImageConflictResolved(true)}
            >
              {t('form.image.keepDraft', { image: draft.value.image })}
            </Button>
          </div>
        </div>
      ) : null}

      <form
        className="flex max-w-4xl flex-1 flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {simple ? (
          <>
            {employeeImageSection}
            {employeeFolderSection}
            {employeeProviderSection}
            {extraDetails}
            {resourcesSection}
            {networkSection}
          </>
        ) : (
          <>
            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('form.section.main')}
              </h2>
              <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
                <Field
                  label={t('form.title.label')}
                  optional
                  hint={t('form.title.hint')}
                >
                  <Input
                    autoComplete="off"
                    value={form.title}
                    disabled={submitting}
                    onChange={(event) => changeTitle(event.target.value)}
                  />
                </Field>
                <Field
                  label={t('form.id.label')}
                  optional
                  hint={editing ? t('form.id.hint') : t('form.id.hintAuto')}
                  error={visibleIdError}
                >
                  <Input
                    ref={idInputRef}
                    mono
                    autoComplete="off"
                    spellCheck={false}
                    pattern={editing ? undefined : PROFILE_ID_PATTERN.source}
                    value={form.id}
                    disabled={editing || submitting}
                    onChange={(event) => changeId(event.target.value)}
                  />
                </Field>
                {imageField}
                <Field
                  label={t('form.imageVersion.label')}
                  optional
                  hint={imageVersionHint}
                >
                  <Input
                    mono
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      imageDocument.data?.version ??
                      t('form.imageVersion.placeholder')
                    }
                    value={form.imageVersion}
                    disabled={submitting}
                    onChange={(event) =>
                      patch({ imageVersion: event.target.value })
                    }
                  />
                </Field>
                <Field
                  label={t('form.library.label')}
                  optional
                  hint={
                    libraryOptions.length === 0
                      ? t('form.library.none')
                      : t('form.library.hint')
                  }
                >
                  <Select
                    value={form.library}
                    disabled={
                      submitting ||
                      libraries.isPending ||
                      libraryOptions.length === 0
                    }
                    onChange={(event) => patch({ library: event.target.value })}
                  >
                    {form.library === '' ? (
                      <option value="">{t('form.library.none')}</option>
                    ) : null}
                    {libraryOptions.map((library) => (
                      <option key={library.id} value={library.id}>
                        {library.name}
                      </option>
                    ))}
                    {libraryMissing ? (
                      <option value={form.library}>{form.library}</option>
                    ) : null}
                  </Select>
                </Field>
                {providerField}
              </div>
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('form.section.sandbox')}
              </h2>
              <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <Field
                    label={t('form.sandboxName.label')}
                    optional
                    hint={t('form.sandboxName.hint')}
                    error={visibleSandboxNameError}
                  >
                    <Input
                      ref={sandboxNameRef}
                      mono
                      autoComplete="off"
                      spellCheck={false}
                      value={form.sandboxName}
                      disabled={submitting}
                      aria-invalid={
                        visibleSandboxNameError === undefined ? undefined : true
                      }
                      onChange={(event) => {
                        fields.touch('sandboxName')
                        patch({ sandboxName: event.target.value })
                      }}
                    />
                  </Field>
                  {sandboxNameTaken && sandboxNameProblem === null ? (
                    <p role="status" className="m-0 text-sm text-warning">
                      {t('form.sandboxName.taken', {
                        name: sandboxNameTrimmed,
                      })}
                    </p>
                  ) : null}
                </div>
                <Field
                  label={t('form.mode.label')}
                  optional
                  hint={t('form.mode.hint')}
                >
                  <Select
                    value={form.mode}
                    disabled={submitting}
                    onChange={(event) =>
                      patch({ mode: event.target.value as SandboxMode })
                    }
                  >
                    <option value="server">{t('modes.server')}</option>
                    <option value="terminal">{t('modes.terminal')}</option>
                    <option value="none">{t('modes.none')}</option>
                  </Select>
                </Field>
                <Field
                  label={t('form.skills.label')}
                  optional
                  hint={t('form.skills.hint')}
                >
                  <Select
                    value={form.skills ?? ''}
                    disabled={submitting}
                    onChange={(event) =>
                      patch({
                        skills:
                          event.target.value === ''
                            ? null
                            : (event.target.value as SkillsMode),
                      })
                    }
                  >
                    <option value="">{t('form.skills.default')}</option>
                    <option value="off">{t('form.skills.off')}</option>
                    <option value="readonly">
                      {t('form.skills.readonly')}
                    </option>
                    <option value="readwrite">
                      {t('form.skills.readwrite')}
                    </option>
                  </Select>
                </Field>
              </div>
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-medium">
                {t('form.section.workspaces')}
              </h2>
              {primaryFolderField}

              <div className="flex flex-col gap-2">
                <p className="m-0 font-medium">
                  {t('form.folders.additionalTitle')}
                </p>
                <p className="sbx-muted m-0 max-w-[70ch] text-sm">
                  {t('form.folders.additionalHint')}
                </p>
                {form.additional.map((row, index) => {
                  const number = index + 1
                  return (
                    <div
                      key={row.id}
                      className="flex flex-wrap items-start gap-3 rounded-sm border border-border p-2"
                    >
                      <Field
                        label={t('form.folders.pathLabel', { number })}
                        optional
                        className="min-w-[16rem] flex-1"
                      >
                        <div className="flex items-center gap-2">
                          <Input
                            ref={(element) => {
                              if (element) {
                                additionalPathRefs.current.set(row.id, element)
                              } else {
                                additionalPathRefs.current.delete(row.id)
                              }
                            }}
                            mono
                            autoComplete="off"
                            placeholder={t('form.folders.pathPlaceholder')}
                            value={row.path}
                            disabled={submitting}
                            onChange={(event) =>
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      additional: previous.additional.map(
                                        (item) =>
                                          item.id === row.id
                                            ? {
                                                ...item,
                                                path: event.target.value,
                                              }
                                            : item,
                                      ),
                                    },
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
                            {t('form.folders.choose')}
                          </Button>
                        </div>
                      </Field>
                      <Field
                        label={t('form.folders.targetLabel', { number })}
                        optional
                        hint={t('form.folders.targetHint')}
                        className="min-w-[14rem] flex-1"
                      >
                        <Input
                          mono
                          autoComplete="off"
                          placeholder={t('form.folders.targetPlaceholder')}
                          value={row.target}
                          disabled={submitting}
                          onChange={(event) =>
                            setForm((previous) =>
                              previous === null
                                ? previous
                                : {
                                    ...previous,
                                    additional: previous.additional.map(
                                      (item) =>
                                        item.id === row.id
                                          ? {
                                              ...item,
                                              target: event.target.value,
                                            }
                                          : item,
                                    ),
                                  },
                            )
                          }
                        />
                      </Field>
                      <div className="flex items-center gap-2 pt-5">
                        <Checkbox
                          label={t('form.folders.readOnly')}
                          inputProps={{
                            checked: row.readOnly,
                            disabled: submitting,
                            onChange: (event) =>
                              setForm((previous) =>
                                previous === null
                                  ? previous
                                  : {
                                      ...previous,
                                      additional: previous.additional.map(
                                        (item) =>
                                          item.id === row.id
                                            ? {
                                                ...item,
                                                readOnly: event.target.checked,
                                              }
                                            : item,
                                      ),
                                    },
                              ),
                          }}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={submitting}
                          onClick={() =>
                            setForm((previous) =>
                              previous === null
                                ? previous
                                : {
                                    ...previous,
                                    additional: previous.additional.filter(
                                      (item) => item.id !== row.id,
                                    ),
                                  },
                            )
                          }
                        >
                          {t('form.folders.remove', { number })}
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
                      setForm((previous) =>
                        previous === null
                          ? previous
                          : {
                              ...previous,
                              additional: [
                                ...previous.additional,
                                {
                                  id: createRowId(),
                                  path: '',
                                  target: '',
                                  readOnly: false,
                                },
                              ],
                            },
                      )
                    }
                  >
                    {t('form.folders.add')}
                  </Button>
                </div>
              </div>

              {warningsBlock}
            </section>

            {resourcesSection}

            {networkSection}

            {extraDetails}
          </>
        )}

        {submitError ? (
          <div className="flex flex-col items-start gap-2">
            <p className="m-0 text-md font-medium text-danger">
              {t('form.saveFailed')}
            </p>
            <ErrorCard error={submitError} />
          </div>
        ) : null}
      </form>

      <FormActionBar
        onBack={() => void navigate({ to: '/runs' })}
        submitLabel={launchAfterSave ? t('form.saveAndLaunch') : t('form.save')}
        onSubmit={submit}
        disabled={!canSubmit}
        loading={
          launchAfterSave
            ? submittingMode === 'launch'
            : submittingMode === 'save'
        }
        saved={saved && !draft.dirty}
        errorCount={errorCount}
        onErrorClick={focusFirstError}
      >
        {launchAfterSave ? (
          <Button
            variant="secondary"
            loading={submittingMode === 'save'}
            disabled={!canSubmit}
            onClick={saveOnly}
          >
            {t('form.save')}
          </Button>
        ) : (
          <Button
            variant="secondary"
            loading={submittingMode === 'launch'}
            disabled={!canSubmit}
            onClick={saveAndLaunch}
          >
            {t('form.saveAndLaunch')}
          </Button>
        )}
      </FormActionBar>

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
              patch({ primaryPath: path })
            } else {
              setForm((previous) =>
                previous === null
                  ? previous
                  : {
                      ...previous,
                      additional: previous.additional.map((item) =>
                        item.id === picker.id ? { ...item, path } : item,
                      ),
                    },
              )
            }
            setPicker(null)
          }}
        />
      ) : null}

      <Dialog
        open={envImportOpen}
        onClose={closeEnvImport}
        title={t('form.env.importTitle')}
        size="md"
        onPrimary={() => {
          if (envImportRows.length > 0) applyEnvImport()
        }}
        footer={
          <>
            <Button variant="secondary" onClick={closeEnvImport}>
              {t('form.env.importCancel')}
            </Button>
            <Button
              variant="primary"
              disabled={envImportRows.length === 0}
              onClick={applyEnvImport}
            >
              {t('form.env.importSubmit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('form.env.importHint')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xs border border-border bg-surface px-2 py-1 text-sm hover:bg-surface-2">
              <span>{t('form.env.importChoose')}</span>
              <input
                type="file"
                accept=".env,.txt,.conf,text/plain"
                aria-label={t('form.env.importChoose')}
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (!file) return
                  setEnvImportError(null)
                  setEnvImportFileName(file.name)
                  void file
                    .text()
                    .then((text) => {
                      setEnvImportText(text)
                    })
                    .catch(() => {
                      setEnvImportError(t('form.env.importReadFailed'))
                    })
                }}
              />
            </label>
            {envImportFileName !== '' ? (
              <span role="status" className="text-sm text-fg-muted">
                {t('form.env.importFileRead', { name: envImportFileName })}
              </span>
            ) : null}
          </div>
          {envImportError ? (
            <p role="alert" className="m-0 text-sm text-danger">
              {envImportError}
            </p>
          ) : null}
          {envImportFileName !== '' && envImportRows.length === 0 ? (
            <p role="status" className="m-0 text-sm text-warning">
              {t('form.env.importEmpty')}
            </p>
          ) : null}
          {envImportRows.length > 0 ? (
            <div className="flex flex-col gap-1">
              <p className="m-0 text-sm font-medium">
                {t('form.env.importPreview', {
                  count: envImportRows.length,
                })}
              </p>
              <p className="sbx-muted m-0 text-sm">
                {t('form.env.importOverwrite')}
              </p>
              <div className="max-h-64 overflow-auto">
                <Table
                  aria-label={t('form.env.importPreview', {
                    count: envImportRows.length,
                  })}
                >
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">
                        {t('form.env.importColumnKey')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('form.env.importColumnValue')}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {envImportRows.map((row, index) => (
                      <TableRow key={`${row.key}:${index}`}>
                        <TableCell className="sbx-mono">{row.key}</TableCell>
                        <TableCell className="sbx-mono break-all">
                          {row.value}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ) : null}
        </div>
      </Dialog>

      {keyDialogOpen ? (
        <KeyEntryDialog
          initialProvider={effectiveProvider}
          onClose={() => setKeyDialogOpen(false)}
          onSaved={() => {
            setKeyDialogOpen(false)
            void queryClient.invalidateQueries({ queryKey: providerListKey })
          }}
        />
      ) : null}
    </section>
  )
}
