// Верхняя строка (6.3, FR-NAV-01/02, D-79): «Назад»/«Вперёд» и список
// последних страниц, хлебные крошки на вложенных экранах (раздел › объект ›
// вкладка), метка демо, индикаторы демона и входа, входящие разрешения со
// счётчиком (T-3.2.1), кнопка операций со счётчиком выполняющихся, кнопка
// палитры. Несохранённые изменения формы — «●» перед крошками и в заголовке
// вкладки браузера / окна (T-3.12.20).

import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowRight, Command, ListChecks } from 'lucide-react'
import { Link, useRouter, useRouterState } from '@tanstack/react-router'

import {
  useSession,
  useSystemStatus,
  useOperations,
} from '@/shared/api/queries'
import { useDialogStackDepth } from '@/shared/ui/dialog-stack'
import { ApprovalsIndicator } from '@/features/network/ApprovalsIndicator'

import {
  breadcrumbsFor,
  crumbText,
  pageTitleFor,
  withoutObjectCrumbs,
} from './breadcrumbs'
import { useAnyDirtyForm } from './form-state'
import { navItemsForMode, useSimpleInterface } from './interface-mode'
import { activeNavId, navItems } from './nav'
import { HistoryMenu } from './HistoryMenu'
import { titleFor, useNavigationHistory } from './history-trail'
import { navigateBack, navigateForward } from './navigation-tracker'
import { useShellUi } from './shell-ui-state'
import { useTrailSuppressed } from './trail-state'

export function TopBar() {
  const { t, i18n } = useTranslation(['shell', 'images', 'sandboxes'])
  const router = useRouter()
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const search = useRouterState({
    select: (state) => state.location.search,
  })
  const status = useSystemStatus()
  const session = useSession()
  const operations = useOperations()
  // Состав меню — по текущему режиму (в режиме сотрудника часть разделов скрыта)
  const simple = useSimpleInterface()
  const navModeItems = useMemo(
    () => navItemsForMode(navItems, simple),
    [simple],
  )
  const { setPanelOpen, setPaletteOpen, panelTriggerRef, panelOpen } =
    useShellUi()
  const anyDirty = useAnyDirtyForm()
  const nav = useNavigationHistory()
  const dialogDepth = useDialogStackDepth()

  const trailSuppressed = useTrailSuppressed(pathname)
  const crumbs = useMemo(() => {
    const all = breadcrumbsFor(
      pathname,
      search as Record<string, unknown>,
      navModeItems,
    )
    const filtered = trailSuppressed ? withoutObjectCrumbs(all) : all
    // Текущий элемент — последняя крошка: она не ссылка
    return filtered.map((crumb, index) =>
      index === filtered.length - 1
        ? { ...crumb, to: undefined, search: undefined }
        : crumb,
    )
  }, [pathname, search, navModeItems, trailSuppressed])
  const crumbLabels = crumbs.map(crumbText)
  const trailText = crumbLabels.join(' › ')
  const inMenu = activeNavId(pathname, navModeItems) !== null
  // Заголовок вкладки: у вложенного экрана — крошки, у страницы раздела —
  // её название из меню; вне меню — только имя приложения
  const titleText =
    crumbLabels.length > 0
      ? trailText
      : inMenu
        ? pageTitleFor(
            pathname,
            search as Record<string, unknown>,
            navModeItems,
          )
        : ''

  // Заголовок вкладки браузера / окна приложения: «●» — есть несохранённые
  // изменения, название экрана — «● <Экран> — sbx-studio»
  useEffect(() => {
    const path = titleText === '' ? '' : `${titleText} — `
    document.title = `${anyDirty ? '● ' : ''}${path}${t('app.title')}`
    return () => {
      document.title = t('app.title')
    }
  }, [anyDirty, titleText, t])

  const backTitle =
    nav.previous === null
      ? null
      : titleFor(nav.previous.pathname, nav.previous.search)
  const forwardTitle =
    nav.next === null ? null : titleFor(nav.next.pathname, nav.next.search)
  // Подсказка над кнопкой называет страницу, куда вернёт; без истории —
  // подпись без имени страницы (не совпадает с «Назад» полосы действий форм)
  const backLabel =
    backTitle === null
      ? t('navigation.backHistory')
      : t('navigation.backTo', { title: backTitle })
  const forwardLabel =
    forwardTitle === null
      ? t('navigation.forwardHistory')
      : t('navigation.forwardTo', { title: forwardTitle })
  const backDisabled = !nav.canGoBack && dialogDepth === 0

  const running = (operations.data ?? []).filter(
    (item) => item.status === 'running' || item.status === 'cancelling',
  )
  const runningCount = running.length

  const daemonState = status.data?.sbx?.daemonState ?? null
  const daemonKnown =
    daemonState !== null &&
    i18n.exists(`daemon.${daemonState}`, { ns: 'shell' })
  const daemonLabel =
    daemonState === null
      ? t('topbar.statusLoading')
      : daemonKnown
        ? t(`daemon.${daemonState}`)
        : t('topbar.daemonAria', { state: daemonState })
  const daemonTone =
    daemonState === 'running'
      ? 'success'
      : daemonState === null
        ? 'muted'
        : daemonState === 'stopped'
          ? 'warning'
          : 'accent'

  const authorized = session.data?.authorized
  const dirtyMarker = anyDirty ? (
    <>
      <span className="text-warning" aria-hidden="true">
        {'●'}
      </span>{' '}
      <span className="sr-only">{t('topbar.unsaved')}</span>
    </>
  ) : null

  return (
    <header className="sbx-topbar">
      <div className="flex flex-none items-center gap-0.5">
        <button
          type="button"
          className="sbx-icon-btn"
          onClick={() => navigateBack(router.history)}
          disabled={backDisabled}
          aria-label={backLabel}
          title={backLabel}
          data-testid="nav-back"
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sbx-icon-btn"
          onClick={() => navigateForward(router.history)}
          disabled={!nav.canGoForward}
          aria-label={forwardLabel}
          title={forwardLabel}
          data-testid="nav-forward"
        >
          <ArrowRight size={16} aria-hidden="true" />
        </button>
        <HistoryMenu
          key={nav.currentIndex}
          entries={nav.recent}
          onSelect={(entry) => {
            router.history.go(entry.index - nav.currentIndex)
          }}
        />
      </div>

      {crumbs.length === 0 ? (
        <div className="min-w-0 flex-1 truncate text-sm font-medium">
          {dirtyMarker}
        </div>
      ) : (
        // Крошки — ориентир навигации с подписью (T-3.13.116): aria-label на
        // обычном div программы чтения не объявляют
        <nav
          className="min-w-0 flex-1 text-sm font-medium"
          aria-label={t('topbar.trailAria')}
        >
          {dirtyMarker}
          <ol className="m-0 flex min-w-0 list-none items-center gap-1 p-0">
            {crumbs.map((crumb, index) => {
              const text = crumbLabels[index] ?? ''
              return (
                <li key={crumb.id} className="flex min-w-0 items-center gap-1">
                  {index > 0 ? (
                    <span aria-hidden="true" className="sbx-subtle flex-none">
                      ›
                    </span>
                  ) : null}
                  {index === crumbs.length - 1 ? (
                    <span
                      aria-current="page"
                      title={text}
                      className="block max-w-[16rem] truncate"
                    >
                      {text}
                    </span>
                  ) : (
                    <Link
                      to={crumb.to ?? '/'}
                      search={crumb.search as never}
                      title={text}
                      className="block max-w-[16rem] truncate underline underline-offset-2 hover:text-fg-muted"
                    >
                      {text}
                    </Link>
                  )}
                </li>
              )
            })}
          </ol>
        </nav>
      )}

      {status.data?.demo ? (
        <span className="sbx-chip" data-tone="warning" title={t('demo')}>
          {t('demo')}
        </span>
      ) : null}

      <span
        className="sbx-chip"
        title={daemonLabel}
        aria-label={daemonState === null ? undefined : daemonLabel}
      >
        <span className="sbx-dot" data-tone={daemonTone} aria-hidden="true" />
        {daemonState === null ? (
          t('topbar.statusLoading')
        ) : daemonKnown ? (
          t(`daemon.${daemonState}`)
        ) : (
          <span className="sbx-mono">{daemonState}</span>
        )}
      </span>

      <span
        className="sbx-chip"
        aria-label={authorized ? t('topbar.authOk') : t('topbar.authNone')}
      >
        <span
          className="sbx-dot"
          data-tone={authorized ? 'success' : 'danger'}
          aria-hidden="true"
        />
        {authorized ? t('topbar.authOk') : t('topbar.authNone')}
      </span>

      {/* Входящие разрешения (6.3): виден только когда есть ожидающие */}
      <ApprovalsIndicator />

      <button
        type="button"
        className="sbx-icon-btn"
        onClick={() => setPaletteOpen(true)}
        aria-label={t('palette.open')}
        title={`${t('palette.open')} (Ctrl+K)`}
        data-testid="palette-toggle"
      >
        <Command size={16} aria-hidden="true" />
      </button>

      <button
        type="button"
        ref={panelTriggerRef}
        className="sbx-icon-btn"
        onClick={() => setPanelOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={panelOpen}
        aria-label={
          runningCount > 0
            ? t('topbar.runningAria', { count: runningCount })
            : t('topbar.operationsOpen')
        }
        title={t('topbar.operationsOpen')}
        data-testid="operations-toggle"
      >
        <ListChecks size={16} aria-hidden="true" />
        {runningCount > 0 ? (
          <span className="sbx-badge">{runningCount}</span>
        ) : null}
      </button>
    </header>
  )
}
