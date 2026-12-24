// Редактор образа (T-1.8.3, FR-IMG-03/05/06): форма по вкладкам 5.2.5 и рядом
// исходник YAML (только чтение) — один документ. Внешняя часть читает документ
// запросом, внутренняя форма держит черновик в состоянии (setState только в
// обработчиках); ошибки сохранения — по строкам и полям; проверки — на вкладке
// «Проверки». Внешнее изменение файла при несохранённых правках — баннер
// с различиями (FR-LIB-06).

import { ArrowLeft, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'

import { ApiError } from '@/shared/api'
import type {
  DocumentEnvelope,
  ErrorBody,
  Issue,
  SourceFile,
} from '@/shared/api/contracts'
import { ActionMenu, type ActionMenuItem } from '@/shared/ui/action-menu'
import { DiffDialog } from '@/shared/ui/diff-dialog'
import { Banner, BannerAction } from '@/shared/ui/banner'
import { ErrorState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { FormActionBar } from '@/shared/ui/form-action-bar'
import { Tabs } from '@/shared/ui/tabs'

import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { issueText } from '@/features/network/issue-text'
import { validateEnvRows, type EnvRow } from '@/features/environment/env-model'
import { ExternalChangeBanner } from '@/features/library/ExternalChangeBanner'
import { useExternalChange } from '@/features/library/use-external-change'
import { PublicationsBlock } from '@/features/stores/PublicationsBlock'
import { PublishToStoreDialog } from '@/features/stores/PublishToStoreDialog'
import { publicationKeys } from '@/features/stores/use-stores'
import { useDraftForm } from '@/features/shell/use-draft-form'

import { readImage, readFileSource, saveImage } from './api'
import { ChecksTab } from './ChecksTab'
import { LifecycleTab } from './LifecycleTab'
import { isVolumeIssueKey } from './volumes-model'
import { VolumesTab } from './VolumesTab'
import {
  DeleteImageDialog,
  DuplicateImageDialog,
  RenameImageDialog,
} from './ImageActions'
import {
  AgentTab,
  EnvTab,
  GeneralTab,
  NetworkTab,
  ToolsTab,
} from './ImageEditorTabs'
import {
  bumpImageVersion,
  emptyImageDocument,
  isValidEnvName,
  isValidImageVersion,
  networkListsHaveErrors,
  normalizeImageDocument,
  normalizeImageDocumentForSave,
  toolEntryName,
  type ImageDocument,
  type ImageVersionPart,
} from './model'
import { SourcePanel } from './SourcePanel'
import { useImageBuild } from './use-image-build'
import { useImageState } from './use-image-states'

/** Строки таблицы переменных с загруженной версией, по которой они построены */
interface EnvRowsState {
  key: string
  rows: EnvRow[]
}

export interface ImageEditorProps {
  /** Имя файла образа (images/<имя>.yaml) */
  id: string
  /** Новый образ: документ пуст, сохранение создаёт файл */
  isNew?: boolean
  onBack: () => void
  /** Открыть экран сборки с поданной (или активной) операцией */
  onOpenBuild?: (imageId: string, operationId: string) => void
  /** Образ переименован: редактор открывает новый идентификатор */
  onRenamed?: (newId: string) => void
}

const TABS = [
  'general',
  'agent',
  'tools',
  'network',
  'env',
  'volumes',
  'checks',
] as const

// Вкладка «Шаблон и тар» (T-3.11.10) — только у сохранённого образа:
// у нового ни шаблона в хранилище sbx, ни тара в папке раздачи нет
const SAVED_TABS = [...TABS, 'templateTar'] as const

// Исходник — отдельная вкладка и у нового образа тоже (T-3.12.18)
const ALL_TABS = [...SAVED_TABS, 'source'] as const

type TabId = (typeof ALL_TABS)[number]

function isTabId(value: unknown): value is TabId {
  return (
    typeof value === 'string' && (ALL_TABS as readonly string[]).includes(value)
  )
}

/** Вкладка редактора из адреса (`/images?image=<id>&tab=<id>`) */
function tabFromSearch(search: Record<string, unknown>, isNew: boolean): TabId {
  const value = search.tab
  if (!isTabId(value)) return 'general'
  if (isNew && value === 'templateTar') return 'general'
  return value
}

/** Ошибки сохранения, привязанные к местам формы */
interface ServerIssues {
  fields: Map<string, string>
  env: Map<string, string>
  allow: Map<number, string>
  deny: Map<number, string>
  services: Map<number, string>
  volumes: Issue[]
  rest: ErrorBody | null
}

function mapServerDetails(body: ErrorBody): ServerIssues {
  const fields = new Map<string, string>()
  const env = new Map<string, string>()
  const allow = new Map<number, string>()
  const deny = new Map<number, string>()
  const services = new Map<number, string>()
  const volumes: Issue[] = []
  const details: ErrorBody['details'] = []
  for (const detail of body.details ?? []) {
    const key = detail.key ?? ''
    const listMatch = /^network\.(allow|deny|hostServices)\.(\d+)$/.exec(key)
    const listName = listMatch?.[1]
    const listIndex = listMatch?.[2]
    if (listName !== undefined && listIndex !== undefined) {
      const map =
        listName === 'allow' ? allow : listName === 'deny' ? deny : services
      map.set(Number(listIndex), detail.code)
      continue
    }
    if (isVolumeIssueKey(key)) {
      volumes.push(detail)
      continue
    }
    const envMatch = /^env\.(.+)$/.exec(key)
    const envName = envMatch?.[1]
    if (envName !== undefined) {
      env.set(envName, detail.code)
      continue
    }
    if (key !== '') {
      fields.set(key, detail.code)
      continue
    }
    details.push(detail)
  }
  return {
    fields,
    env,
    allow,
    deny,
    services,
    volumes,
    rest: details.length > 0 ? { ...body, details } : null,
  }
}

/** Загрузка редактора: документ той версии, с которой прочитан исходник */
interface ImageLoad {
  envelope: DocumentEnvelope
  /** Исходник файла; null — прочитать не удалось */
  source: SourceFile | null
}

export function ImageEditor({
  id,
  isNew = false,
  onBack,
  onOpenBuild,
  onRenamed,
}: ImageEditorProps) {
  const { t } = useTranslation('images')
  const query = useQuery({
    // Свой ключ: под `['library', 'images', 'image', id]` лежит сырой
    // DocumentEnvelope (редактор переменных, предпроверка сборки)
    queryKey: ['library', 'images', 'image', id, 'editor'],
    queryFn: async (): Promise<ImageLoad> => {
      const envelope = await readImage(id)
      // Исходник той же версии — база различий при внешнем изменении (FR-LIB-06)
      const source = await readFileSource(`images/${id}.yaml`).catch(() => null)
      return { envelope, source }
    },
    enabled: !isNew,
  })

  if (isNew) {
    return (
      <ImageForm
        id={id}
        isNew
        initial={emptyImageDocument('')}
        initialHash={undefined}
        initialSource={null}
        onBack={onBack}
        onOpenBuild={onOpenBuild}
      />
    )
  }
  if (query.isPending) {
    return (
      <div
        className="sbx-skeleton h-40"
        role="status"
        aria-label={t('editor.loading')}
      />
    )
  }
  if (query.isError) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden />
            {t('editor.back')}
          </Button>
        </div>
        {query.error instanceof ApiError ? (
          <ApiErrorCard
            title={t('editor.loadFailed')}
            error={query.error.body}
            namespaces={['images', 'network']}
          />
        ) : (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        )}
      </div>
    )
  }
  return (
    <ImageForm
      id={id}
      initial={normalizeImageDocument(query.data.envelope.document)}
      initialHash={query.data.envelope.hash}
      initialWarnings={query.data.envelope.warnings ?? []}
      initialSource={query.data.source}
      onBack={onBack}
      onOpenBuild={onOpenBuild}
      onRenamed={onRenamed}
    />
  )
}

interface ImageFormProps {
  id: string
  isNew?: boolean
  initial: ImageDocument
  initialHash?: string
  /** Предупреждения библиотеки из прочитанного конверта */
  initialWarnings?: Issue[]
  /** Исходник версии, из которой загружена форма (для различий) */
  initialSource: SourceFile | null
  onBack: () => void
  onOpenBuild?: (imageId: string, operationId: string) => void
  onRenamed?: (newId: string) => void
}

function ImageForm({
  id,
  isNew = false,
  initial,
  initialHash,
  initialWarnings = [],
  initialSource,
  onBack,
  onOpenBuild,
  onRenamed,
}: ImageFormProps) {
  const { t, i18n } = useTranslation('images')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as Record<string, unknown>

  const draftForm = useDraftForm<ImageDocument>({
    formKey: 'image-edit',
    draftKey: isNew ? 'new' : id,
    saved: isNew ? null : initial,
    initial: isNew ? emptyImageDocument('') : initial,
    ready: true,
  })
  const draft = draftForm.value
  const dirty = draftForm.dirty
  const saving = draftForm.saving
  const [baseHash, setBaseHash] = useState<string | undefined>(initialHash)
  // Хеш только что сохранённой формы: пока родитель не перечитал документ
  // (в его пропсах старый хеш), форма не должна принять его за внешнее
  // изменение. Как только пропс сменился, действует хеш из пропсов.
  const [ownHash, setOwnHash] = useState<{
    from: string | undefined
    to: string
  } | null>(null)
  const [warnings, setWarnings] = useState<Issue[]>(initialWarnings)
  // Исходник версии, из которой загружена форма: база диалога различий
  const [baseText, setBaseText] = useState<string | null>(
    initialSource?.content ?? null,
  )
  const tab = tabFromSearch(search, isNew)
  const setTab = (next: TabId) => {
    const nextSearch: Record<string, unknown> = {
      ...search,
      image: id,
      tab: next,
    }
    // Одноразовый параметр сборки в адресе вкладки не сохраняется
    delete nextSearch.build
    void navigate({
      to: '/images',
      search: nextSearch as { image?: string; build?: string; tab?: string },
      replace: true,
    })
  }
  const [savedNow, setSavedNow] = useState(false)
  // Вкладки, где менялись поля: точка несохранённых изменений у вкладки
  const [touchedTabs, setTouchedTabs] = useState<ReadonlySet<TabId>>(
    () => new Set<TabId>(),
  )
  const [serverIssues, setServerIssues] = useState<ServerIssues | null>(null)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [highlightLine, setHighlightLine] = useState<number | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [actionDialog, setActionDialog] = useState<
    'duplicate' | 'rename' | 'delete' | null
  >(null)
  const [publishOpen, setPublishOpen] = useState(false)
  // Строки таблицы переменных — состояние редактора, а не вкладки: с
  // ошибками в строках (дубликат имён, пустое имя) можно уйти с вкладки и
  // вернуться — строки остаются на месте, а сохранить с ними нельзя, пока
  // ошибки не исправлены (FR-ENV-02). Ключ — загруженная версия: после
  // сохранения, правки исходника или перезагрузки строки строятся заново
  const [envRowsState, setEnvRowsState] = useState<EnvRowsState | null>(null)
  const envRowsKey = baseHash ?? 'new'
  const envRows = envRowsState?.key === envRowsKey ? envRowsState.rows : null
  const envRowsInvalid =
    envRows !== null && validateEnvRows(envRows).errors.length > 0
  const imageState = useImageState(isNew ? undefined : id)
  const build = useImageBuild(id, { onOpenBuild })

  const sourcePath = `images/${id}.yaml`

  // Одноразовый признак `?build=1`: открыть предпроверку и убрать из адреса
  const buildRequested = String(search.build) === '1'
  const buildHandled = useRef(false)
  useEffect(() => {
    if (!buildRequested || buildHandled.current) return
    buildHandled.current = true
    if (!isNew) build.openPreflight()
    const nextSearch: Record<string, unknown> = { ...search, image: id }
    delete nextSearch.build
    void navigate({
      to: '/images',
      search: nextSearch as { image?: string; build?: string; tab?: string },
      replace: true,
    })
  }, [buildRequested, build, isNew, navigate, search, id])

  // FR-LIB-06: файл изменён вне приложения — баннер при несохранённых правках
  const { external, keepMine, reload, markLoaded } = useExternalChange({
    isNew,
    currentHash:
      ownHash !== null && initialHash === ownHash.from
        ? ownHash.to
        : initialHash,
    currentDocument: initial,
    currentSource: initialSource,
    dirty,
    onLoadVersion: (version) => {
      draftForm.markSaved(
        normalizeImageDocument(
          version.document as unknown as Record<string, unknown>,
        ),
      )
      setBaseHash(version.hash)
      setBaseText(version.source?.content ?? null)
      setTouchedTabs(new Set<TabId>())
      setSavedNow(false)
      setServerIssues(null)
    },
  })

  // Текущий файл для диалога различий; ключ и источник — как у SourcePanel
  const currentSource = useQuery({
    queryKey: ['library', 'source', sourcePath],
    queryFn: () => readFileSource(sourcePath),
    enabled: diffOpen,
  })

  const patch = (changes: Partial<ImageDocument>) => {
    setSavedNow(false)
    setTouchedTabs((previous) => {
      if (previous.has(tab)) return previous
      const next = new Set(previous)
      next.add(tab)
      return next
    })
    draftForm.set(changes)
    setServerIssues(null)
    setWarnings([])
  }

  // Исходник сохранён правкой текста: форма показывает сохранённые значения
  const onSourceSaved = async (saved: SourceFile) => {
    try {
      const envelope = await readImage(id)
      setOwnHash({ from: initialHash, to: envelope.hash })
      markLoaded(envelope.hash)
      draftForm.markSaved(normalizeImageDocument(envelope.document))
      setBaseHash(envelope.hash)
      setWarnings(envelope.warnings ?? [])
      setBaseText(saved.content)
      setTouchedTabs(new Set<TabId>())
      setSavedNow(true)
      setServerIssues(null)
      setSaveError(null)
      void queryClient.invalidateQueries({ queryKey: publicationKeys.all })
    } catch {
      // Запросы уже инвалидированы правкой; форма обновится при следующем чтении
    }
  }

  const bumpVersion = (part: ImageVersionPart) => {
    const next = bumpImageVersion(draft.version, part)
    if (next !== null) patch({ version: next })
  }

  const outdatedState = isNew ? null : imageState?.outdated ? imageState : null

  // Проверка при вводе (FR-IMG-05): форматы, дубликаты, недопустимые имена
  const clientErrors = useMemo(() => {
    const title = draft.title.trim() === '' ? t('editor.titleRequired') : null
    const version = isValidImageVersion(draft.version.trim())
      ? null
      : t('editor.versionInvalid')
    const portValid =
      Number.isInteger(draft.server.port) &&
      draft.server.port >= 1 &&
      draft.server.port <= 65535
    const toolNames = draft.tools.map(toolEntryName)
    const duplicateTools = toolNames.some(
      (name, index) => name !== '' && toolNames.indexOf(name) !== index,
    )
    const badEnvNames = Object.keys(draft.env).some(
      (name) => !isValidEnvName(name),
    )
    const lists = networkListsHaveErrors(draft)
    const envInvalid = badEnvNames || envRowsInvalid
    const hasErrors =
      title !== null ||
      version !== null ||
      !portValid ||
      duplicateTools ||
      envInvalid ||
      lists
    const flags = new Map<TabId, boolean>([
      ['general', title !== null || version !== null],
      ['agent', !portValid],
      ['tools', duplicateTools],
      ['network', lists],
      ['env', envInvalid],
      ['volumes', false],
      ['checks', false],
      ['templateTar', false],
    ])
    return { hasErrors, flags, titleError: title, versionError: version }
  }, [draft, envRowsInvalid, t])

  const save = async (): Promise<boolean> => {
    if (saving) return false
    draftForm.setSaving(true)
    setSaveError(null)
    try {
      const saved = await saveImage(
        id,
        normalizeImageDocumentForSave(draft),
        isNew ? undefined : baseHash,
      )
      // Сохранённая версия уже загружена: форма не должна принять её за
      // внешнее изменение, пока перечитывание запроса ещё не закончилось
      setOwnHash({ from: initialHash, to: saved.hash })
      markLoaded(saved.hash)
      let source: SourceFile | null = null
      try {
        source = await readFileSource(sourcePath)
      } catch {
        source = null
      }
      const savedSource =
        source !== null && source.hash === saved.hash ? source : null
      // Результат прежней проверки больше не соответствует документу
      queryClient.removeQueries({
        queryKey: ['library', 'images', id, 'validate'],
      })
      // Ждём перечитывания, не снимая признак правок: иначе форма примет
      // прежний документ родителя за внешнее изменение до нового хеша
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      await queryClient.invalidateQueries({ queryKey: publicationKeys.all })
      setBaseText(savedSource?.content ?? null)
      draftForm.markSaved(normalizeImageDocument(saved.document))
      setBaseHash(saved.hash)
      setWarnings(saved.warnings ?? [])
      setTouchedTabs(new Set<TabId>())
      setSavedNow(true)
      setServerIssues(null)
      return true
    } catch (error) {
      setSavedNow(false)
      setServerIssues(null)
      if (error instanceof ApiError) {
        if (error.body.code === 'library.validation_failed') {
          setServerIssues(mapServerDetails(error.body))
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
      return false
    } finally {
      draftForm.setSaving(false)
    }
  }

  const onBuildClick = async () => {
    if (dirty) {
      const ok = await save()
      if (!ok) return
    }
    build.openPreflight()
  }

  const fieldError = (key: string): string | null => {
    const code = serverIssues?.fields.get(key)
    return code ? issueText(i18n, { code }, ['images', 'network']) : null
  }

  const actionItems: ActionMenuItem[] = [
    {
      id: 'publish',
      label: t('actions.publishToStore.button'),
      onSelect: () => setPublishOpen(true),
    },
    {
      id: 'duplicate',
      label: t('actions.duplicate.menu'),
      onSelect: () => setActionDialog('duplicate'),
    },
    {
      id: 'rename',
      label: t('actions.rename.menu'),
      onSelect: () => setActionDialog('rename'),
    },
    {
      id: 'delete',
      label: t('actions.delete.menu'),
      destructive: true,
      onSelect: () => setActionDialog('delete'),
    },
  ]

  const availableTabs: readonly TabId[] = isNew ? [...TABS, 'source'] : ALL_TABS
  const tabItems = availableTabs.map((tabId) => ({
    id: tabId,
    label: t(`tabs.${tabId}`),
    error:
      (clientErrors.flags.get(tabId) ?? false) ||
      (tabId === 'volumes' && (serverIssues?.volumes.length ?? 0) > 0),
    dirty: dirty && touchedTabs.has(tabId),
  }))

  return (
    <>
      <form
        className="flex min-h-full flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (!clientErrors.hasErrors && !saving) void save()
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
            {isNew ? t('editor.newTitle') : draft.title || id}
          </h1>
          {!isNew ? (
            <ActionMenu
              label={t('editor.actionsAria', { title: draft.title || id })}
              items={actionItems}
            />
          ) : null}
        </div>
        <p className="sbx-mono sbx-muted m-0 text-base">{sourcePath}</p>

        {external ? (
          <ExternalChangeBanner
            file={sourcePath}
            onShowDiff={() => setDiffOpen(true)}
            onReload={reload}
            onKeepMine={keepMine}
          />
        ) : null}
        {outdatedState ? (
          <Banner
            icon={TriangleAlert}
            title={t('editor.outdatedTitle')}
            description={
              outdatedState.changedInputs.length > 0
                ? t('editor.outdatedDescriptionInputs', {
                    inputs: outdatedState.changedInputs.join(', '),
                  })
                : t('editor.outdatedDescription')
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label={t('editor.bumpGroup')}
                  className="flex flex-wrap items-center gap-2"
                >
                  <BannerAction
                    disabled={bumpImageVersion(draft.version, 'patch') === null}
                    onClick={() => bumpVersion('patch')}
                  >
                    {t('editor.bumpPatch')}
                  </BannerAction>
                  <BannerAction
                    disabled={bumpImageVersion(draft.version, 'minor') === null}
                    onClick={() => bumpVersion('minor')}
                  >
                    {t('editor.bumpMinor')}
                  </BannerAction>
                  <BannerAction
                    disabled={bumpImageVersion(draft.version, 'major') === null}
                    onClick={() => bumpVersion('major')}
                  >
                    {t('editor.bumpMajor')}
                  </BannerAction>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => onOpenBuild?.(id, '')}
                >
                  {t('editor.outdatedBuild')}
                </Button>
              </div>
            }
          />
        ) : null}
        {!isNew && imageState?.built === false && outdatedState === null ? (
          <Banner
            title={t('editor.notBuiltTitle')}
            description={t('editor.notBuiltDescription')}
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => build.openPreflight()}
              >
                {t('editor.notBuiltBuild')}
              </Button>
            }
          />
        ) : null}
        {saveError ? (
          <ApiErrorCard
            title={t('editor.saveFailed')}
            error={saveError}
            namespaces={['images', 'network']}
          />
        ) : null}
        {serverIssues?.rest ? (
          <ApiErrorCard
            title={t('editor.saveFailed')}
            error={serverIssues.rest}
            namespaces={['images', 'network']}
          />
        ) : null}
        {build.preflight}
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
                  <span>
                    {issueText(
                      i18n,
                      { code: issue.code, params: issue.params },
                      ['images', 'network', 'common'],
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {clientErrors.hasErrors ? (
          <p role="status" className="m-0 text-md text-warning">
            {t('editor.fixBeforeSave')}
          </p>
        ) : null}
        {!isNew ? <PublicationsBlock imageId={id} /> : null}

        <Tabs
          items={tabItems}
          value={tab}
          onChange={(next) => {
            if (isTabId(next)) setTab(next)
          }}
          ariaLabel={t('tabs.aria')}
        >
          {tab === 'general' ? (
            <GeneralTab
              draft={draft}
              patch={patch}
              errors={{
                title: clientErrors.titleError ?? fieldError('title'),
                version: clientErrors.versionError ?? fieldError('version'),
                provider: fieldError('provider'),
              }}
            />
          ) : null}
          {tab === 'agent' ? <AgentTab draft={draft} patch={patch} /> : null}
          {tab === 'tools' ? <ToolsTab draft={draft} patch={patch} /> : null}
          {tab === 'network' ? (
            <NetworkTab
              draft={draft}
              patch={patch}
              imageId={isNew ? undefined : id}
              serverLines={{
                allow: serverIssues?.allow,
                deny: serverIssues?.deny,
                services: serverIssues?.services,
              }}
            />
          ) : null}
          {tab === 'env' ? (
            // Ключ — загруженная версия: после сохранения или перезагрузки
            // таблица переменных строится заново из документа
            <EnvTab
              key={envRowsKey}
              draft={draft}
              patch={patch}
              serverEnv={serverIssues?.env}
              rows={envRows}
              onRowsChange={(rows) =>
                setEnvRowsState({ key: envRowsKey, rows })
              }
            />
          ) : null}
          {tab === 'volumes' ? (
            <VolumesTab
              draft={draft}
              patch={patch}
              serverIssues={serverIssues?.volumes}
            />
          ) : null}
          {tab === 'checks' ? (
            <ChecksTab
              imageId={id}
              onGoToLine={(line) => {
                setHighlightLine(line)
                setTab('source')
              }}
              onBuild={build.openPreflight}
            />
          ) : null}
          {/* Жизненный цикл образа — только у сохранённого (T-3.11.10) */}
          {!isNew && tab === 'templateTar' ? (
            <LifecycleTab imageId={id} />
          ) : null}
          {tab === 'source' ? (
            <SourcePanel
              path={sourcePath}
              highlightLine={highlightLine}
              title={t('source.title')}
              editable
              onSaved={(saved) => void onSourceSaved(saved)}
              className="flex min-h-80 min-w-0 flex-col gap-2 rounded-sm border border-border bg-surface-2 p-3"
            />
          ) : null}
        </Tabs>

        <DiffDialog
          open={diffOpen}
          onClose={() => setDiffOpen(false)}
          path={sourcePath}
          baseText={baseText}
          currentText={currentSource.data?.content ?? null}
          loading={currentSource.isPending}
          error={currentSource.isError}
          onRetry={() => void currentSource.refetch()}
        />

        <FormActionBar
          onBack={onBack}
          backAria={t('editor.backAria')}
          submitLabel={t('editor.save')}
          onSubmit={() => void save()}
          disabled={!dirty}
          loading={saving}
          saved={savedNow}
          errorCount={clientErrors.hasErrors ? 1 : 0}
          onErrorClick={() => {
            const flags = clientErrors.flags
            const first = ALL_TABS.find((tabId) => flags.get(tabId))
            if (first) setTab(first)
          }}
        >
          <Button
            variant="secondary"
            disabled={build.hidden}
            loading={build.submitting}
            onClick={() => void onBuildClick()}
          >
            {dirty ? t('editor.saveAndBuild') : t('editor.build')}
          </Button>
        </FormActionBar>
      </form>
      {!isNew && actionDialog === 'duplicate' ? (
        <DuplicateImageDialog
          open
          onClose={() => setActionDialog(null)}
          imageId={id}
          initialTitle={draft.title}
        />
      ) : null}
      {!isNew && actionDialog === 'rename' ? (
        <RenameImageDialog
          open
          onClose={() => setActionDialog(null)}
          imageId={id}
          onRenamed={(newId) => {
            setActionDialog(null)
            if (onRenamed) onRenamed(newId)
            else onBack()
          }}
        />
      ) : null}
      {!isNew && actionDialog === 'delete' ? (
        <DeleteImageDialog
          open
          onClose={() => setActionDialog(null)}
          imageId={id}
          state={imageState ?? undefined}
          onDeleted={() => {
            setActionDialog(null)
            onBack()
          }}
        />
      ) : null}
      {!isNew && publishOpen ? (
        <PublishToStoreDialog
          open
          imageId={id}
          imageTitle={draft.title}
          onClose={() => setPublishOpen(false)}
        />
      ) : null}
    </>
  )
}
