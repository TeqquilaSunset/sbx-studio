// Раздел «Хранилища» (SC-31, T-3.1.11, FR-REG-01…04/10): список подключений
// с видом, адресом, состоянием входа и числом выпусков; добавление и правка
// формы, проверка соединения по шагам, удаление подключения с подтверждением.
// В демо-режиме меняющие действия скрыты с пояснением, список показывается.

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Pencil, Plus, Trash2 } from 'lucide-react'

import { ApiError, api } from '@/shared/api'
import type { ErrorBody, StoreSummary } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { CompanyProfileDialog } from '@/features/company/CompanyProfileDialog'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { LibraryBrokenWarning } from '@/features/library/LibraryBrokenWarning'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'

import { StoreCheckDialog } from './StoreCheckDialog'
import { StoreFormDialog } from './StoreForm'
import { storesErrorBody } from './error-body'
import { storeKeys, useStores } from './use-stores'

const ISSUE_NAMESPACES = ['stores', 'network', 'common']

function AuthBadge({ store }: { store: StoreSummary }) {
  const { t } = useTranslation('stores')
  let label: string
  let tone: StatusTone
  if (store.auth.method === 'anonymous') {
    label = t('list.authAnonymous')
    tone = 'neutral'
  } else if (store.credentialPresent === true) {
    label = t('list.authPresent')
    tone = 'success'
  } else if (store.credentialPresent === false) {
    label = t('list.authMissing')
    tone = 'warning'
  } else {
    label = t('list.authUnknown')
    tone = 'neutral'
  }
  return <StatusBadge tone={tone}>{label}</StatusBadge>
}

function StoreCard({
  store,
  demo,
  deleting,
  onEdit,
  onDelete,
  onCheck,
  onProfile,
}: {
  store: StoreSummary
  demo: boolean
  deleting: boolean
  onEdit: (store: StoreSummary) => void
  onDelete: (store: StoreSummary) => void
  onCheck: (store: StoreSummary) => void
  onProfile: (store: StoreSummary) => void
}) {
  const { t, i18n } = useTranslation(['stores', 'company', 'common'])
  const title = store.title || store.id
  const kindLabel =
    store.kind === 'file' && store.file
      ? t('kinds.withFileType', {
          kind: t('kinds.file'),
          type: t(`kinds.fileType.${store.file.type}`),
        })
      : t(`kinds.${store.kind}`)
  return (
    <article
      data-store-id={store.id}
      aria-label={t('list.cardLabel', { title })}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
    >
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-md font-medium">{title}</h3>
        <span className="sbx-mono sbx-muted text-sm">{store.id}</span>
        <StatusBadge tone="neutral" variant="pill">
          {kindLabel}
        </StatusBadge>
        {store.auth.method === 'anonymous' ? (
          <StatusBadge tone="neutral" variant="pill">
            {t('list.anonymousBadge')}
          </StatusBadge>
        ) : null}
      </header>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="sbx-muted">{t('list.endpointLabel')}</dt>
        <dd className="sbx-mono m-0 break-all">{store.endpoint}</dd>
        <dt className="sbx-muted">{t('list.namespaceLabel')}</dt>
        <dd className="sbx-mono m-0 break-all">{store.namespace}</dd>
        {store.pathPrefix ? (
          <>
            <dt className="sbx-muted">{t('list.pathPrefixLabel')}</dt>
            <dd className="sbx-mono m-0 break-all">{store.pathPrefix}</dd>
          </>
        ) : null}
        {store.file ? (
          <>
            <dt className="sbx-muted">{t('editor.repositoryLabel')}</dt>
            <dd className="sbx-mono m-0 break-all">{store.file.repository}</dd>
          </>
        ) : null}
        {store.ca ? (
          <>
            <dt className="sbx-muted">{t('list.caLabel')}</dt>
            <dd className="sbx-mono m-0 break-all">{store.ca}</dd>
          </>
        ) : null}
        <dt className="sbx-muted">{t('list.authLabel')}</dt>
        <dd className="m-0">
          <AuthBadge store={store} />
        </dd>
        <dt className="sbx-muted">{t('list.publicationsLabel')}</dt>
        <dd className="m-0">
          {formatNumber(store.publicationCount, { lang: i18n.language })}
        </dd>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" asChild>
          <Link
            to="/distribution/stores/$storeId"
            params={{ storeId: store.id }}
            title={t('list.catalogAria', { title })}
          >
            {t('list.catalog')}
          </Link>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          title={t('list.checkAria', { title })}
          onClick={() => onCheck(store)}
        >
          {t('list.check')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          title={t('company:actions.openAria', { title })}
          onClick={() => onProfile(store)}
        >
          {t('company:actions.open')}
        </Button>
        {!demo ? (
          <>
            <Button
              variant="secondary"
              size="sm"
              title={t('list.editAria', { title })}
              onClick={() => onEdit(store)}
            >
              <Pencil aria-hidden />
              {t('list.edit')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              title={t('list.deleteAria', { title })}
              disabled={deleting}
              onClick={() => onDelete(store)}
            >
              <Trash2 aria-hidden />
              {t('list.delete')}
            </Button>
          </>
        ) : null}
      </div>
    </article>
  )
}

export function StoresSection() {
  const { t } = useTranslation(['stores', 'company', 'common'])
  const queryClient = useQueryClient()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const stores = useStores()

  const [formTarget, setFormTarget] = useState<{
    store: StoreSummary | null
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<StoreSummary | null>(null)
  const [checkTarget, setCheckTarget] = useState<StoreSummary | null>(null)
  const [profileTarget, setProfileTarget] = useState<StoreSummary | null>(null)
  const [profileNotice, setProfileNotice] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<ErrorBody | null>(null)
  const [notice, setNotice] = useState<{
    kind: 'saved' | 'deleted'
    title: string
  } | null>(null)

  const checkCompanyProfile = async (store: StoreSummary) => {
    try {
      const summary = await api.getCompanyProfile(store.id)
      if (summary.found) {
        setCheckTarget(null)
        setProfileNotice(null)
        setProfileTarget(store)
      }
    } catch {
      // Профиль не прочитался — подключение состоялось; тихая строка вместо ошибки
      setProfileNotice(
        t('company:actions.readFailed', { title: store.title || store.id }),
      )
    }
  }

  const deleteMutation = useMutation({
    mutationFn: (store: StoreSummary) => api.deleteStore(store.id),
    onSuccess: (_, store) => {
      setDeleteError(null)
      setNotice({ kind: 'deleted', title: store.title || store.id })
      void queryClient.invalidateQueries({ queryKey: storeKeys.list })
      void queryClient.invalidateQueries({
        queryKey: storeKeys.document(store.id),
      })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
    },
    onError: (error) => {
      setNotice(null)
      setDeleteError(storesErrorBody(error))
    },
  })

  const openCreate = () => {
    setNotice(null)
    setDeleteError(null)
    setProfileNotice(null)
    setFormTarget({ store: null })
  }

  const confirmDelete = () => {
    const target = deleteTarget
    if (!target || deleteMutation.isPending) return
    setDeleteTarget(null)
    setNotice(null)
    setDeleteError(null)
    deleteMutation.mutate(target)
  }

  const addButton = (
    <Button variant="primary" onClick={openCreate}>
      <Plus aria-hidden />
      {t('list.add')}
    </Button>
  )

  const listContent = () => {
    if (stores.isPending) {
      return <LoadingState label={t('list.loading')} />
    }
    if (stores.isError) {
      if (stores.error instanceof ApiError) {
        return (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('list.loadFailed')}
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
        )
      }
      return (
        <ErrorState error={stores.error} retry={() => void stores.refetch()} />
      )
    }
    const rows = stores.data ?? []
    if (rows.length === 0) {
      return (
        <EmptyState
          title={t('list.empty')}
          hint={t('list.emptyHint')}
          action={demo ? undefined : addButton}
        />
      )
    }
    return (
      <div className="flex flex-col gap-3">
        {rows.map((store) => (
          <StoreCard
            key={store.id}
            store={store}
            demo={demo}
            deleting={deleteMutation.isPending}
            onEdit={(target) => {
              setNotice(null)
              setDeleteError(null)
              setFormTarget({ store: target })
            }}
            onDelete={(target) => {
              setDeleteError(null)
              setDeleteTarget(target)
            }}
            onCheck={(target) => {
              setCheckTarget(target)
            }}
            onProfile={(target) => {
              setProfileNotice(null)
              setProfileTarget(target)
            }}
          />
        ))}
      </div>
    )
  }

  const hasRows = stores.isSuccess && (stores.data ?? []).length > 0

  return (
    <section aria-label={t('title')} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="m-0 flex-1 text-lg font-medium">{t('list.heading')}</h2>
        {!demo && hasRows ? addButton : null}
      </div>
      <LibraryBrokenWarning />

      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('list.demoHint')}
        </p>
      ) : null}

      {notice ? (
        <p role="status" className="m-0 text-md text-success">
          {notice.kind === 'saved'
            ? t('list.saved', { title: notice.title })
            : t('list.deleted', { title: notice.title })}
        </p>
      ) : null}

      {profileNotice ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {profileNotice}
        </p>
      ) : null}

      {deleteError ? (
        <ApiErrorCard
          title={t('list.deleteFailed')}
          error={deleteError}
          namespaces={ISSUE_NAMESPACES}
        />
      ) : null}

      {listContent()}

      {formTarget ? (
        <StoreFormDialog
          store={formTarget.store}
          onClose={() => setFormTarget(null)}
          onSaved={(saved) => {
            const isNew = formTarget.store === null
            setFormTarget(null)
            setDeleteError(null)
            setProfileNotice(null)
            setNotice({ kind: 'saved', title: saved.title })
            if (!isNew) return
            // Новое хранилище проверяется после сохранения — когда список уже обновлён
            void (async () => {
              await queryClient.invalidateQueries({ queryKey: storeKeys.list })
              const savedStore = queryClient
                .getQueryData<StoreSummary[]>(storeKeys.list)
                ?.find((item) => item.id === saved.id)
              if (savedStore) setCheckTarget(savedStore)
            })()
          }}
        />
      ) : null}

      {checkTarget ? (
        <StoreCheckDialog
          key={checkTarget.id}
          store={checkTarget}
          onClose={() => setCheckTarget(null)}
          onFinished={(ok) => {
            // Проверка соединения прошла — предлагаем профиль компании, если он есть
            if (ok) void checkCompanyProfile(checkTarget)
          }}
          onEdit={(target) => {
            setCheckTarget(null)
            setNotice(null)
            setDeleteError(null)
            setFormTarget({ store: target })
          }}
        />
      ) : null}

      {profileTarget ? (
        <CompanyProfileDialog
          key={profileTarget.id}
          storeId={profileTarget.id}
          storeTitle={profileTarget.title || profileTarget.id}
          onClose={() => setProfileTarget(null)}
        />
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        destructive
        title={
          deleteTarget
            ? t('list.deleteTitle', {
                title: deleteTarget.title || deleteTarget.id,
              })
            : t('list.deleteTitleGeneric')
        }
        description={t('list.deleteDescription')}
        consequences={[t('list.deleteConsequence')]}
        keeps={[t('list.deleteKeeps')]}
        confirmLabel={t('list.deleteConfirm')}
      />
    </section>
  )
}
