// Боковая навигация по разделам (6.2, 6.3): сворачивается, состояние
// запоминается. Пункты без готовых экранов ведут на заглушку. Подсвечен
// ровно один пункт — с самым длинным путём-префиксом адреса (activeNavId).
// В упрощённом режиме интерфейса остаются только пункты запуска, хранилищ,
// диагностики и настроек (FR-APP-08, interface-mode).
// В свёрнутом виде группа с вложенными пунктами — кнопка с тем же значком:
// открывает рядом список своих пунктов (T-3.11.13).

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'

import { navItemsForMode, useSimpleInterface } from './interface-mode'
import { activeNavId, navItems, type NavItem } from './nav'

const COLLAPSE_KEY = 'sbx.nav.collapsed'

/** Свёрнутая группа: значок-кнопка и рядом список её пунктов. Список
 *  позиционируется фиксированно по значку: меню прокручивается и обрезало бы
 *  абсолютный список за своей границей. Закрывается выбором пункта, кликом
 *  мимо, Escape, прокруткой и сменой размера окна */
function CollapsedGroup({
  item,
  active,
  pathname,
  linkProps,
}: {
  item: NavItem
  /** Открыт пункт этой группы — значок подсвечен */
  active: boolean
  /** Смена адреса закрывает список */
  pathname: string
  linkProps: (id: string) => ReturnType<typeof navLinkProps>
}) {
  const { t } = useTranslation('shell')
  const listId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  // Адрес, на котором список открыт: сменился — список закрыт
  const [opened, setOpened] = useState<{
    top: number
    left: number
    pathname: string
  } | null>(null)
  const position =
    opened !== null && opened.pathname === pathname ? opened : null
  const open = position !== null

  const close = (focusButton: boolean) => {
    setOpened(null)
    if (focusButton) buttonRef.current?.focus()
  }

  const toggle = () => {
    if (open) {
      close(false)
      return
    }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (rect === undefined) return
    setOpened({ top: rect.top, left: rect.right + 4, pathname })
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (buttonRef.current?.contains(target)) return
      if (document.getElementById(listId)?.contains(target)) return
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      close(true)
    }
    const dismiss = () => close(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  })

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="sbx-nav-item sbx-nav-group-btn"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={t(item.labelKey)}
        title={t(item.labelKey)}
        data-active={active ? 'true' : undefined}
        onClick={toggle}
      >
        <item.icon size={16} aria-hidden="true" />
      </button>
      {position !== null ? (
        <ul
          id={listId}
          className="fixed z-40 m-0 flex min-w-56 list-none flex-col gap-0.5 rounded-sm border border-border bg-surface p-1 shadow-layer"
          style={{ top: position.top, left: position.left }}
          role="list"
          aria-label={t(item.labelKey)}
        >
          {item.children?.map((child) => (
            <li key={child.id}>
              <Link
                to={child.path ?? '/'}
                {...linkProps(child.id)}
                onClick={() => close(false)}
              >
                <child.icon size={16} aria-hidden="true" />
                {t(child.labelKey)}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}

/** Общие атрибуты ссылки пункта; подсветку назначает каркас */
function navLinkProps(activeId: string | null, id: string) {
  return {
    className: 'sbx-nav-item',
    activeOptions: { exact: true, includeSearch: false },
    'data-active': id === activeId ? 'true' : undefined,
    'aria-current': id === activeId ? ('page' as const) : undefined,
  }
}

export function SidebarNav() {
  const { t } = useTranslation('shell')
  const [collapsed, setCollapsed] = useState(
    () => window.localStorage.getItem(COLLAPSE_KEY) === 'true',
  )
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const simple = useSimpleInterface()
  const items = useMemo(() => navItemsForMode(navItems, simple), [simple])
  const activeId = activeNavId(pathname, items)

  useEffect(() => {
    window.localStorage.setItem(COLLAPSE_KEY, String(collapsed))
  }, [collapsed])

  const collapseLabel = collapsed ? t('sidebar.expand') : t('sidebar.collapse')

  // Собственное правило маршрутизатора («адрес начинается с пути ссылки»)
  // отключено точным совпадением: оно подсвечивает и верхний пункт
  // (/settings — на /settings/sbx). Подсветку назначает каркас
  const linkProps = (id: string) => navLinkProps(activeId, id)

  return (
    <nav
      className="sbx-sidebar"
      data-collapsed={collapsed}
      aria-label={t('app.title')}
    >
      <div className="sbx-sidebar-brand">
        {collapsed ? null : t('app.title')}
      </div>
      <button
        type="button"
        className="sbx-icon-btn"
        onClick={() => setCollapsed((value) => !value)}
        aria-pressed={collapsed}
        aria-label={collapseLabel}
        title={collapseLabel}
      >
        {collapsed ? (
          <PanelLeftOpen size={16} aria-hidden="true" />
        ) : (
          <PanelLeftClose size={16} aria-hidden="true" />
        )}
      </button>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {items.map((item) => (
          <li key={item.id}>
            {item.path ? (
              <Link
                to={item.path}
                {...linkProps(item.id)}
                aria-label={collapsed ? t(item.labelKey) : undefined}
                title={collapsed ? t(item.labelKey) : undefined}
              >
                <item.icon size={16} aria-hidden="true" />
                {collapsed ? null : t(item.labelKey)}
              </Link>
            ) : collapsed ? (
              <CollapsedGroup
                item={item}
                active={
                  item.children?.some((child) => child.id === activeId) === true
                }
                pathname={pathname}
                linkProps={linkProps}
              />
            ) : (
              <div>
                <div className="sbx-nav-group-label">{t(item.labelKey)}</div>
                <ul className="sbx-nav-children m-0 list-none p-0">
                  {item.children?.map((child) => (
                    <li key={child.id}>
                      <Link to={child.path ?? '/'} {...linkProps(child.id)}>
                        <child.icon size={16} aria-hidden="true" />
                        {t(child.labelKey)}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        ))}
      </ul>
    </nav>
  )
}
