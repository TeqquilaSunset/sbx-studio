// Блок «Публикации» в редакторе образа (T-3.1.12, FR-REG-09): где и когда
// опубликован выпуск, ссылка и digest, отметка устаревшей публикации после
// изменения образа. Пусто — блок скрыт; загрузка и ошибка — аккуратные.

import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { formatDateTime, formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { StatusBadge } from '@/shared/ui/status-badge'

import { shortDigest } from './digest'
import { storesErrorBody } from './error-body'
import { usePublications } from './use-stores'

const ISSUE_NAMESPACES = ['stores', 'network', 'common']

function formatDateSafe(iso: string, lang: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDateTime(date, { lang })
}

export function PublicationsBlock({ imageId }: { imageId: string }) {
  const { t, i18n } = useTranslation(['stores', 'common'])
  const publications = usePublications(imageId)
  const lang = i18n.language

  if (publications.isPending) {
    return (
      <p role="status" className="sbx-muted m-0 text-sm">
        {t('publications.loading')}
      </p>
    )
  }

  if (publications.isError) {
    const body = storesErrorBody(publications.error)
    return (
      <section
        aria-label={t('publications.title')}
        className="flex flex-col items-start gap-2"
      >
        {publications.error instanceof ApiError ? (
          <ApiErrorCard
            title={t('publications.loadFailed')}
            error={body}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : (
          <p role="alert" className="m-0 text-md text-danger">
            {t('publications.loadFailed')}
          </p>
        )}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void publications.refetch()}
        >
          {t('common:actions.retry')}
        </Button>
      </section>
    )
  }

  const rows = publications.data ?? []
  if (rows.length === 0) return null

  return (
    <section
      aria-label={t('publications.title')}
      data-testid="publications-block"
      className="flex flex-col gap-2 rounded-sm border border-border p-3"
    >
      <h2 className="m-0 text-md font-medium">{t('publications.title')}</h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((item) => (
          <li
            key={`${item.store}:${item.version}`}
            data-publication-store={item.store}
            className="flex flex-col gap-1.5 rounded-xs border border-border p-2.5 text-sm"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-fg">
                {item.storeTitle ?? item.store}
              </span>
              <span className="sbx-mono sbx-muted">{item.version}</span>
              {item.stale ? (
                <span title={t('publications.staleHint')}>
                  <StatusBadge tone="warning" variant="pill">
                    {t('publications.stale')}
                  </StatusBadge>
                  <span className="sr-only">{t('publications.staleHint')}</span>
                </span>
              ) : (
                <StatusBadge tone="success" variant="pill">
                  {t('publications.published')}
                </StatusBadge>
              )}
            </div>
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="sbx-muted">{t('publications.reference')}</dt>
              <dd className="m-0 min-w-0">
                <CopyableRow value={item.reference} />
              </dd>
              {item.digest !== null ? (
                <>
                  <dt className="sbx-muted">{t('publications.digest')}</dt>
                  <dd className="m-0 min-w-0">
                    <CopyableRow
                      value={item.digest}
                      displayValue={shortDigest(item.digest)}
                    />
                  </dd>
                </>
              ) : null}
              {item.size !== null ? (
                <>
                  <dt className="sbx-muted">{t('publications.size')}</dt>
                  <dd className="m-0">{formatSize(item.size, { lang })}</dd>
                </>
              ) : null}
              <dt className="sbx-muted">{t('publications.date')}</dt>
              <dd className="m-0">{formatDateSafe(item.publishedAt, lang)}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </section>
  )
}
