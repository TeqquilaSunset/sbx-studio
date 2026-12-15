// Страница входа в Docker (FR-ONB-04, T-2.1.5): терминал входа без
// навигации в боковом меню; шаг онбординга откроет её из своего сценария.

import { useTranslation } from 'react-i18next'

import { LoginTerminal } from '@/features/login/LoginTerminal'

export function LoginPage() {
  const { t } = useTranslation('login')
  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('title')}
      </h1>
      <LoginTerminal />
    </section>
  )
}
