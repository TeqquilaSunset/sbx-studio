// Корень дерева маршрутов: провайдеры и каркас приложения

import { AppProviders } from './providers'
import { AppShell } from '@/features/shell/AppShell'
import { ShellUiProvider } from '@/features/shell/shell-ui-context'

export function AppRoot() {
  return (
    <AppProviders>
      <ShellUiProvider>
        <AppShell />
      </ShellUiProvider>
    </AppProviders>
  )
}
