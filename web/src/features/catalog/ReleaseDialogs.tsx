// Общие диалоги выпуска (SC-32, SC-34, T-3.1.12, T-3.14.5): сведения о
// выпуске, паспорт до загрузки, ошибка подачи и ход запуска. Вынесены из
// StoreCatalogPage, чтобы каталог хранилища и каталог готовых образов не
// дублировали разметку; подписи заголовок/кнопок задаёт экран.

import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'

import { ApiError, toErrorBody } from '@/shared/api'
import type {
  CatalogItem,
  ErrorBody,
  StoreReleasePassport,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Skeleton } from '@/features/shell/states'
import { shortDigest } from '@/features/stores/digest'
import { useReleasePassport } from '@/features/stores/use-stores'
import { formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { CopyableRow } from '@/shared/ui/copyable-row'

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

type PassportQuery = ReturnType<typeof useReleasePassport>

function ReleasePassportBlock({
  query,
  t,
}: {
  query: PassportQuery
  t: TFunction<'stores'>
}) {
  const { t: tCommon } = useTranslation('common')
  const retryButton = (
    <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
      {tCommon('actions.retry')}
    </Button>
  )
  if (query.isPending) {
    return (
      <div className="flex flex-col gap-2" role="status">
        <p className="sbx-muted m-0 text-sm">{t('catalog.passport.loading')}</p>
        <Skeleton width="55%" />
        <Skeleton width="80%" />
      </div>
    )
  }
  if (query.isError) {
    if (
      query.error instanceof ApiError &&
      query.error.body.code === 'store.passport_unavailable'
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
          error={toErrorBody(query.error)}
          namespaces={ISSUE_NAMESPACES}
        />
        {retryButton}
      </div>
    )
  }
  if (!query.data) return null
  return (
    <section
      aria-label={t('catalog.passport.title')}
      className="flex flex-col gap-2 rounded-xs border border-border p-3"
    >
      <h3 className="m-0 text-md font-medium">{t('catalog.passport.title')}</h3>
      <PassportFields passport={query.data.passport} t={t} />
    </section>
  )
}

/** Сведения о выпуске и паспорт до загрузки — общий блок двух диалогов */
function ReleaseDetails({
  item,
  storeId,
  storeTitle,
  query,
  t,
}: {
  item: CatalogItem
  storeId: string
  storeTitle: string
  query: PassportQuery
  t: TFunction<'stores'>
}) {
  const { i18n } = useTranslation('stores')
  const lang = i18n.language
  const passport = query.data
  const digest = passport?.digest ?? item.digest
  return (
    <>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="sbx-muted">{t('catalog.importImage')}</dt>
        <dd className="sbx-mono m-0">
          {item.image}:{item.version}
        </dd>
        {item.size !== null ? (
          <>
            <dt className="sbx-muted">{t('catalog.importSize')}</dt>
            <dd className="m-0">{formatSize(item.size, { lang })}</dd>
          </>
        ) : null}
        <dt className="sbx-muted">{t('catalog.importStore')}</dt>
        <dd className="m-0">
          {passport?.storeTitle ?? storeTitle}
          {passport !== undefined && passport.store !== storeId ? (
            <span className="sbx-mono sbx-muted"> ({passport.store})</span>
          ) : null}
        </dd>
        {digest !== null ? (
          <>
            <dt className="sbx-muted">{t('catalog.importDigest')}</dt>
            <dd className="m-0 min-w-0">
              <CopyableRow value={digest} displayValue={shortDigest(digest)} />
            </dd>
          </>
        ) : null}
        <dt className="sbx-muted">{t('catalog.importSource')}</dt>
        <dd className="sbx-mono m-0 break-all">
          {passport?.reference ?? item.reference}
        </dd>
      </dl>
      <ReleasePassportBlock query={query} t={t} />
    </>
  )
}

export interface ImportReleaseDialogProps {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  item: CatalogItem | null
  storeId: string
  storeTitle: string
  title: string
  description: string
  confirmLabel: string
  errorTitle: string
  startingLabel: string
  submitting: boolean
  error: ErrorBody | null
  /** Предупреждение экрана (например, о доверии); не задано — блока нет */
  warning?: ReactNode
}

/** Диалог скачивания выпуска на машину (импорт шаблона) */
export function ImportReleaseDialog({
  open,
  onClose,
  onConfirm,
  item,
  storeId,
  storeTitle,
  title,
  description,
  confirmLabel,
  errorTitle,
  startingLabel,
  submitting,
  error,
  warning,
}: ImportReleaseDialogProps) {
  const { t } = useTranslation('stores')
  const query = useReleasePassport(
    storeId,
    item?.image ?? '',
    item?.version ?? '',
    item !== null,
  )
  return (
    <ConfirmDialog
      open={open && item !== null}
      onClose={onClose}
      onConfirm={onConfirm}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
    >
      {item !== null ? (
        <div className="flex flex-col gap-4">
          <ReleaseDetails
            item={item}
            storeId={storeId}
            storeTitle={storeTitle}
            query={query}
            t={t}
          />
          {warning}
          {error !== null ? (
            <ApiErrorCard
              title={errorTitle}
              error={error}
              namespaces={ISSUE_NAMESPACES}
            />
          ) : null}
          {submitting ? (
            <p role="status" className="sbx-muted m-0 text-md">
              {startingLabel}
            </p>
          ) : null}
        </div>
      ) : null}
    </ConfirmDialog>
  )
}

export interface UseReleaseDialogProps {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  item: CatalogItem | null
  storeId: string
  storeTitle: string
  title: string
  description: string
  confirmLabel: string
  errorTitle: string
  startingLabel: string
  submitting: boolean
  error: ErrorBody | null
}

/** Диалог «использовать без загрузки» (создать образ по паспорту) */
export function UseReleaseDialog({
  open,
  onClose,
  onConfirm,
  item,
  storeId,
  storeTitle,
  title,
  description,
  confirmLabel,
  errorTitle,
  startingLabel,
  submitting,
  error,
}: UseReleaseDialogProps) {
  const { t } = useTranslation('stores')
  const query = useReleasePassport(
    storeId,
    item?.image ?? '',
    item?.version ?? '',
    item !== null,
  )
  return (
    <ConfirmDialog
      open={open && item !== null}
      onClose={onClose}
      onConfirm={onConfirm}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
    >
      {item !== null ? (
        <div className="flex flex-col gap-4">
          <ReleaseDetails
            item={item}
            storeId={storeId}
            storeTitle={storeTitle}
            query={query}
            t={t}
          />
          {error !== null ? (
            <ApiErrorCard
              title={errorTitle}
              error={error}
              namespaces={ISSUE_NAMESPACES}
            />
          ) : null}
          {submitting ? (
            <p role="status" className="sbx-muted m-0 text-md">
              {startingLabel}
            </p>
          ) : null}
        </div>
      ) : null}
    </ConfirmDialog>
  )
}
