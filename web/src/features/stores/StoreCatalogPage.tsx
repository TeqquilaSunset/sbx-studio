// Экран SC-32 «Каталог хранилища» (T-3.1.12, FR-REG-05/07/12): выпуски
// хранилища с поиском, отметками наличия на машине и публикации, импорт
// с подтверждением, прогрессом операции по байтам и отменой. В демо-режиме
// показывается пояснение и действия импорта скрыты.

import type { TFunction } from 'i18next'
import { useContext, useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, RotateCw } from 'lucide-react'

import {
  ApiError,
  api,
  applyOperation,
  isActiveOperationStatus,
} from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type {
  CatalogItem,
  ErrorBody,
  Operation,
  StoreCatalogProgressData,
  StoreReleasePassport,
  StoreSummary,
  StoreUseResult,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { useSimpleInterface } from '@/features/shell/interface-mode'
import {
  EmptyState,
  ErrorState,
  LoadingState,
  NotFoundState,
  Skeleton,
  WarningList,
} from '@/features/shell/states'
import { formatDate, formatNumber, formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { shortDigest } from './digest'
import { storesErrorBody, unknownStoreOperationError } from './error-body'
import { StoreOperationProgress } from './StoreOperationProgress'
import {
  storeKeys,
  useReleasePassport,
  useStoreCatalog,
  useStoreOperation,
  useStores,
} from './use-stores'

const ISSUE_NAMESPACES = ['stores', 'network', 'images', 'common']

function agentText(passport: StoreReleasePassport['passport']): string {
  const kind = passport.agentKind || '—'
  return passport.agentRelease ? `${kind} ${passport.agentRelease}` : kind
}

function listText(values: readonly string[], none: string): string {
  return values.length > 0 ? values.join(', ') : none
}

function PassportFields({
  passport,
  t,
}: {
  passport: StoreReleasePassport['passport']
  t: TFunction<'stores'>
}) {
  const none = t('publishDialog.none')
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      <dt className="sbx-muted">{t('catalog.passport.fields.agent')}</dt>
      <dd className="m-0">{agentText(passport)}</dd>
      <dt className="sbx-muted">{t('catalog.passport.fields.serverPort')}</dt>
      <dd className="sbx-mono m-0">
        {passport.serverPort !== null ? String(passport.serverPort) : '—'}
      </dd>
      <dt className="sbx-muted">{t('catalog.passport.fields.networkAllow')}</dt>
      <dd className="sbx-mono m-0 break-words">
        {listText(passport.networkAllow, none)}
      </dd>
      <dt className="sbx-muted">{t('catalog.passport.fields.env')}</dt>
      <dd className="sbx-mono m-0 break-words">
        {listText(passport.env, none)}
      </dd>
    </dl>
  )
}

function formatDateSafe(iso: string | null, lang: string): string {
  if (iso === null) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDate(date, { lang })
}

function storeKindLabel(store: StoreSummary, t: TFunction<'stores'>): string {
  if (store.kind === 'file' && store.file) {
    return t('kinds.withFileType', {
      kind: t('kinds.file'),
      type: t(`kinds.fileType.${store.file.type}`),
    })
  }
  return t(`kinds.${store.kind}`)
}

interface ActiveImport {
  item: CatalogItem
  operation: Operation
}

export function StoreCatalogPage({ storeId }: { storeId: string }) {
  const { t, i18n } = useTranslation(['stores', 'common'])
  const queryClient = useQueryClient()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  // В упрощённом режиме «Образы» скрыты (FR-APP-08): после импорта выпуска —
  // сразу создание профиля запуска, а не карточка образа
  const simple = useSimpleInterface()
  const stores = useStores()
  const store = stores.data?.find((item) => item.id === storeId) ?? null
  const catalog = useStoreCatalog(storeId)

  const [search, setSearch] = useState('')
  const [confirmItem, setConfirmItem] = useState<CatalogItem | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [active, setActive] = useState<ActiveImport | null>(null)
  const [useTarget, setUseTarget] = useState<CatalogItem | null>(null)
  const [useSubmitting, setUseSubmitting] = useState(false)
  const [useError, setUseError] = useState<ErrorBody | null>(null)
  const [useResult, setUseResult] = useState<StoreUseResult | null>(null)
  const bridge = useContext(BridgeContext)
  const [progress, setProgress] = useState<StoreCatalogProgressData | null>(
    null,
  )

  useEffect(() => {
    // Ход чтения каталога приходит событием шины, пока запрос каталога не ответил
    if (!bridge) return
    return bridge.catalogProgressBus.subscribe((event) => {
      if (event.store === storeId) setProgress(event)
    })
  }, [bridge, storeId])

  const currentProgress =
    catalog.isPending && progress !== null && progress.store === storeId
      ? progress
      : null

  const passportTarget = confirmItem ?? useTarget
  const passport = useReleasePassport(
    storeId,
    passportTarget?.image ?? '',
    passportTarget?.version ?? '',
    passportTarget !== null,
  )

  const tracked = useStoreOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null
  const operationActive =
    current !== null && isActiveOperationStatus(current.status)

  const lang = i18n.language
  const items = useMemo(() => catalog.data?.items ?? [], [catalog.data])

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (needle === '') return items
    return items.filter((item) =>
      [item.image, item.version, item.title ?? '', item.reference]
        .join(' ')
        .toLowerCase()
        .includes(needle),
    )
  }, [items, search])

  const startImport = async (item: CatalogItem) => {
    if (submitting) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const operation = await api.fetchFromStore(storeId, {
        image: item.image,
        version: item.version,
      })
      applyOperation(queryClient, operation)
      setConfirmItem(null)
      setActive({ item, operation })
    } catch (cause) {
      const body = storesErrorBody(cause)
      setSubmitError(body)
      if (body.code === 'store.already_present') {
        void queryClient.invalidateQueries({
          queryKey: storeKeys.catalog(storeId),
        })
      }
    } finally {
      setSubmitting(false)
    }
  }

  const closeConfirm = () => {
    if (submitting) return
    setConfirmItem(null)
    setSubmitError(null)
  }

  const startUse = async (item: CatalogItem) => {
    if (useSubmitting) return
    setUseSubmitting(true)
    setUseError(null)
    try {
      const result = await api.useRelease(storeId, {
        image: item.image,
        version: item.version,
      })
      setUseTarget(null)
      setUseResult(result)
      await queryClient.invalidateQueries({
        queryKey: storeKeys.catalog(storeId),
      })
      await queryClient.invalidateQueries({ queryKey: storeKeys.list })
      await queryClient.invalidateQueries({ queryKey: ['library'] })
    } catch (cause) {
      const body = storesErrorBody(cause)
      setUseError(body)
      if (body.code === 'image.already_exists') {
        void queryClient.invalidateQueries({
          queryKey: storeKeys.catalog(storeId),
        })
      }
    } finally {
      setUseSubmitting(false)
    }
  }

  const closeUseConfirm = () => {
    if (useSubmitting) return
    setUseTarget(null)
    setUseError(null)
  }

  const renderPassport = () => {
    if (passportTarget === null) return null
    if (passport.isPending) {
      return (
        <div className="flex flex-col gap-2" role="status">
          <p className="sbx-muted m-0 text-sm">
            {t('catalog.passport.loading')}
          </p>
          <Skeleton width="55%" />
          <Skeleton width="80%" />
        </div>
      )
    }
    if (passport.isError) {
      if (
        passport.error instanceof ApiError &&
        passport.error.body.code === 'store.passport_unavailable'
      ) {
        return (
          <p role="note" className="sbx-muted m-0 text-sm">
            {t('catalog.passport.unavailable')}
          </p>
        )
      }
      return (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('catalog.passport.failed')}
            error={storesErrorBody(passport.error)}
            namespaces={ISSUE_NAMESPACES}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void passport.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
    if (!passport.data) return null
    return (
      <section
        aria-label={t('catalog.passport.title')}
        className="flex flex-col gap-2 rounded-xs border border-border p-3"
      >
        <h3 className="m-0 text-md font-medium">
          {t('catalog.passport.title')}
        </h3>
        <PassportFields passport={passport.data.passport} t={t} />
      </section>
    )
  }

  const backButton = (
    <Button variant="ghost" size="sm" asChild>
      <Link to="/distribution/stores" className="self-start">
        <ArrowLeft aria-hidden />
        {t('catalog.back')}
      </Link>
    </Button>
  )

  if (stores.isPending) {
    return (
      <section
        aria-label={t('catalog.titleFallback')}
        className="flex flex-col gap-4"
      >
        {backButton}
        <LoadingState label={t('catalog.storeLoading')} />
      </section>
    )
  }

  if (stores.isError) {
    return (
      <section
        aria-label={t('catalog.titleFallback')}
        className="flex flex-col gap-4"
      >
        {backButton}
        {stores.error instanceof ApiError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('catalog.storeLoadFailed')}
              error={stores.error.body}
              namespaces={ISSUE_NAMESPACES}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void stores.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : (
          <ErrorState
            error={stores.error}
            retry={() => void stores.refetch()}
          />
        )}
      </section>
    )
  }

  if (store === null) {
    return (
      <section
        aria-label={t('catalog.titleFallback')}
        className="flex flex-col gap-4"
      >
        <NotFoundState
          title={t('catalog.notFoundTitle')}
          hint={t('catalog.notFoundHint')}
          action={
            <Button variant="secondary" asChild>
              <Link to="/distribution/stores">{t('catalog.back')}</Link>
            </Button>
          }
        />
      </section>
    )
  }

  const title = store.title || store.id

  const renderContent = () => {
    if (catalog.isPending) {
      if (currentProgress === null) {
        return <LoadingState label={t('catalog.loading')} />
      }
      const count = formatNumber(currentProgress.repositories, { lang })
      const total =
        currentProgress.total !== null
          ? formatNumber(currentProgress.total, { lang })
          : null
      return (
        <div className="flex flex-col gap-3 p-1" role="status">
          <Skeleton width="60%" />
          <Skeleton width="85%" />
          <p className="sbx-muted m-0 text-sm">
            {total !== null
              ? t('catalog.progressOfTotal', { count, total })
              : t('catalog.progress', { count })}
          </p>
        </div>
      )
    }
    if (catalog.isError) {
      if (catalog.error instanceof ApiError) {
        return (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('catalog.loadFailed')}
              error={catalog.error.body}
              namespaces={ISSUE_NAMESPACES}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void catalog.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        )
      }
      return (
        <ErrorState
          error={catalog.error}
          retry={() => void catalog.refetch()}
        />
      )
    }
    if (items.length === 0) {
      return (
        <EmptyState title={t('catalog.empty')} hint={t('catalog.emptyHint')} />
      )
    }
    if (filtered.length === 0) {
      return (
        <EmptyState
          title={t('catalog.filterEmpty')}
          hint={t('catalog.filterEmptyHint')}
          action={
            <Button variant="secondary" onClick={() => setSearch('')}>
              {t('catalog.clearSearch')}
            </Button>
          }
        />
      )
    }
    return (
      <div className="overflow-x-auto">
        <Table aria-label={t('catalog.title', { title })}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('catalog.columns.image')}</TableHead>
              <TableHead scope="col">{t('catalog.columns.version')}</TableHead>
              <TableHead scope="col">{t('catalog.columns.size')}</TableHead>
              <TableHead scope="col">{t('catalog.columns.date')}</TableHead>
              <TableHead scope="col">{t('catalog.columns.digest')}</TableHead>
              <TableHead scope="col">{t('catalog.columns.present')}</TableHead>
              <TableHead scope="col">
                {t('catalog.columns.published')}
              </TableHead>
              <TableHead scope="col">{t('catalog.columns.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((item) => {
              const rowKey = `${item.image}:${item.version}`
              const importingThis =
                operationActive &&
                active !== null &&
                active.item.image === item.image &&
                active.item.version === item.version
              const presentHint = item.present
                ? t('catalog.alreadyPresentHint')
                : null
              const importHint =
                presentHint ??
                t('catalog.importAria', {
                  image: item.image,
                  version: item.version,
                })
              const useHint =
                presentHint ??
                t('catalog.useAria', {
                  image: item.image,
                  version: item.version,
                })
              return (
                <TableRow key={rowKey} data-catalog-item={rowKey}>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium">
                        {item.title ?? item.image}
                      </span>
                      <span className="sbx-mono sbx-muted text-base">
                        {item.image}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="sbx-mono whitespace-nowrap">
                    {item.version}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {item.size !== null ? formatSize(item.size, { lang }) : '—'}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDateSafe(item.createdAt, lang)}
                  </TableCell>
                  <TableCell>
                    {item.digest !== null ? (
                      <CopyableRow
                        value={item.digest}
                        displayValue={shortDigest(item.digest)}
                      />
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>
                    {item.present ? (
                      <StatusBadge tone="success" variant="pill">
                        {t('catalog.present')}
                      </StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral" variant="pill">
                        {t('catalog.absent')}
                      </StatusBadge>
                    )}
                  </TableCell>
                  <TableCell>
                    {item.published ? (
                      <StatusBadge tone="success" variant="pill">
                        {t('catalog.published')}
                      </StatusBadge>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>
                    {demo ? (
                      '—'
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={
                            item.present || operationActive || submitting
                          }
                          title={importHint}
                          aria-description={importHint}
                          loading={!item.present && importingThis && submitting}
                          onClick={() => {
                            if (item.present) return
                            setSubmitError(null)
                            setConfirmItem(item)
                          }}
                        >
                          {t('catalog.import')}
                        </Button>
                        {store.kind === 'oci' ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={
                              item.present || operationActive || useSubmitting
                            }
                            title={useHint}
                            aria-description={useHint}
                            onClick={() => {
                              if (item.present) return
                              setUseError(null)
                              setUseTarget(item)
                            }}
                          >
                            {t('catalog.use')}
                          </Button>
                        ) : null}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    )
  }

  const operationError =
    current?.status === 'failed'
      ? (current.error ??
        unknownStoreOperationError(
          `store fetch operation ${current.id} finished with status ${current.status}`,
        ))
      : null

  return (
    <section
      aria-label={t('catalog.titleFallback')}
      className="flex flex-col gap-4"
    >
      {backButton}
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('catalog.title', { title })}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {storeKindLabel(store, t)} ·{' '}
          <span className="sbx-mono">{store.endpoint}</span> ·{' '}
          <span className="sbx-mono">{store.namespace}</span>
          {store.auth.method === 'anonymous' ? (
            <>
              {' · '}
              <StatusBadge tone="neutral" variant="pill">
                {t('list.anonymousBadge')}
              </StatusBadge>
            </>
          ) : null}
        </p>
        {catalog.data ? (
          <p className="sbx-muted m-0 text-sm">
            {t('catalog.itemsCount', {
              count: formatNumber(catalog.data.items.length, { lang }),
            })}
          </p>
        ) : null}
      </header>

      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('catalog.demoHint')}
        </p>
      ) : null}

      {useResult ? (
        <Notification
          tone="success"
          title={
            useResult.updated
              ? t('catalog.useDoneUpdated', {
                  image: useResult.image,
                  version: useResult.version,
                })
              : t('catalog.useDoneTitle', {
                  image: useResult.image,
                  version: useResult.version,
                })
          }
          description={
            <>
              {t('catalog.useDoneHint')}
              {/* Образ создан, побочная запись могла не сохраниться (СИСТ-2) */}
              <WarningList items={useResult.warnings ?? []} />
            </>
          }
          action={
            <Button variant="secondary" size="sm" asChild>
              {simple ? (
                <Link to="/runs/new" search={{ image: useResult.image }}>
                  {t('catalog.createProfile')}
                </Link>
              ) : (
                <Link to="/images" search={{ image: useResult.image }}>
                  {t('catalog.openImage')}
                </Link>
              )}
            </Button>
          }
          onDismiss={() => setUseResult(null)}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          className="max-w-[20rem]"
          aria-label={t('catalog.searchLabel')}
          placeholder={t('catalog.searchPlaceholder')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button
          variant="secondary"
          loading={catalog.isFetching}
          onClick={() => void catalog.refetch()}
        >
          <RotateCw aria-hidden />
          {t('catalog.refresh')}
        </Button>
      </div>

      {active && current ? (
        <section
          aria-label={t('catalog.operationLabel', {
            image: active.item.image,
            version: active.item.version,
          })}
          data-testid="catalog-operation-status"
          className="flex flex-col gap-3 rounded-sm border border-border p-3"
        >
          <div className="flex flex-wrap items-center gap-2 text-md">
            <span className="font-medium">
              {t('catalog.importing', {
                image: active.item.image,
                version: active.item.version,
              })}
            </span>
            <StatusChip status={current.status} />
            <Link
              to="/operations/$id"
              params={{ id: current.id }}
              className="text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('catalog.openLog')}
            </Link>
          </div>
          {operationActive ? (
            <StoreOperationProgress
              operation={current}
              stepsLabel={t('catalog.stepsLabel')}
            />
          ) : null}
          {current.status === 'succeeded' ? (
            <Notification
              tone="success"
              title={t('catalog.importDone', {
                image: active.item.image,
                version: active.item.version,
              })}
              description={t('catalog.importDoneHint')}
              action={
                <Button variant="secondary" size="sm" asChild>
                  {simple ? (
                    <Link to="/runs/new" search={{ image: active.item.image }}>
                      {t('catalog.createProfile')}
                    </Link>
                  ) : (
                    <Link to="/images" search={{ image: active.item.image }}>
                      {t('catalog.openImage')}
                    </Link>
                  )}
                </Button>
              }
            />
          ) : null}
          {operationError ? (
            <ApiErrorCard
              title={t('catalog.operationFailed')}
              error={operationError}
              namespaces={ISSUE_NAMESPACES}
            />
          ) : null}
          {current.status === 'interrupted' ? (
            <p role="alert" className="m-0 text-md text-danger">
              {t('catalog.interrupted')}
            </p>
          ) : null}
          {!operationActive ? (
            <div className="flex flex-wrap items-center gap-2">
              {current.status === 'failed' ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSubmitError(null)
                    setConfirmItem(active.item)
                    setActive(null)
                  }}
                >
                  {t('common:actions.retry')}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActive(null)}
              >
                {t('catalog.close')}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {renderContent()}

      <ConfirmDialog
        open={confirmItem !== null}
        onClose={closeConfirm}
        onConfirm={() => {
          if (confirmItem !== null) void startImport(confirmItem)
        }}
        title={
          confirmItem
            ? t('catalog.importTitle', {
                image: confirmItem.image,
                version: confirmItem.version,
              })
            : ''
        }
        description={t('catalog.importDescription', { store: title })}
        confirmLabel={t('catalog.importConfirm')}
      >
        {confirmItem ? (
          <div className="flex flex-col gap-4">
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="sbx-muted">{t('catalog.importImage')}</dt>
              <dd className="sbx-mono m-0">
                {confirmItem.image}:{confirmItem.version}
              </dd>
              {confirmItem.size !== null ? (
                <>
                  <dt className="sbx-muted">{t('catalog.importSize')}</dt>
                  <dd className="m-0">
                    {formatSize(confirmItem.size, { lang })}
                  </dd>
                </>
              ) : null}
              <dt className="sbx-muted">{t('catalog.importStore')}</dt>
              <dd className="m-0">
                {passport.data?.storeTitle ?? title}
                {passport.data && passport.data.store !== storeId ? (
                  <span className="sbx-mono sbx-muted">
                    {' '}
                    ({passport.data.store})
                  </span>
                ) : null}
              </dd>
              {confirmItem.digest !== null || passport.data?.digest ? (
                <>
                  <dt className="sbx-muted">{t('catalog.importDigest')}</dt>
                  <dd className="m-0 min-w-0">
                    <CopyableRow
                      value={passport.data?.digest ?? confirmItem.digest ?? ''}
                      displayValue={shortDigest(
                        passport.data?.digest ?? confirmItem.digest ?? '',
                      )}
                    />
                  </dd>
                </>
              ) : null}
              <dt className="sbx-muted">{t('catalog.importSource')}</dt>
              <dd className="sbx-mono m-0 break-all">
                {passport.data?.reference ?? confirmItem.reference}
              </dd>
            </dl>
            {renderPassport()}
            <p role="note" className="m-0 text-md text-warning">
              {t('catalog.importWarning')}
            </p>
            {submitError ? (
              <ApiErrorCard
                title={t('catalog.importFailed')}
                error={submitError}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}
            {submitting ? (
              <p role="status" className="sbx-muted m-0 text-md">
                {t('catalog.importStarting')}
              </p>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={useTarget !== null}
        onClose={closeUseConfirm}
        onConfirm={() => {
          if (useTarget !== null) void startUse(useTarget)
        }}
        title={
          useTarget
            ? t('catalog.useTitle', {
                image: useTarget.image,
                version: useTarget.version,
              })
            : ''
        }
        description={t('catalog.useDescription', { store: title })}
        confirmLabel={t('catalog.useConfirm')}
      >
        {useTarget ? (
          <div className="flex flex-col gap-4">
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="sbx-muted">{t('catalog.importImage')}</dt>
              <dd className="sbx-mono m-0">
                {useTarget.image}:{useTarget.version}
              </dd>
              {useTarget.size !== null ? (
                <>
                  <dt className="sbx-muted">{t('catalog.importSize')}</dt>
                  <dd className="m-0">
                    {formatSize(useTarget.size, { lang })}
                  </dd>
                </>
              ) : null}
              {useTarget.digest !== null || passport.data?.digest ? (
                <>
                  <dt className="sbx-muted">{t('catalog.importDigest')}</dt>
                  <dd className="m-0 min-w-0">
                    <CopyableRow
                      value={passport.data?.digest ?? useTarget.digest ?? ''}
                      displayValue={shortDigest(
                        passport.data?.digest ?? useTarget.digest ?? '',
                      )}
                    />
                  </dd>
                </>
              ) : null}
              <dt className="sbx-muted">{t('catalog.importStore')}</dt>
              <dd className="m-0">{passport.data?.storeTitle ?? title}</dd>
              <dt className="sbx-muted">{t('catalog.importSource')}</dt>
              <dd className="sbx-mono m-0 break-all">
                {passport.data?.reference ?? useTarget.reference}
              </dd>
            </dl>
            {renderPassport()}
            {useError ? (
              <ApiErrorCard
                title={t('catalog.useFailed')}
                error={useError}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}
            {useSubmitting ? (
              <p role="status" className="sbx-muted m-0 text-md">
                {t('catalog.useStarting')}
              </p>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </section>
  )
}
