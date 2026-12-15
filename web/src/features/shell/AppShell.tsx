// Каркас приложения (6.3): боковая навигация, верхняя строка, содержимое,
// панель операций и палитра команд. Общие состояния — 6.7. Горячие клавиши:
// Ctrl+K / Cmd+K — палитра, Esc закрывает выдвижные части. Команды палитры
// — переходы, отмена операции, тема и язык — регистрируются в реестре.

import { useEffect, useRef } from 'react'
import { Outlet, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, queryKeys, restoreSessionFromHash } from '@/shared/api'
import { useOperations, useSession } from '@/shared/api/queries'
import type { Operation } from '@/shared/api/contracts'
import { useTheme } from '@/shared/lib/theme-context'

import { commandRegistry } from './commands'
import { navLeaves } from './nav'
import {
  ConnectionLostBanner,
  ErrorState,
  LoadingState,
  NotAuthorizedState,
} from './states'
import { messageText } from './message-text'
import { SidebarNav } from './SidebarNav'
import { TopBar } from './TopBar'
import { OperationsPanel } from './OperationsPanel'
import { CommandPalette } from './CommandPalette'
import { useShellUi } from './shell-ui-state'
import { useAppearanceActions } from '@/features/settings/use-appearance'
import { useCancelOperation } from '@/features/operations/use-operations'
import './shell.css'

export function AppShell() {
  const { t, i18n } = useTranslation('shell')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { paletteOpen, setPaletteOpen } = useShellUi()
  const session = useSession()
  const operations = useOperations()
  const cancel = useCancelOperation()
  const { resolvedTheme } = useTheme()
  const appearance = useAppearanceActions()

  // Вход по билету из адреса: обменять фрагмент и перепроверить сессию.
  // Инвалидации мало: стартовая проверка сеанса могла быть в полёте, когда
  // билет обменялся, — её ответ (401 ещё без cookie) перезатёр бы кеш.
  // Поэтому полёт отменяется, при успехе обмена сеанс ставится в кеш напрямую.
  useEffect(() => {
    void restoreSessionFromHash(api).then((exchanged) => {
      void queryClient.cancelQueries({ queryKey: queryKeys.auth }).then(() => {
        if (exchanged) {
          queryClient.setQueryData(queryKeys.auth, { authorized: true })
        }
        return queryClient.invalidateQueries({ queryKey: queryKeys.auth })
      })
    })
  }, [queryClient])

  // Ctrl+K / Cmd+K открывает и закрывает палитру
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(!paletteOpen)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [paletteOpen, setPaletteOpen])

  // Свежие данные для источников команд — через ссылки, чтобы реестр
  // перерегистрировался только при смене языка
  const latestRef = useRef<{
    operations: Operation[]
    cancel: typeof cancel
    resolvedTheme: 'light' | 'dark'
    appearance: typeof appearance
  }>({
    operations: [],
    cancel,
    resolvedTheme,
    appearance,
  })
  useEffect(() => {
    latestRef.current = {
      operations: operations.data ?? [],
      cancel,
      resolvedTheme,
      appearance,
    }
  })

  // Команды палитры: разделы, операции, приложение
  useEffect(() => {
    const unregisterNav = commandRegistry.register('nav', () =>
      navLeaves().map((leaf) => ({
        id: `nav:${leaf.id}`,
        groupKey: 'shell:commands.groupNavigation',
        label: t('commands.goto', { name: t(leaf.labelKey) }),
        run: () => {
          void navigate({ to: leaf.path })
        },
      })),
    )
    const unregisterOperations = commandRegistry.register('operations', () =>
      latestRef.current.operations
        .filter((item) => item.cancellable && item.status === 'running')
        .map((item) => ({
          id: `cancel:${item.id}`,
          groupKey: 'shell:commands.groupOperations',
          label: t('commands.cancelOperation', {
            name: messageText(i18n, item.title),
          }),
          run: () => {
            latestRef.current.cancel.mutate(item.id)
          },
        })),
    )
    const unregisterApp = commandRegistry.register('app', () => [
      // Тема — дизайн-система (useTheme); выбор сохраняется в настройках ядра
      latestRef.current.resolvedTheme === 'dark'
        ? {
            id: 'theme:light',
            groupKey: 'shell:commands.groupApp',
            label: t('commands.themeToLight'),
            run: () => {
              latestRef.current.appearance.setTheme('light')
            },
          }
        : {
            id: 'theme:dark',
            groupKey: 'shell:commands.groupApp',
            label: t('commands.themeToDark'),
            run: () => {
              latestRef.current.appearance.setTheme('dark')
            },
          },
      i18n.language === 'ru'
        ? {
            id: 'lang:en',
            groupKey: 'shell:commands.groupApp',
            label: t('commands.languageToEn'),
            run: () => {
              latestRef.current.appearance.setLanguage('en')
            },
          }
        : {
            id: 'lang:ru',
            groupKey: 'shell:commands.groupApp',
            label: t('commands.languageToRu'),
            run: () => {
              latestRef.current.appearance.setLanguage('ru')
            },
          },
    ])
    return () => {
      unregisterNav()
      unregisterOperations()
      unregisterApp()
    }
  }, [t, i18n, navigate])

  const authorized = session.data?.authorized ?? null

  return (
    <div className="sbx-shell">
      <a className="sbx-skip-link" href="#sbx-main">
        {t('skipLink')}
      </a>
      <SidebarNav />
      <div className="sbx-main-col">
        <TopBar />
        <ConnectionLostBanner />
        <main id="sbx-main" tabIndex={-1} className="sbx-content">
          {session.isPending ? (
            <LoadingState label={t('states.loading')} />
          ) : session.isError ? (
            <ErrorState
              error={session.error}
              retry={() => void session.refetch()}
            />
          ) : authorized === false ? (
            <NotAuthorizedState
              code="auth.required"
              retry={() => void session.refetch()}
            />
          ) : (
            <Outlet />
          )}
        </main>
      </div>
      <OperationsPanel />
      <CommandPalette />
    </div>
  )
}
