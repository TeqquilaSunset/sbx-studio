// Страница мастера первого запуска (SC-23, T-2.1.2). В навигацию не входит:
// сюда ведут первый запуск, настройки и «Доктор».

import { useTranslation } from 'react-i18next'

import { useOnboarding } from '@/features/onboarding/use-onboarding'
import { OnboardingWizard } from '@/features/onboarding/OnboardingWizard'
import { StepErrorCard } from '@/features/onboarding/StepErrorCard'
import { toErrorBody } from '@/features/onboarding/model'
import { LoadingState } from '@/features/shell/states'

export function OnboardingPage() {
  const { t } = useTranslation('onboarding')
  const onboarding = useOnboarding()

  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('title')}
      </h1>
      {onboarding.isPending ? (
        <LoadingState label={t('loading')} />
      ) : onboarding.isError ? (
        <StepErrorCard
          title={t('loadError')}
          error={toErrorBody(onboarding.error)}
          onRetry={() => void onboarding.refetch()}
        />
      ) : (
        <OnboardingWizard view={onboarding.data} />
      )}
    </section>
  )
}
