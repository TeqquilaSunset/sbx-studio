// Боковая навигация по разделам (6.2, 6.3): сворачивается, состояние
// запоминается. Пункты без готовых экранов ведут на заглушку. Подсвечен
// ровно один пункт — с самым длинным путём-префиксом адреса (activeNavId).
// В упрощённом режиме интерфейса остаются только пункты запуска, хранилищ,
// диагностики и настроек (FR-APP-08, interface-mode).
// В свёрнутом виде группа с вложенными пунктами — кнопка с тем же значком:
// открывает рядом список своих пунктов (T-3.11.13).

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'

import { navItemsForMode, useSimpleInterface } from './interface-mode'
import { activeNavId, navItems, type NavItem } from './nav'

const COLLAPSE_KEY = 'sbx.nav.collapsed'

/** Строка пункта с просветом и поле до края окна — прикидка, поместится ли
 *  список под значком (строка `.sbx-nav-item` — 32 px) */
const ITEM_HEIGHT = 34
const PAGE_MARGIN = 8

/** Свёрнутая группа: значок-кнопка и рядом список её пунктов. Список
 *  позиционируется фиксированно по значку: меню прокручивается и обрезало бы
 *  абсолютный список за своей границей. Под значком не помещается —
 *  открывается над ним; выше окна — прокручивается сам. Закрывается выбором
 *  пункта, кликом мимо, Escape при фокусе на значке или в списке, прокруткой
 *  самого меню и сменой размера окна; фокус при этом возвращается значку.
 *  Прокрутка содержания список не смещает и не закрывает (журнал демона
 *  автопрокручивается на каждую порцию строк — список не должен гаснуть).
 *  Смену адреса группа не отслеживает: каркас перемонтирует её с новым адресом */
function CollapsedGroup({
  item,
  active,
  linkProps,
}: {
  item: NavItem
  /** Открыт пункт этой группы — значок подсвечен */
  active: boolean
  linkProps: (id: string) => ReturnType<typeof navLinkProps>
}) {
  const { t } = useTranslation('shell')
  const listId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  // Отступ списка от края окна со стороны значка и его левый край
  const [opened, setOpened] = useState<{
    side: 'top' | 'bottom'
    offset: number
    left: number
  } | null>(null)
  const open = opened !== null

  const isFocusInside = useCallback(() => {
    const focused = document.activeElement
    if (!(focused instanceof Node)) return false
    return (
      buttonRef.current?.contains(focused) === true ||
      document.getElementById(listId)?.contains(focused) === true
    )
  }, [listId])

  const close = useCallback(() => {
    // Фокус на значке или в списке — возвращается значку, иначе он ушёл бы
    // в тело страницы
    if (isFocusInside()) buttonRef.current?.focus()
    setOpened(null)
  }, [isFocusInside])

  const toggle = () => {
    if (open) {
      close()
      return
    }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (rect === undefined) return
    const height = (item.children?.length ?? 0) * ITEM_HEIGHT + 2 * PAGE_MARGIN
    const below = window.innerHeight - rect.top
    const downward = below >= height || rect.bottom <= below
    setOpened({
      side: downward ? 'top' : 'bottom',
      offset: downward ? rect.top : window.innerHeight - rect.bottom,
      left: rect.right + 4,
    })
  }

  useEffect(() => {
    if (!open) return
    const list = document.getElementById(listId)
    const onPointerDown = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (buttonRef.current?.contains(target)) return
      if (list?.contains(target)) return
      close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape принадлежит списку, только когда фокус на значке или в нём;
      // иначе им закрывают диалог или панель операций
      if (event.key === 'Escape' && isFocusInside()) close()
    }
    // Прокрутка самого меню (событие не всплывает — слушаем меню) и смена
    // размера окна смещают значок, а фиксированный список — нет
    const nav = buttonRef.current?.closest('nav')
    nav?.addEventListener('scroll', close)
    window.addEventListener('resize', close)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      nav?.removeEventListener('scroll', close)
      window.removeEventListener('resize', close)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, listId, close, isFocusInside])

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
      {opened !== null ? (
        <ul
          id={listId}
          className="fixed z-40 m-0 flex min-w-56 list-none flex-col gap-0.5 overflow-y-auto rounded-sm border border-border bg-surface p-1 shadow-layer"
          style={{
            [opened.side]: opened.offset,
            left: opened.left,
            maxHeight: `calc(100vh - ${opened.offset + PAGE_MARGIN}px)`,
          }}
          role="list"
          aria-label={t(item.labelKey)}
        >
          {item.children?.map((child) => (
            <li key={child.id}>
              <Link
                to={child.path ?? '/'}
                {...linkProps(child.id)}
                onClick={close}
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
              // Ключ с адресом: смена адреса перемонтирует группу — список
              // закрывается по-настоящему (иначе на «Назад» он открылся бы сам,
              // со старыми координатами)
              <CollapsedGroup
                key={`${item.id}@${pathname}`}
                item={item}
                active={
                  item.children?.some((child) => child.id === activeId) === true
                }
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
