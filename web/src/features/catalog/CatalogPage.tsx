// Экран SC-34 «Каталог готовых образов» (T-3.14.5, T-3.14.9, FR-REG-15,
// FR-REG-17): выпуски всех подключённых хранилищ одним списком, поиск,
// сортировка, состояние строки, запуск одной кнопкой, оповещения полосой и
// меню «Ещё» (скачать на машину, запускать из хранилища, настройки запуска,
// удалить с машины). Доверие выпуску подтверждается один раз на хранилище
// за сеанс.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  Download,
  Play,
  RotateCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'

import {
  api,
  applyOperation,
  isActiveOperationStatus,
  toErrorBody,
  unknownOperationError,
} from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  StoreSummary,
  StoreUseResult,
} from '@/shared/api/contracts'
import { useTrackedOperation } from '@/shared/api/queries'
import { CompanyProfileDialog } from '@/features/company/CompanyProfileDialog'
import { useHealth } from '@/features/diagnostics/use-health'
import {
  useTemplates,
  distributionKeys,
} from '@/features/distribution/use-distribution'
import { LoginRequiredPanel } from '@/features/login/LoginRequiredPanel'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { AlertsSection } from '@/features/overview/AlertsSection'
import { KeyNeededPanel } from '@/features/runs/KeyNeededPanel'
import { keyNeededOf } from '@/features/runs/key-needed'
import {
  SwitchReleaseDialog,
  type SwitchReleaseTarget,
} from '@/features/runs/SwitchReleaseDialog'
import { useProfiles } from '@/features/runs/use-profiles'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { EmptyState, LoadingState, WarningList } from '@/features/shell/states'
import { StoreFormDialog } from '@/features/stores/StoreForm'
import { StoreOperationProgress } from '@/features/stores/StoreOperationProgress'
import { StorePasswordDialog } from '@/features/stores/StorePasswordDialog'
import { storeKeys } from '@/features/stores/use-stores'
import { formatDate, formatSize } from '@/shared/lib/format'
import { ActionMenu, type ActionMenuItem } from '@/shared/ui/action-menu'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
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

import {
  buildCatalogRows,
  latestNewerVersion,
  parseCatalogSearch,
  parseCatalogSort,
  parseCatalogSortDir,
  releaseTitle,
  rowMatchesQuery,
  runSettingsTarget,
  sortCatalogRows,
  storeLabel,
  type CatalogReleaseRow,
  type CatalogRowState,
  type CatalogSort,
  type CatalogSortDir,
} from './model'
import { ImportReleaseDialog, UseReleaseDialog } from './ReleaseDialogs'
import { isStoreTrusted, trustStore } from './trust'
import { useStoreCatalogs } from './use-release-catalogs'

const STICKY_ACTIONS = 'sticky right-0 z-10 bg-surface'
const STICKY_ACTIONS_CELL =
  'sticky right-0 z-10 bg-surface focus-within:z-30 group-hover:bg-surface-2'

const ISSUE_NAMESPACES = ['catalog', 'stores', 'network', 'common']

const STATE_TONES: Record<CatalogRowState, StatusTone> = {
  running: 'success',
  newer: 'warning',
  loaded: 'success',
  notLoaded: 'neutral',
}

const STATE_KEYS: Record<CatalogRowState, string> = {
  running: 'state.running',
  newer: 'state.newer',
  loaded: 'state.loaded',
  notLoaded: 'state.notLoaded',
}

type TrustedAction = 'launch' | 'download' | 'use'
type ActiveKind = 'launch' | 'download' | 'remove'

const OPERATION_TITLE_KEYS: Record<ActiveKind, string> = {
  launch: 'operation.launch',
  download: 'operation.download',
  remove: 'operation.remove',
}

const OPERATION_DONE_KEYS: Record<ActiveKind, string> = {
  launch: 'launchDone',
  download: 'download.done',
  remove: 'remove.done',
}

const OPERATION_DONE_HINT_KEYS: Record<ActiveKind, string> = {
  launch: 'launchDoneHint',
  download: 'download.doneHint',
  remove: 'remove.doneHint',
}

function formatDateSafe(iso: string | null, lang: string): string {
  if (iso === null) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDate(date, { lang })
}

export function CatalogPage() {
  const { t, i18n } = useTranslation([
    'catalog',
    'stores',
    'company',
    'common',
    'shell',
  ])
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>
  const { query, sort, dir } = parseCatalogSearch(routeSearch)
  const lang = i18n.language

  const { storesQuery, storeList, catalogQueries, entries } = useStoreCatalogs()
  const health = useHealth()
  const authCheck = health.data?.checks.find((check) => check.id === 'auth')
  const loginExpired = authCheck?.status === 'fail'
  const templatesQuery = useTemplates()
  const sandboxesQuery = useSandboxes()
  const profilesQuery = useProfiles()
  const profiles = useMemo(
    () => profilesQuery.data?.profiles ?? [],
    [profilesQuery.data],
  )
  const imageListQuery = useQuery({
    queryKey: ['library', 'images', 'list'],
    queryFn: () => api.listImages(),
  })

  const catalogImageIds = useMemo(
    () => [...new Set(entries.map((entry) => entry.item.image))],
    [entries],
  )
  const libraryIds = useMemo(() => {
    const present = new Set(
      (imageListQuery.data ?? []).map((image) => image.id),
    )
    return catalogImageIds.filter((id) => present.has(id))
  }, [catalogImageIds, imageListQuery.data])
  const imageDocQueries = useQueries({
    queries: libraryIds.map((id) => ({
      queryKey: ['library', 'images', 'image', id],
      queryFn: () => api.readImage(id),
    })),
  })
  const libraryImages = useMemo(() => {
    const result: { id: string; version: string }[] = []
    libraryIds.forEach((id, index) => {
      const raw = imageDocQueries[index]?.data?.document['version']
      if (typeof raw === 'string' && raw.trim() !== '') {
        result.push({ id, version: raw.trim() })
      }
    })
    return result
  }, [libraryIds, imageDocQueries])

  const rows = useMemo(
    () =>
      buildCatalogRows({
        entries,
        templates: templatesQuery.data ?? [],
        libraryImages,
        profiles,
        sandboxes: sandboxesQuery.data ?? [],
      }),
    [
      entries,
      templatesQuery.data,
      libraryImages,
      profiles,
      sandboxesQuery.data,
    ],
  )
  const visibleRows = useMemo(() => {
    const matched = rows.filter((row) => rowMatchesQuery(row, query))
    return sortCatalogRows(matched, sort, dir, lang)
  }, [rows, query, sort, dir, lang])

  const [storeFormOpen, setStoreFormOpen] = useState(false)
  const [profileTarget, setProfileTarget] = useState<{
    id: string
    title: string
  } | null>(null)
  const [profileNotice, setProfileNotice] = useState<string | null>(null)
  const [trustTarget, setTrustTarget] = useState<{
    row: CatalogReleaseRow
    action: TrustedAction
  } | null>(null)
  const [downloadTarget, setDownloadTarget] =
    useState<CatalogReleaseRow | null>(null)
  const [useTarget, setUseTarget] = useState<CatalogReleaseRow | null>(null)
  const [removeTarget, setRemoveTarget] = useState<CatalogReleaseRow | null>(
    null,
  )
  const [switchTargets, setSwitchTargets] = useState<
    SwitchReleaseTarget[] | null
  >(null)
  const [submitting, setSubmitting] = useState<{
    kind: TrustedAction | 'remove'
    rowKey: string
  } | null>(null)
  const [launchError, setLaunchError] = useState<{
    rowKey: string
    body: ErrorBody
    row: CatalogReleaseRow
  } | null>(null)
  const [keyContext, setKeyContext] = useState<{
    provider: string
    env: string
  } | null>(null)
  const [passwordTarget, setPasswordTarget] = useState<{
    store: StoreSummary
    resume?: () => Promise<unknown> | void
  } | null>(null)
  const [downloadError, setDownloadError] = useState<ErrorBody | null>(null)
  const [useError, setUseError] = useState<ErrorBody | null>(null)
  const [removeError, setRemoveError] = useState<ErrorBody | null>(null)
  const [useResult, setUseResult] = useState<{
    row: CatalogReleaseRow
    result: StoreUseResult
  } | null>(null)
  const [active, setActive] = useState<{
    kind: ActiveKind
    row: CatalogReleaseRow
    operation: Operation
  } | null>(null)

  const tracked = useTrackedOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null
  const operationActive =
    current !== null && isActiveOperationStatus(current.status)
  const busy = submitting !== null || operationActive
  const handledRef = useRef<string | null>(null)

  useEffect(() => {
    if (!current) return
    if (isActiveOperationStatus(current.status)) return
    if (handledRef.current === current.id) return
    handledRef.current = current.id
    void queryClient.invalidateQueries({ queryKey: ['stores'] })
    void queryClient.invalidateQueries({
      queryKey: distributionKeys.templates,
    })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
    void queryClient.invalidateQueries({ queryKey: ['profiles'] })
    void queryClient.invalidateQueries({ queryKey: ['sandboxes'] })
    void queryClient.invalidateQueries({ queryKey: ['alerts'] })
  }, [current, queryClient])

  useEffect(() => {
    document.title = `${t('title')} — ${t('shell:app.title')}`
    return () => {
      document.title = t('shell:app.title')
    }
  }, [t])

  const updateAddress = (next: {
    query: string
    sort: CatalogSort
    dir: CatalogSortDir
  }) => {
    const values: { q?: string; sort?: CatalogSort; dir?: CatalogSortDir } = {}
    if (next.query !== '') values.q = next.query
    if (next.sort !== 'name') values.sort = next.sort
    if (next.dir !== 'asc') values.dir = next.dir
    void navigate({ to: '/catalog', search: values, replace: true })
  }

  const changeQuery = (value: string) => {
    updateAddress({ query: value, sort, dir })
  }
  const changeSort = (value: string) => {
    updateAddress({ query, sort: parseCatalogSort(value), dir })
  }
  const toggleDir = () => {
    updateAddress({
      query,
      sort,
      dir: parseCatalogSortDir(dir === 'asc' ? 'desc' : 'asc'),
    })
  }
  const clearSearch = () => {
    updateAddress({ query: '', sort, dir })
  }

  const refresh = () => {
    void storesQuery.refetch()
    for (const catalog of catalogQueries) void catalog.refetch()
    void templatesQuery.refetch()
    void sandboxesQuery.refetch()
    void profilesQuery.refetch()
    void imageListQuery.refetch()
    void queryClient.invalidateQueries({ queryKey: ['alerts'] })
  }

  const openStorePassword = (
    storeId: string,
    resume?: () => Promise<unknown> | void,
  ) => {
    const store = storeList.find((item) => item.id === storeId)
    if (store) setPasswordTarget({ store, resume })
  }

  // Профиль компании после подключения хранилища: чтение не блокирует
  // сохранение; ошибка остаётся тихой строкой, профиля нет — ничего
  const openCompanyProfile = async (storeId: string, title: string) => {
    try {
      const summary = await api.getCompanyProfile(storeId)
      if (summary.found) {
        setProfileNotice(null)
        setProfileTarget({ id: storeId, title })
      }
    } catch {
      setProfileNotice(t('company:actions.readFailed', { title }))
    }
  }

  const openSettings = (row: CatalogReleaseRow) => {
    const target = runSettingsTarget(profiles, row.item.image, row.item.version)
    if (target.kind === 'edit') {
      void navigate({ to: '/runs/$id', params: { id: target.profileId } })
    } else {
      void navigate({ to: '/runs/new', search: { image: target.image } })
    }
  }

  async function startLaunch(row: CatalogReleaseRow) {
    setLaunchError(null)
    setKeyContext(null)
    setSubmitting({ kind: 'launch', rowKey: row.key })
    try {
      const operation = await api.launchCatalogRelease({
        storeId: row.storeId,
        image: row.item.image,
        version: row.item.version,
      })
      applyOperation(queryClient, operation)
      setActive({ kind: 'launch', row, operation })
    } catch (cause) {
      setLaunchError({ rowKey: row.key, body: toErrorBody(cause), row })
    } finally {
      setSubmitting(null)
    }
  }

  function continueAction(action: TrustedAction, row: CatalogReleaseRow) {
    if (action === 'launch') {
      void startLaunch(row)
      return
    }
    if (action === 'download') {
      setDownloadError(null)
      setDownloadTarget(row)
      return
    }
    setUseError(null)
    setUseTarget(row)
  }

  function beginAction(action: TrustedAction, row: CatalogReleaseRow) {
    if (busy) return
    if (!isStoreTrusted(row.storeId)) {
      setTrustTarget({ row, action })
      return
    }
    continueAction(action, row)
  }

  const confirmTrust = () => {
    if (trustTarget === null) return
    trustStore(trustTarget.row.storeId)
    const { row, action } = trustTarget
    setTrustTarget(null)
    continueAction(action, row)
  }

  const confirmDownload = async () => {
    if (downloadTarget === null || submitting?.kind === 'download') return
    const row = downloadTarget
    setSubmitting({ kind: 'download', rowKey: row.key })
    setDownloadError(null)
    try {
      const operation = await api.fetchFromStore(row.storeId, {
        image: row.item.image,
        version: row.item.version,
      })
      applyOperation(queryClient, operation)
      setDownloadTarget(null)
      setActive({ kind: 'download', row, operation })
    } catch (cause) {
      const body = toErrorBody(cause)
      setDownloadError(body)
      if (body.code === 'store.already_present') {
        void queryClient.invalidateQueries({ queryKey: ['stores'] })
      }
    } finally {
      setSubmitting(null)
    }
  }

  const confirmUse = async () => {
    if (useTarget === null || submitting?.kind === 'use') return
    const row = useTarget
    setSubmitting({ kind: 'use', rowKey: row.key })
    setUseError(null)
    try {
      const result = await api.useRelease(row.storeId, {
        image: row.item.image,
        version: row.item.version,
      })
      setUseTarget(null)
      setUseResult({ row, result })
      await queryClient.invalidateQueries({ queryKey: ['stores'] })
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      await queryClient.invalidateQueries({ queryKey: ['alerts'] })
    } catch (cause) {
      const body = toErrorBody(cause)
      setUseError(body)
      if (body.code === 'image.already_exists') {
        void queryClient.invalidateQueries({ queryKey: ['stores'] })
      }
    } finally {
      setSubmitting(null)
    }
  }

  const confirmRemove = async () => {
    if (removeTarget === null || submitting?.kind === 'remove') return
    const row = removeTarget
    const template = row.template
    if (template === null) return
    setSubmitting({ kind: 'remove', rowKey: row.key })
    setRemoveError(null)
    try {
      const operation = await api.removeTemplate(template.reference)
      applyOperation(queryClient, operation)
      setRemoveTarget(null)
      setActive({ kind: 'remove', row, operation })
    } catch (cause) {
      setRemoveError(toErrorBody(cause))
    } finally {
      setSubmitting(null)
    }
  }

  const failedStores = storeList
    .map((store, index) => ({ store, query: catalogQueries[index] }))
    .filter(({ query }) => query?.isError === true)
  const anyCatalogPending = catalogQueries.some(
    (query) => query?.isPending === true,
  )
  const refreshing =
    storesQuery.isFetching ||
    catalogQueries.some((query) => query?.isFetching === true) ||
    templatesQuery.isFetching ||
    sandboxesQuery.isFetching ||
    profilesQuery.isFetching ||
    imageListQuery.isFetching

  const operationError =
    current?.status === 'failed'
      ? (current.error ??
        unknownOperationError(`catalog operation ${current.id} failed`))
      : null
  const keyNeeded =
    active?.kind === 'launch' ? keyNeededOf(operationError) : null
  const loginRequired =
    active?.kind === 'launch' && operationError?.code === 'login.required'
  const operationUnauthorized = operationError?.code === 'store.unauthorized'
  // Панель «Нужен ключ» переживает повторный запуск: контекст запоминается
  // при нажатии «Записать и запустить», когда новая операция приходит уже без
  // ошибки, и панель ведёт запись ключа и проверку до закрытия операции.
  const activeKeyContext =
    active?.kind === 'launch' ? (keyContext ?? keyNeeded) : null
  const closeOperation = () => {
    setActive(null)
    setKeyContext(null)
  }
  const relaunchActive = async (): Promise<Operation> => {
    if (active === null) {
      throw new Error('catalog launch is not active')
    }
    if (keyNeeded !== null) {
      setKeyContext(keyNeeded)
    }
    const row = active.row
    const operation = await api.launchCatalogRelease({
      storeId: row.storeId,
      image: row.item.image,
      version: row.item.version,
    })
    applyOperation(queryClient, operation)
    setActive({ kind: 'launch', row, operation })
    return operation
  }

  const renderContent = () => {
    if (storesQuery.isPending) {
      return <LoadingState label={t('loading')} />
    }
    if (storesQuery.isError) {
      return (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('storesFailed')}
            error={toErrorBody(storesQuery.error)}
            namespaces={ISSUE_NAMESPACES}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void storesQuery.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
    if (storeList.length === 0) {
      return (
        <EmptyState
          title={t('empty')}
          hint={t('emptyHint')}
          action={
            <Button variant="primary" onClick={() => setStoreFormOpen(true)}>
              {t('connectStore')}
            </Button>
          }
        />
      )
    }

    const storeErrors = failedStores.map(({ store, query }) => {
      const error = toErrorBody(query?.error)
      const unauthorized = error.code === 'store.unauthorized'
      return (
        <div
          key={store.id}
          className="flex flex-col items-start gap-2"
          data-testid={`catalog-store-error-${store.id}`}
        >
          <ApiErrorCard
            title={t('storeCatalogFailed', { store: storeLabel(store) })}
            error={error}
            namespaces={ISSUE_NAMESPACES}
          />
          <div className="flex flex-wrap items-center gap-2">
            {unauthorized ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => openStorePassword(store.id)}
              >
                {t('stores:password.action')}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void query?.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        </div>
      )
    })

    if (entries.length === 0) {
      return (
        <>
          {storeErrors}
          {anyCatalogPending ? (
            <LoadingState label={t('loading')} />
          ) : failedStores.length === 0 ? (
            <EmptyState
              title={t('catalogEmpty')}
              hint={t('catalogEmptyHint')}
            />
          ) : null}
        </>
      )
    }

    return (
      <>
        {storeErrors}
        {anyCatalogPending ? (
          <p role="status" className="sbx-muted m-0 text-md">
            {t('loading')}
          </p>
        ) : null}
        {useResult ? (
          <Notification
            tone="success"
            title={
              useResult.result.updated
                ? t('use.doneUpdated', {
                    image: useResult.result.image,
                    version: useResult.result.version,
                  })
                : t('use.doneTitle', {
                    image: useResult.result.image,
                    version: useResult.result.version,
                  })
            }
            description={
              <>
                {t('use.doneHint')}
                <WarningList
                  items={useResult.result.warnings ?? []}
                  namespaces={['stores']}
                />
              </>
            }
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openSettings(useResult.row)}
              >
                {t('menu.settings')}
              </Button>
            }
            onDismiss={() => setUseResult(null)}
          />
        ) : null}
        {launchError ? (
          <div
            className="flex flex-col items-start gap-2"
            data-testid="catalog-launch-error"
            data-error-code={launchError.body.code}
          >
            {launchError.body.code === 'login.required' ? (
              <LoginRequiredPanel
                onContinue={() => startLaunch(launchError.row)}
              />
            ) : (
              <>
                <ApiErrorCard
                  title={t('launchFailed')}
                  error={launchError.body}
                  namespaces={ISSUE_NAMESPACES}
                />
                <div className="flex flex-wrap items-center gap-2">
                  {launchError.body.code === 'store.unauthorized' ? (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        openStorePassword(launchError.row.storeId, () =>
                          startLaunch(launchError.row),
                        )
                      }
                    >
                      {t('stores:password.action')}
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setLaunchError(null)}
                  >
                    {t('operation.close')}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : null}
        {active && current ? (
          <section
            aria-label={t(OPERATION_TITLE_KEYS[active.kind], {
              image: active.row.item.image,
              version: active.row.item.version,
            })}
            data-testid="catalog-operation-status"
            className="flex flex-col gap-3 rounded-sm border border-border p-3"
          >
            <div className="flex flex-wrap items-center gap-2 text-md">
              <span className="font-medium">
                {t(OPERATION_TITLE_KEYS[active.kind], {
                  image: active.row.item.image,
                  version: active.row.item.version,
                })}
              </span>
              <StatusChip status={current.status} />
              <Link
                to="/operations/$id"
                params={{ id: current.id }}
                className="text-sm underline underline-offset-2 hover:text-fg-muted"
              >
                {t('operation.openLog')}
              </Link>
            </div>
            {operationActive ? (
              <StoreOperationProgress
                operation={current}
                stepsLabel={t('operation.stepsLabel')}
              />
            ) : null}
            {current.status === 'succeeded' ? (
              <Notification
                tone="success"
                title={t(OPERATION_DONE_KEYS[active.kind], {
                  image: active.row.item.image,
                  version: active.row.item.version,
                })}
                description={t(OPERATION_DONE_HINT_KEYS[active.kind])}
                action={
                  active.kind === 'launch' ? (
                    <Button variant="secondary" size="sm" asChild>
                      <Link to="/sandboxes">{t('launchOpenSandboxes')}</Link>
                    </Button>
                  ) : active.kind === 'download' ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openSettings(active.row)}
                    >
                      {t('menu.settings')}
                    </Button>
                  ) : undefined
                }
              />
            ) : null}
            {activeKeyContext ? (
              <KeyNeededPanel
                provider={activeKeyContext.provider}
                env={activeKeyContext.env}
                relaunch={relaunchActive}
              />
            ) : loginRequired ? (
              <LoginRequiredPanel onContinue={relaunchActive} />
            ) : operationError ? (
              <div className="flex flex-col items-start gap-2">
                <ApiErrorCard
                  title={t('operation.failed')}
                  error={operationError}
                  namespaces={ISSUE_NAMESPACES}
                />
                {operationUnauthorized && active.kind === 'launch' ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      openStorePassword(active.row.storeId, relaunchActive)
                    }
                  >
                    {t('stores:password.action')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {current.status === 'interrupted' ? (
              <p role="alert" className="m-0 text-md text-danger">
                {t('operation.interrupted')}
              </p>
            ) : null}
            {!operationActive ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={closeOperation}>
                  {t('operation.close')}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}

        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <Field label={t('searchLabel')} className="max-w-[20rem]">
            <Input
              type="search"
              placeholder={t('searchPlaceholder')}
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
            />
          </Field>
          <Field label={t('sort.label')} className="max-w-[12rem]">
            <Select
              value={sort}
              onChange={(event) => changeSort(event.target.value)}
            >
              <option value="name">{t('sort.name')}</option>
              <option value="date">{t('sort.date')}</option>
              <option value="size">{t('sort.size')}</option>
            </Select>
          </Field>
          <Button
            variant="secondary"
            onClick={toggleDir}
            title={t('sort.direction')}
          >
            {dir === 'asc' ? (
              <ArrowUp aria-hidden />
            ) : (
              <ArrowDown aria-hidden />
            )}
            {dir === 'asc' ? t('sort.asc') : t('sort.desc')}
          </Button>
        </div>

        {visibleRows.length === 0 ? (
          <EmptyState
            title={t('filterEmpty')}
            hint={t('filterEmptyHint')}
            action={
              <Button variant="secondary" onClick={clearSearch}>
                {t('clearSearch')}
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <Table aria-label={t('tableLabel')}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t('columns.image')}</TableHead>
                  <TableHead scope="col">{t('columns.version')}</TableHead>
                  <TableHead scope="col">{t('columns.store')}</TableHead>
                  <TableHead scope="col">{t('columns.size')}</TableHead>
                  <TableHead scope="col">{t('columns.date')}</TableHead>
                  <TableHead scope="col">{t('columns.state')}</TableHead>
                  <TableHead scope="col" className={STICKY_ACTIONS}>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map((row) => {
                  const launchPending =
                    submitting?.kind === 'launch' &&
                    submitting.rowKey === row.key
                  const launchDisabled =
                    (busy && !launchPending) || loginExpired
                  const downloadDisabledReason = row.loaded
                    ? t('menu.downloadDisabled')
                    : busy
                      ? t('menu.busy')
                      : undefined
                  const useDisabledReason = row.loaded
                    ? t('menu.useDisabled')
                    : !row.useSupported
                      ? t('menu.useUnsupported')
                      : busy
                        ? t('menu.busy')
                        : undefined
                  const removeDisabledReason =
                    row.template === null
                      ? t('menu.removeDisabled')
                      : busy
                        ? t('menu.busy')
                        : undefined
                  const newerVersion =
                    row.newer && row.profiles.length > 0
                      ? latestNewerVersion(
                          entries,
                          row.item.image,
                          row.item.version,
                        )
                      : null
                  const menuItems: ActionMenuItem[] = [
                    {
                      id: 'download',
                      label: t('menu.download'),
                      icon: Download,
                      disabled: downloadDisabledReason !== undefined,
                      description: downloadDisabledReason,
                      onSelect: () => beginAction('download', row),
                    },
                    {
                      id: 'use',
                      label: t('menu.use'),
                      icon: Play,
                      disabled: useDisabledReason !== undefined,
                      description: useDisabledReason,
                      onSelect: () => beginAction('use', row),
                    },
                    {
                      id: 'settings',
                      label: t('menu.settings'),
                      icon: SlidersHorizontal,
                      onSelect: () => openSettings(row),
                    },
                    ...(newerVersion !== null
                      ? [
                          {
                            id: 'switch-profile',
                            label: t('menu.switchProfile'),
                            icon: ArrowRightLeft,
                            description: t('menu.switchProfileHint', {
                              version: newerVersion,
                            }),
                            onSelect: () => {
                              setSwitchTargets(
                                row.profiles.map((view) => ({
                                  profile: view,
                                  version: newerVersion,
                                })),
                              )
                            },
                          },
                        ]
                      : []),
                    {
                      id: 'remove',
                      label: t('menu.remove'),
                      icon: Trash2,
                      destructive: true,
                      disabled: removeDisabledReason !== undefined,
                      description: removeDisabledReason,
                      onSelect: () => {
                        setRemoveError(null)
                        setRemoveTarget(row)
                      },
                    },
                  ]
                  const launchHint = loginExpired
                    ? t('loginRequired.disabledHint')
                    : t('launchAria', {
                        image: row.item.image,
                        version: row.item.version,
                        store: row.storeTitle,
                      })
                  return (
                    <TableRow
                      key={row.key}
                      data-catalog-row={row.key}
                      className="group"
                    >
                      <TableCell>
                        <div className="flex max-w-[16rem] flex-col gap-0.5">
                          <span
                            className="truncate font-medium"
                            title={releaseTitle(row.item)}
                          >
                            {releaseTitle(row.item)}
                          </span>
                          <span className="sbx-mono sbx-muted text-base">
                            {row.item.image}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="sbx-mono whitespace-nowrap">
                        {row.item.version}
                      </TableCell>
                      <TableCell>
                        <span
                          className="block max-w-[14rem] truncate"
                          title={row.storeTitle}
                        >
                          {row.storeTitle}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {row.item.size !== null
                          ? formatSize(row.item.size, { lang })
                          : '—'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDateSafe(row.item.createdAt, lang)}
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          tone={STATE_TONES[row.state]}
                          variant="pill"
                        >
                          {t(STATE_KEYS[row.state])}
                        </StatusBadge>
                      </TableCell>
                      <TableCell className={STICKY_ACTIONS_CELL}>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="primary"
                            size="sm"
                            loading={launchPending}
                            disabled={launchDisabled}
                            title={launchHint}
                            aria-description={launchHint}
                            onClick={() => beginAction('launch', row)}
                          >
                            {t('launch')}
                          </Button>
                          <ActionMenu
                            compact
                            label={t('menu.label', {
                              image: row.item.image,
                              version: row.item.version,
                            })}
                            items={menuItems}
                            align="end"
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </>
    )
  }

  return (
    <section
      aria-label={t('title')}
      className="flex flex-col gap-4"
      data-testid="catalog-page"
    >
      <header className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {t('title')}
          </h1>
          <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>
        </div>
        <Button
          variant="secondary"
          disabled={refreshing}
          title={t('refreshAria')}
          onClick={refresh}
        >
          <RotateCw aria-hidden />
          {t('refresh')}
        </Button>
      </header>

      <AlertsSection />

      {profileNotice !== null ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {profileNotice}
        </p>
      ) : null}

      {loginExpired ? (
        <div data-testid="catalog-login-required">
          <LoginRequiredPanel onContinue={() => refresh()} />
        </div>
      ) : null}

      {renderContent()}

      {storeFormOpen ? (
        <StoreFormDialog
          store={null}
          onClose={() => setStoreFormOpen(false)}
          onSaved={(saved) => {
            setStoreFormOpen(false)
            setProfileNotice(null)
            void queryClient.invalidateQueries({ queryKey: storeKeys.list })
            void openCompanyProfile(saved.id, saved.title)
          }}
        />
      ) : null}

      {profileTarget !== null ? (
        <CompanyProfileDialog
          key={profileTarget.id}
          storeId={profileTarget.id}
          storeTitle={profileTarget.title}
          onClose={() => setProfileTarget(null)}
        />
      ) : null}

      {switchTargets !== null ? (
        <SwitchReleaseDialog
          open
          targets={switchTargets}
          onClose={() => setSwitchTargets(null)}
        />
      ) : null}

      {passwordTarget ? (
        <StorePasswordDialog
          store={passwordTarget.store}
          onClose={() => setPasswordTarget(null)}
          onSaved={() => {
            const target = passwordTarget
            setPasswordTarget(null)
            const index = storeList.findIndex(
              (item) => item.id === target.store.id,
            )
            if (index >= 0) void catalogQueries[index]?.refetch()
            void storesQuery.refetch()
            void queryClient.invalidateQueries({ queryKey: ['alerts'] })
            if (target.resume) void target.resume()
          }}
        />
      ) : null}

      <ConfirmDialog
        open={trustTarget !== null}
        onClose={() => setTrustTarget(null)}
        onConfirm={confirmTrust}
        title={
          trustTarget
            ? t('trust.title', { store: trustTarget.row.storeTitle })
            : ''
        }
        description={t('trust.description')}
        confirmLabel={t('trust.confirm')}
      >
        {trustTarget ? (
          <div className="flex flex-col gap-1 text-sm">
            <p className="sbx-mono m-0">
              {t('trust.release', {
                image: trustTarget.row.item.image,
                version: trustTarget.row.item.version,
              })}
            </p>
            <p className="sbx-mono sbx-muted m-0 break-all">
              {t('trust.source', {
                reference: trustTarget.row.item.reference,
              })}
            </p>
          </div>
        ) : null}
      </ConfirmDialog>

      <ImportReleaseDialog
        open={downloadTarget !== null}
        onClose={() => {
          if (submitting?.kind === 'download') return
          setDownloadTarget(null)
          setDownloadError(null)
        }}
        onConfirm={() => void confirmDownload()}
        item={downloadTarget?.item ?? null}
        storeId={downloadTarget?.storeId ?? ''}
        storeTitle={downloadTarget?.storeTitle ?? ''}
        title={
          downloadTarget
            ? t('download.title', {
                image: downloadTarget.item.image,
                version: downloadTarget.item.version,
              })
            : ''
        }
        description={
          downloadTarget
            ? t('download.description', { store: downloadTarget.storeTitle })
            : ''
        }
        confirmLabel={t('download.confirm')}
        errorTitle={t('download.failed')}
        startingLabel={t('download.starting')}
        submitting={submitting?.kind === 'download'}
        error={downloadError}
      />

      <UseReleaseDialog
        open={useTarget !== null}
        onClose={() => {
          if (submitting?.kind === 'use') return
          setUseTarget(null)
          setUseError(null)
        }}
        onConfirm={() => void confirmUse()}
        item={useTarget?.item ?? null}
        storeId={useTarget?.storeId ?? ''}
        storeTitle={useTarget?.storeTitle ?? ''}
        title={
          useTarget
            ? t('use.title', {
                image: useTarget.item.image,
                version: useTarget.item.version,
              })
            : ''
        }
        description={
          useTarget ? t('use.description', { store: useTarget.storeTitle }) : ''
        }
        confirmLabel={t('use.confirm')}
        errorTitle={t('use.failed')}
        startingLabel={t('use.starting')}
        submitting={submitting?.kind === 'use'}
        error={useError}
      />

      <ConfirmDialog
        open={removeTarget !== null}
        onClose={() => {
          if (submitting?.kind === 'remove') return
          setRemoveTarget(null)
          setRemoveError(null)
        }}
        onConfirm={() => void confirmRemove()}
        title={
          removeTarget
            ? t('remove.title', {
                image: removeTarget.item.image,
                version: removeTarget.item.version,
              })
            : ''
        }
        description={t('remove.description')}
        destructive
        consequences={[
          t('remove.consequence', {
            reference: removeTarget?.template?.reference ?? '',
          }),
        ]}
        keeps={[
          t('remove.keepsStore', {
            store: removeTarget?.storeTitle ?? '',
          }),
          t('remove.keepsProfiles'),
        ]}
        confirmLabel={t('remove.confirm')}
      >
        {removeTarget ? (
          <div className="flex flex-col gap-3">
            {removeTarget.profiles.length > 0 ? (
              <p role="note" className="m-0 text-md text-warning">
                {t('remove.referenced', {
                  profiles: removeTarget.profiles
                    .map((view) => view.profile.title || view.profile.id)
                    .join(', '),
                })}
              </p>
            ) : null}
            {removeError ? (
              <ApiErrorCard
                title={t('remove.failed')}
                error={removeError}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}
            {submitting?.kind === 'remove' ? (
              <p role="status" className="sbx-muted m-0 text-md">
                {t('remove.starting')}
              </p>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </section>
  )
}
