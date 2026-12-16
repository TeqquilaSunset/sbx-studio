// Страница входа в Docker (FR-ONB-04, T-2.1.5): терминал входа без
// навигации в боковом меню; шаг онбординга откроет её из своего сценария.
// Без sbx и при недоступном демоне терминал не запустить — объяснение и действие;
// при отсутствии входа терминал остаётся доступен: это и есть способ войти.

import { useTranslation } from 'react-i18next'

import { LoginTerminal } from '@/features/login/LoginTerminal'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { LoadingState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'

export function LoginPage() {
  const { t } = useTranslation('login')
  const { t: tShell } = useTranslation('shell')
  const environment = useEnvironment()
  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('title')}
      </h1>
      {environment.kind === 'loading' ? (
        <LoadingState label={tShell('environment.loading')} />
      ) : environment.kind === 'no_sbx' ||
        environment.kind === 'daemon_down' ? (
        <EnvironmentNotice kind={environment.kind} />
      ) : (
        <LoginTerminal />
      )}
    </section>
  )
}
