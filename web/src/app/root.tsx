// Корень дерева маршрутов: провайдеры и каркас приложения. Обмен билета
// входа из адреса идёт до первых запросов данных (T-3.13.106): иначе
// стартовые запросы успевают уйти без cookie сеанса и получают 401.

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AppProviders } from './providers'
import { AppShell } from '@/features/shell/AppShell'
import { ShellUiProvider } from '@/features/shell/shell-ui-context'
import { LoadingState } from '@/features/shell/states'
import { ApplyAppearance } from '@/features/settings/ApplyAppearance'
import { LaunchProvider } from '@/features/runs/LaunchProvider'
import { api, restoreSessionOnce, ticketFromHash } from '@/shared/api'

function SessionGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation('shell')
  const [ready, setReady] = useState(
    () => ticketFromHash(window.location.hash) === null,
  )

  useEffect(() => {
    if (ready) return
    let cancelled = false
    void restoreSessionOnce(api).then(() => {
      if (!cancelled) setReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [ready])

  if (!ready) {
    return (
      <div className="p-8">
        <LoadingState label={t('states.loading')} />
      </div>
    )
  }
  return <>{children}</>
}

export function AppRoot() {
  return (
    <SessionGate>
      <AppProviders>
        <ApplyAppearance />
        <ShellUiProvider>
          <LaunchProvider>
            <AppShell />
          </LaunchProvider>
        </ShellUiProvider>
      </AppProviders>
    </SessionGate>
  )
}
