// Экран «Запуски» (SC-02, T-2.4.3, FR-PRF-01, FR-PRF-13): список профилей
// запуска карточками, создание профиля, запуск панелью прогресса.

import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { profileErrorBody } from '@/features/runs/error-body'
import { ProfileCard } from '@/features/runs/ProfileCard'
import { useProfiles } from '@/features/runs/use-profiles'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'

export function RunsPage() {
  const { t } = useTranslation('runs')
  const navigate = useNavigate()
  const profiles = useProfiles()
  const rows = profiles.data ?? []

  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <Button
          variant="primary"
          onClick={() => {
            void navigate({ to: '/runs/new' })
          }}
        >
          {t('list.create')}
        </Button>
      </div>
      <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>

      {profiles.isPending ? (
        <LoadingState label={t('list.loading')} />
      ) : profiles.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="m-0 text-md font-medium">{t('list.loadFailed')}</p>
          <ErrorCard error={profileErrorBody(profiles.error)} />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void profiles.refetch()}
          >
            {t('list.retry')}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          title={t('list.empty')}
          hint={t('list.emptyHint')}
          action={
            <Button
              variant="secondary"
              onClick={() => {
                void navigate({ to: '/runs/new' })
              }}
            >
              {t('list.create')}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3" data-testid="profiles-list">
          {rows.map((view) => (
            <ProfileCard key={view.profile.id} view={view} />
          ))}
        </div>
      )}
    </section>
  )
}
