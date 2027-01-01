// Каркас приложения (6.3): боковая навигация, верхняя строка, содержимое,
// панель операций и палитра команд. Общие состояния — 6.7. Горячие клавиши:
// Ctrl+K / Cmd+K — палитра, Esc закрывает выдвижные части. Команды палитры
// — переходы, отмена операции, тема и язык — регистрируются в реестре.

import { useEffect, useRef } from 'react'
import {
  Link,
  Outlet,
  useLocation,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { toErrorBody } from '@/shared/api'
import { useOperations, useSession } from '@/shared/api/queries'
import { useOnboarding } from '@/features/onboarding/use-onboarding'
import { CancelErrorNotice } from '@/features/operations/CancelErrorNotice'
import type { Operation } from '@/shared/api/contracts'
import { useTheme } from '@/shared/lib/theme-context'
import { isDesktopApp } from '@/shared/desktop'
import { Notification } from '@/shared/ui/notification'

import { commandRegistry } from './commands'
import { navItems, navLeaves } from './nav'
import {
  SIMPLE_MODE_ACTIONS,
  hiddenInSimpleMode,
  navItemsForMode,
  useInterfaceMode,
} from './interface-mode'
import {
  ConnectionLostBanner,
  ErrorState,
  LoadingState,
  NotAuthorizedState,
} from './states'
import { messageText } from './message-text'
import { SimpleModeNotice } from './SimpleModeNotice'
import { SidebarNav } from './SidebarNav'
import { TopBar } from './TopBar'
import { OperationsPanel } from './OperationsPanel'
import { CommandPalette } from './CommandPalette'
import { DirtyLeftNotice } from './use-dirty-left-notice'
import { useShellUi } from './shell-ui-state'
import { useAppearanceActions } from '@/features/settings/use-appearance'
import { useCancelOperation } from '@/features/operations/use-operations'
import { useEnvironment } from './use-environment'
import { navigateBack, navigateForward } from './navigation-tracker'
import './shell.css'

export function AppShell() {
  const { t, i18n } = useTranslation('shell')
  const navigate = useNavigate()
  const router = useRouter()
  const location = useLocation()
  const queryClient = useQueryClient()
  const { paletteOpen, setPaletteOpen } = useShellUi()
  const session = useSession()
  const operations = useOperations()
  const cancel = useCancelOperation()
  const { resolvedTheme } = useTheme()
  const appearance = useAppearanceActions()
  const environment = useEnvironment()
  const authorized = session.data?.authorized ?? null
  const onboarding = useOnboarding(authorized === true)
  const firstLaunchHandledRef = useRef(false)
  // Мастер первого запуска и вход в Docker — отдельные экраны без каркаса
  // (T-3.12.42): без бокового меню, верхней строки и полосы ограниченного режима
  const frameless =
    location.pathname === '/onboarding' ||
    location.pathname === '/login' ||
    location.pathname === '/launch-status'
  // Упрощённый режим (FR-APP-08): скрытый раздел по прямому адресу открывает
  // пояснение вместо экрана. Пока настройки читаются, режим неизвестен —
  // экран по скрытому адресу не монтируем, чтобы он не мелькнул
  const mode = useInterfaceMode()
  const simple = mode === 'simple'
  const hiddenAddress = hiddenInSimpleMode(location.pathname)
  const sectionHidden = simple && hiddenAddress
  const sectionPending = mode === 'unknown' && hiddenAddress

  // Первый запуск (FR-ONB-01): если мастер не начат и не завершён —
  // один раз перенаправляем на /onboarding. На самом мастере не срабатывает,
  // поэтому петли нет.
  useEffect(() => {
    if (firstLaunchHandledRef.current) return
    if (
      location.pathname === '/onboarding' ||
      location.pathname === '/launch-status'
    ) {
      firstLaunchHandledRef.current = true
      return
    }
    const state = onboarding.data?.state
    if (!state) return
    if (state.started === false && state.completed === false) {
      firstLaunchHandledRef.current = true
      void navigate({ to: '/onboarding', replace: true })
    }
  }, [location.pathname, navigate, onboarding.data])

  // Обмен билета входа из адреса выполняется до монтирования каркаса
  // (SessionGate в app/root.tsx, T-3.13.106)

  // Команды навигации из оболочки приложения (T-3.14.23, 10.83): Alt+←/→ и
  // боковые кнопки мыши шлют странице window-события sbx:navigate-back и
  // sbx:navigate-forward; выполняются те же действия, что у кнопок строки
  // (включая закрытие верхнего диалога для «Назад»). В браузере событий нет.
  useEffect(() => {
    const onBack = () => navigateBack(router.history)
    const onForward = () => navigateForward(router.history)
    window.addEventListener('sbx:navigate-back', onBack)
    window.addEventListener('sbx:navigate-forward', onForward)
    return () => {
      window.removeEventListener('sbx:navigate-back', onBack)
      window.removeEventListener('sbx:navigate-forward', onForward)
    }
  }, [router])

  // Ctrl+K / Cmd+K открывает и закрывает палитру (кроме безкаркасных экранов
  // и фокуса во встроенном терминале); F5 в окне приложения обновляет данные
  // текущего экрана, в браузере не перехватывается (T-3.13.106)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F5') {
        if (!isDesktopApp()) return
        event.preventDefault()
        void queryClient.invalidateQueries()
        return
      }
      if (frameless) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        const target =
          event.target instanceof Element
            ? event.target
            : document.activeElement
        if (
          target instanceof Element &&
          target.closest('[data-testid="sandbox-terminal"]') !== null
        ) {
          return
        }
        event.preventDefault()
        setPaletteOpen(!paletteOpen)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [frameless, paletteOpen, setPaletteOpen, queryClient])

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
    // Переходы палитры — только по видимым пунктам текущего режима
    const unregisterNav = commandRegistry.register('nav', () =>
      navLeaves(navItemsForMode(navItems, simple)).map((leaf) => ({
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
    // Действия ключевых сценариев F-01…F-05: открывают нужный экран;
    // в упрощённом режиме — только те, что ведут в видимые разделы
    const unregisterFlows = commandRegistry.register('flows', () => {
      const flows = [
        {
          id: 'action:launch-profile',
          groupKey: 'shell:commands.groupActions',
          label: t('commands.launchProfile'),
          run: () => {
            void navigate({ to: '/runs' })
          },
        },
        {
          id: 'action:allow-host',
          groupKey: 'shell:commands.groupActions',
          label: t('commands.allowHost'),
          run: () => {
            void navigate({ to: '/network', search: { tab: 'access' } })
          },
        },
        {
          id: 'action:create-image',
          groupKey: 'shell:commands.groupActions',
          label: t('commands.createImage'),
          run: () => {
            void navigate({ to: '/images/new' })
          },
        },
        {
          id: 'action:build-image',
          groupKey: 'shell:commands.groupActions',
          label: t('commands.buildImage'),
          run: () => {
            void navigate({ to: '/images' })
          },
        },
        {
          id: 'action:add-key',
          groupKey: 'shell:commands.groupActions',
          label: t('commands.addKey'),
          run: () => {
            void navigate({ to: '/environment/keys' })
          },
        },
        {
          id: 'action:delete-sandbox',
          groupKey: 'shell:commands.groupActions',
          label: t('commands.deleteSandbox'),
          run: () => {
            void navigate({ to: '/sandboxes' })
          },
        },
        {
          id: 'action:operations-log',
          groupKey: 'shell:commands.groupActions',
          label: t('commands.operationsLog'),
          run: () => {
            void navigate({ to: '/operations' })
          },
        },
      ]
      return simple
        ? flows.filter((command) => SIMPLE_MODE_ACTIONS.has(command.id))
        : flows
    })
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
      unregisterFlows()
      unregisterApp()
    }
  }, [t, i18n, navigate, simple])

  const content = session.isPending ? (
    <LoadingState label={t('states.loading')} />
  ) : session.isError ? (
    <ErrorState error={session.error} retry={() => void session.refetch()} />
  ) : authorized === false ? (
    <NotAuthorizedState
      code="auth.required"
      retry={() => void session.refetch()}
    />
  ) : sectionHidden ? (
    <SimpleModeNotice />
  ) : sectionPending ? (
    <LoadingState label={t('states.loading')} />
  ) : (
    <Outlet />
  )

  if (frameless) {
    return (
      <div className="sbx-shell" data-frameless="true">
        <main id="sbx-main" tabIndex={-1} className="sbx-content">
          <ConnectionLostBanner />
          {content}
        </main>
      </div>
    )
  }

  return (
    <div className="sbx-shell">
      <a className="sbx-skip-link" href="#sbx-main">
        {t('skipLink')}
      </a>
      <SidebarNav />
      <div className="sbx-main-col">
        <TopBar />
        {environment.kind === 'no_sbx' ? (
          <div
            className="sbx-banner bg-surface-2"
            role="status"
            data-testid="limited-mode-strip"
          >
            <span>{t('environment.strip.text')}</span>
            <Link
              to="/onboarding"
              className="ml-auto text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('environment.strip.action')}
            </Link>
          </div>
        ) : null}
        <ConnectionLostBanner />
        <main id="sbx-main" tabIndex={-1} className="sbx-content">
          {content}
        </main>
      </div>
      <OperationsPanel />
      <CommandPalette />
      <DirtyLeftNotice />
      {appearance.error ? (
        <div className="fixed top-4 right-4 z-[60] flex w-[min(420px,calc(100vw-2rem))] flex-col gap-2">
          <Notification
            tone="error"
            title={t('appearanceSaveFailed')}
            description={messageText(i18n, {
              code: toErrorBody(appearance.error).code,
              params: toErrorBody(appearance.error).params,
            })}
            onDismiss={appearance.resetError}
          />
        </div>
      ) : null}
      {cancel.error ? (
        <div className="fixed top-4 right-4 z-[60] flex w-[min(420px,calc(100vw-2rem))] flex-col gap-2">
          <CancelErrorNotice
            error={cancel.error}
            onDismiss={() => cancel.reset()}
          />
        </div>
      ) : null}
    </div>
  )
}
