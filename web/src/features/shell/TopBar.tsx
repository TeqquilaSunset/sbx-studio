// Верхняя строка (6.3): путь к экрану (раздел › пункт › хвост, T-3.12.24),
// метка демо, индикаторы демона и входа, входящие разрешения со счётчиком
// (T-3.2.1), кнопка операций со счётчиком выполняющихся, кнопка палитры.
// Несохранённые изменения формы — «●» перед путём и в заголовке вкладки
// браузера / окна (T-3.12.20).

import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Command, ListChecks } from 'lucide-react'
import { useRouterState } from '@tanstack/react-router'

import {
  useSession,
  useSystemStatus,
  useOperations,
} from '@/shared/api/queries'
import { ApprovalsIndicator } from '@/features/network/ApprovalsIndicator'

import { useAnyDirtyForm } from './form-state'
import { navItemsForMode, useSimpleInterface } from './interface-mode'
import { navItems, sectionTrail } from './nav'
import { useShellUi } from './shell-ui-state'
import { useTrailSuppressed } from './trail-state'

export function TopBar() {
  const { t, i18n } = useTranslation('shell')
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const status = useSystemStatus()
  const session = useSession()
  const operations = useOperations()
  // Название раздела — по пунктам текущего режима (в режиме сотрудника
  // часть групп и пунктов скрыта, nav.ts -> navItemsForMode)
  const simple = useSimpleInterface()
  const navModeItems = useMemo(
    () => navItemsForMode(navItems, simple),
    [simple],
  )
  const { setPanelOpen, setPaletteOpen, panelTriggerRef, panelOpen } =
    useShellUi()
  const anyDirty = useAnyDirtyForm()

  const trail = sectionTrail(pathname, navModeItems)
  const owner = trail.ownerKey === null ? null : t(trail.ownerKey)
  const leaf = trail.leafKey === null ? null : t(trail.leafKey)
  // Хвост пути несуществующего объекта не называется (T-3.13.106)
  const trailSuppressed = useTrailSuppressed(pathname)
  const tail =
    trail.tailKey === null
      ? trailSuppressed
        ? null
        : trail.tail
      : t(trail.tailKey)
  // Владелец не нужен, когда название пункта начинается с него же
  const ownerHidden = owner !== null && leaf !== null && leaf.startsWith(owner)
  // Страница верхнего уровня без вложенного адреса названия не показывает:
  // заголовок страницы остаётся один. Исключение — журнал операций
  const topLevel =
    (trail.ownerKey === null || ownerHidden) &&
    trail.leafKey !== 'nav.operations' &&
    trail.tailKey === null &&
    trail.tail === null
  const parts: string[] = []
  if (!topLevel) {
    if (owner !== null && !ownerHidden) parts.push(owner)
    if (leaf !== null) parts.push(leaf)
    if (tail !== null) parts.push(tail)
  }
  const trailText = parts.join(' › ')
  // Заголовок вкладки: у страницы верхнего уровня — имя раздела из меню,
  // у остальных — путь экрана (D-40, T-3.13.106)
  const titleText = topLevel ? (leaf ?? '') : trailText

  // Заголовок вкладки браузера / окна приложения: «●» — есть несохранённые
  // изменения, раздел и путь экрана — «● <Раздел> — sbx-studio»
  useEffect(() => {
    const path = titleText === '' ? '' : `${titleText} — `
    document.title = `${anyDirty ? '● ' : ''}${path}${t('app.title')}`
    return () => {
      document.title = t('app.title')
    }
  }, [anyDirty, titleText, t])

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
      {trailText === '' ? (
        <div className="min-w-0 flex-1 truncate text-sm font-medium">
          {dirtyMarker}
        </div>
      ) : (
        // Путь к экрану — ориентир навигации с подписью (T-3.13.116):
        // aria-label на обычном div программы чтения не объявляют
        <nav
          className="min-w-0 flex-1 truncate text-sm font-medium"
          aria-label={t('topbar.trailAria')}
        >
          {dirtyMarker}
          {trailText}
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
