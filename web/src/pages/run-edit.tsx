// Страница правки профиля запуска (SC-04, FR-PRF-02, FR-PRF-06):
// маршрут /runs/$id — форма профиля и блок пароля сервера.

import { useLocation, useParams } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { MessageCode } from '@/shared/api/contracts'
import { PasswordBlock } from '@/features/runs/PasswordBlock'
import { ProfileForm } from '@/features/runs/ProfileForm'
import { profileErrorBody } from '@/features/runs/error-body'
import { useProfile } from '@/features/runs/use-profiles'
import { BackLink } from '@/features/shell/BackLink'
import { useBackAction } from '@/features/shell/use-back-action'
import { useSimpleInterface } from '@/features/shell/interface-mode'
import { ErrorCard, LoadingState, NotFoundState } from '@/features/shell/states'
import { messageText } from '@/features/shell/message-text'
import { Button } from '@/shared/ui/button'

export function RunEditPage() {
  const { t, i18n } = useTranslation('runs')
  const { id } = useParams({ from: '/runs/$id' })
  const location = useLocation()
  const simple = useSimpleInterface()
  const profile = useProfile(id)
  const backAction = useBackAction({
    to: '/runs',
    label: t('ui:formBar.back'),
  })
  const state = location.state as
    { importWarnings?: MessageCode[]; profileSaved?: boolean } | undefined
  const importWarnings = state?.importWarnings ?? []

  if (profile.isPending) {
    return (
      <section aria-label={t('form.editTitle', { title: id })}>
        <LoadingState label={t('form.loading')} />
      </section>
    )
  }

  if (profile.isError) {
    const notFound =
      profile.error instanceof ApiError &&
      profile.error.body.code === 'profile.not_found'
    if (notFound) {
      return (
        <NotFoundState
          title={t('form.notFound')}
          hint={t('form.notFoundHint', { id })}
          action={
            <Button variant="secondary" onClick={backAction.go}>
              {backAction.label}
            </Button>
          }
        />
      )
    }
    return (
      <section className="flex flex-col gap-3">
        <BackLink to="/runs" label={t('ui:formBar.back')} />
        <p className="m-0 text-md font-medium">{t('form.loadFailed')}</p>
        <ErrorCard error={profileErrorBody(profile.error)} />
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => void profile.refetch()}
        >
          {t('list.retry')}
        </Button>
      </section>
    )
  }

  return (
    <div className="flex min-h-full flex-col gap-8">
      {importWarnings.length > 0 ? (
        <section
          role="status"
          className="flex flex-col gap-1 rounded-sm border border-warning bg-surface-2 px-4 py-3 text-sm"
        >
          <p className="m-0 font-medium">{t('import.warningsTitle')}</p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
            {importWarnings.map((item, index) => (
              <li key={index}>{messageText(i18n, item)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <ProfileForm
        profileId={id}
        initial={profile.data.profile}
        savedNotice={state?.profileSaved === true}
      />
      {/* В режиме сотрудника пароль сервера — техническая подробность за образом */}
      {simple ? null : (
        <PasswordBlock profileId={id} sandbox={profile.data.sandbox ?? null} />
      )}
    </div>
  )
}
