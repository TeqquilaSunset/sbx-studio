// Экран «Провайдеры» (SC-17, FR-PRV-01): список провайдеров библиотеки -
// название, адрес, пометка «на этой машине», наличие ключа, модель по
// умолчанию и число моделей, образы и сертификаты; переходы в редактор,
// к ключам с предзаполнением привязки и к созданию провайдера.

import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { KeyRound, Pencil, Plus } from 'lucide-react'

import { ApiError } from '@/shared/api'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { LibraryBrokenWarning } from '@/features/library/LibraryBrokenWarning'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'

import { useProviderCards, type ProviderCard } from './use-providers'

const ISSUE_NAMESPACES = ['providers', 'common']

function ProviderMeta({ card }: { card: ProviderCard }) {
  const { t, i18n } = useTranslation(['providers', 'common'])
  const lang = i18n.language
  const models = card.models ?? []
  const images = card.images ?? []
  const certificates = card.certificates ?? []
  const keyLabel =
    card.secretEnv == null || card.secretEnv === ''
      ? t('list.keyNotRequired')
      : card.keyPresent === true
        ? t('list.keyPresent', { env: card.secretEnv })
        : card.keyPresent === false
          ? t('list.keyAbsent', { env: card.secretEnv })
          : t('list.keyUnknown', { env: card.secretEnv })
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      <dt className="sbx-muted">{t('list.endpointLabel')}</dt>
      <dd className="sbx-mono m-0 break-all">{card.endpoint}</dd>
      <dt className="sbx-muted">{t('list.keyLabel')}</dt>
      <dd className="m-0">{keyLabel}</dd>
      <dt className="sbx-muted">{t('list.defaultModelLabel')}</dt>
      <dd className="m-0">
        <span className="sbx-mono">
          {card.defaultModel ?? t('list.defaultModelNone')}
        </span>
        <span className="sbx-muted">
          {' · '}
          {t('list.modelsCount', {
            count: formatNumber(models.length, { lang }),
          })}
        </span>
      </dd>
      <dt className="sbx-muted">{t('list.imagesLabel')}</dt>
      <dd className="m-0">
        {images.length === 0 ? (
          <span className="sbx-muted">{t('list.imagesNone')}</span>
        ) : (
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {images.map((name) => (
              <Link
                key={name}
                to="/images"
                search={{ image: name }}
                className="underline underline-offset-2 hover:text-fg-muted"
              >
                {t('list.imageLink', { name })}
              </Link>
            ))}
          </span>
        )}
      </dd>
      <dt className="sbx-muted">{t('list.certificatesLabel')}</dt>
      <dd className="m-0">
        {certificates.length === 0 ? (
          <span className="sbx-muted">{t('list.certificatesNone')}</span>
        ) : (
          <span className="sbx-mono break-all">{certificates.join(', ')}</span>
        )}
      </dd>
    </dl>
  )
}

function ProviderCardView({ card }: { card: ProviderCard }) {
  const { t } = useTranslation(['providers', 'common'])
  const keySearch =
    card.secretEnv != null && card.secretEnv !== ''
      ? {
          ...(card.secretHost !== '' ? { host: card.secretHost } : {}),
          env: card.secretEnv,
        }
      : null
  return (
    <article
      data-provider={card.name}
      aria-label={t('list.cardLabel', { title: card.title || card.name })}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
    >
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 text-md font-medium">{card.title || card.name}</h2>
        <span className="sbx-mono sbx-muted text-sm">{card.name}</span>
        {card.local ? (
          <StatusBadge tone="neutral" variant="pill">
            {t('list.local')}
          </StatusBadge>
        ) : null}
      </header>
      <ProviderMeta card={card} />
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="secondary" size="sm">
          <Link to="/environment/providers/$name" params={{ name: card.name }}>
            <Pencil aria-hidden />
            {t('list.edit')}
          </Link>
        </Button>
        {keySearch ? (
          <Button asChild variant="secondary" size="sm">
            <Link to="/environment/keys" search={keySearch}>
              <KeyRound aria-hidden />
              {t('list.addKey')}
            </Link>
          </Button>
        ) : null}
      </div>
    </article>
  )
}

export function ProvidersPage() {
  const { t } = useTranslation(['providers', 'common'])
  const list = useProviderCards()

  const createLink = (
    <Button asChild variant="primary">
      <Link to="/environment/providers/new">
        <Plus aria-hidden />
        {t('list.create')}
      </Link>
    </Button>
  )

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {t('list.title')}
          </h1>
          <p className="sbx-muted m-0 max-w-[70ch] text-md">
            {t('list.subtitle')}
          </p>
        </div>
        {createLink}
      </header>

      <LibraryBrokenWarning />

      {list.isPending ? (
        <LoadingState label={t('list.loading')} />
      ) : list.isError ? (
        list.error instanceof ApiError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('list.loadFailed')}
              error={list.error.body}
              namespaces={ISSUE_NAMESPACES}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void list.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : (
          <ErrorState error={list.error} retry={() => void list.refetch()} />
        )
      ) : list.data.length === 0 ? (
        <EmptyState title={t('list.empty')} hint={t('list.emptyHint')} />
      ) : (
        <div className="flex flex-col gap-3">
          {list.data.map((card) => (
            <ProviderCardView key={card.name} card={card} />
          ))}
        </div>
      )}
    </div>
  )
}
