// Экран «Запуски» (SC-02, T-2.4.3, FR-PRF-01, FR-PRF-12, FR-PRF-13): список
// профилей запуска карточками, создание и импорт профиля, запуск панелью прогресса.

import { useRef, useState, type ChangeEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, ProfileImportBody } from '@/shared/api/contracts'
import { useReleaseUpdates } from '@/features/catalog/use-release-catalogs'
import { profileErrorBody } from '@/features/runs/error-body'
import { ProfileCard } from '@/features/runs/ProfileCard'
import { useImportProfile, useProfiles } from '@/features/runs/use-profiles'
import { LibraryBrokenWarning } from '@/features/library/LibraryBrokenWarning'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'

export function RunsPage() {
  const { t } = useTranslation('runs')
  const navigate = useNavigate()
  const profiles = useProfiles()
  const importProfile = useImportProfile()
  const inputRef = useRef<HTMLInputElement>(null)
  const [importError, setImportError] = useState<ErrorBody | string | null>(
    null,
  )
  const rows = profiles.data?.profiles ?? []
  const unreadable = profiles.data?.unreadableFiles ?? []
  const { byProfileId } = useReleaseUpdates(rows)

  const onImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    setImportError(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(await file.text())
    } catch {
      setImportError(t('import.invalidFile'))
      return
    }
    importProfile.mutate(
      { document: parsed as ProfileImportBody['document'] },
      {
        onSuccess: (result) => {
          void navigate({
            to: '/runs/$id',
            params: { id: result.view.profile.id },
            state: (previous) => ({
              ...previous,
              importWarnings: result.warnings,
            }),
          })
        },
        onError: (error) => {
          setImportError(profileErrorBody(error))
        },
      },
    )
  }

  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <input
          ref={inputRef}
          type="file"
          accept=".json,.sbxprofile.json,application/json"
          aria-label={t('import.fileLabel')}
          className="sr-only"
          onChange={(event) => {
            void onImportFile(event)
          }}
        />
        <Button
          variant="secondary"
          loading={importProfile.isPending}
          onClick={() => {
            inputRef.current?.click()
          }}
        >
          {t('list.import')}
        </Button>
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

      <LibraryBrokenWarning />

      {importError ? (
        typeof importError === 'string' ? (
          <p
            role="alert"
            className="m-0 rounded-sm border border-danger bg-surface px-4 py-2 text-sm text-danger"
          >
            {importError}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-sm font-medium">{t('import.failed')}</p>
            <ErrorCard error={importError} />
          </div>
        )
      ) : null}

      {unreadable.length > 0 ? (
        <div
          role="alert"
          data-testid="profiles-unreadable"
          className="flex flex-col gap-1 rounded-sm border border-warning bg-surface-2 px-4 py-3 text-sm"
        >
          {unreadable.map((item) => (
            <p key={item.file} className="m-0">
              <span>{t('list.unreadable', { file: item.file })}</span>{' '}
              <span className="sbx-mono text-fg-muted">{item.code}</span>
            </p>
          ))}
        </div>
      ) : null}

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
        unreadable.length > 0 ? null : (
          <EmptyState title={t('list.empty')} hint={t('list.emptyHint')} />
        )
      ) : (
        <div className="flex flex-col gap-3" data-testid="profiles-list">
          {rows.map((view) => (
            <ProfileCard
              key={view.profile.id}
              view={view}
              update={byProfileId.get(view.profile.id) ?? null}
            />
          ))}
        </div>
      )}
    </section>
  )
}
