// Корень дерева маршрутов: провайдеры и каркас приложения

import { AppProviders } from './providers'
import { AppShell } from '@/features/shell/AppShell'
import { ShellUiProvider } from '@/features/shell/shell-ui-context'
import { ApplyAppearance } from '@/features/settings/ApplyAppearance'
import { LaunchProvider } from '@/features/runs/LaunchProvider'

export function AppRoot() {
  return (
    <AppProviders>
      <ApplyAppearance />
      <ShellUiProvider>
        <LaunchProvider>
          <AppShell />
        </LaunchProvider>
      </ShellUiProvider>
    </AppProviders>
  )
}
