// Боковая навигация по разделам (6.2, 6.3): сворачивается, состояние
// запоминается. Пункты без готовых экранов ведут на заглушку. Подсвечен
// ровно один пункт — с самым длинным путём-префиксом адреса (activeNavId).
// В режиме сотрудника остаются пункты, видимые по полю `modes` в nav.ts
// (FR-APP-11, interface-mode).
// В свёрнутом виде группа с вложенными пунктами — кнопка с тем же значком:
// открывает рядом список своих пунктов (T-3.11.13). В развёрнутом меню
// группы сворачиваются кнопкой-названием; состояние запоминается, открытый
// раздел разворачивает свою группу сам (T-3.12.23). Группы работают
// аккордеоном (T-3.13.67): вручную открытая группа сворачивает остальные
// раскрытые вручную, группа открытого раздела остаётся раскрытой. Точка у
// пункта — у его экранной формы есть несохранённые изменения (T-3.12.20).

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react'

import { navItemsForMode, useSimpleInterface } from './interface-mode'
import { navHasDirtyForms } from './dirty-forms'
import { useFormStates, type FormState } from './form-state'
import { activeNavId, navItems, type NavItem } from './nav'
import { readStorage, writeStorage } from './storage'

const COLLAPSE_KEY = 'sbx.nav.collapsed'
/** Свёрнутые группы развёрнутого меню (JSON-массив id); записи нет — все свёрнуты */
const CLOSED_GROUPS_KEY = 'sbx.nav.closedGroups'
/** Версия состава групп: после перестройки меню (T-3.14.2) все группы снова свёрнуты */
const GROUPS_VERSION_KEY = 'sbx.nav.closedGroupsVersion'
const GROUPS_VERSION = '2'
/** Последняя группа, открытая вручную: остаётся раскрытой рядом с разделом */
const MANUAL_GROUP_KEY = 'sbx.nav.manualGroup'

/** Группы меню по полному реестру — состояние переживает упрощённый режим,
 *  где часть групп скрыта */
function allGroupIds(): string[] {
  return navItems
    .filter((item) => item.children !== undefined)
    .map((item) => item.id)
}

function readClosedGroups(): Set<string> {
  const raw = readStorage(CLOSED_GROUPS_KEY)
  if (raw === null || readStorage(GROUPS_VERSION_KEY) !== GROUPS_VERSION) {
    return new Set(allGroupIds())
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return new Set(
        parsed.filter((id): id is string => typeof id === 'string'),
      )
    }
  } catch {
    // испорченная запись — как отсутствие: все группы свёрнуты
  }
  return new Set(allGroupIds())
}

function saveClosedGroups(closed: ReadonlySet<string>): void {
  writeStorage(CLOSED_GROUPS_KEY, JSON.stringify([...closed]))
}

function readManualGroup(): string | null {
  const raw = readStorage(MANUAL_GROUP_KEY)
  return raw === null || raw === '' ? null : raw
}

function saveManualGroup(groupId: string | null): void {
  writeStorage(MANUAL_GROUP_KEY, groupId ?? '')
}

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
  states,
}: {
  item: NavItem
  /** Открыт пункт этой группы — значок подсвечен */
  active: boolean
  linkProps: (id: string) => ReturnType<typeof navLinkProps>
  states: ReadonlyMap<string, FormState>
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
          {item.children?.map((child) => {
            const dirty = navHasDirtyForms(child.id, states)
            const label = t(child.labelKey)
            const unsavedLabel = `${label}: ${t('sidebar.unsaved')}`
            return (
              <li key={child.id}>
                <Link
                  to={child.path ?? '/'}
                  {...linkProps(child.id)}
                  aria-label={dirty ? unsavedLabel : undefined}
                  title={dirty ? unsavedLabel : undefined}
                  onClick={close}
                >
                  <child.icon size={16} aria-hidden="true" />
                  {label}
                  {dirty ? (
                    <span className="sbx-nav-dirty" aria-hidden="true" />
                  ) : null}
                </Link>
              </li>
            )
          })}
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
  const states = useFormStates()
  const [collapsed, setCollapsed] = useState(
    () => readStorage(COLLAPSE_KEY) === 'true',
  )
  const [closedGroups, setClosedGroups] = useState(readClosedGroups)
  const [manualGroup, setManualGroup] = useState(readManualGroup)
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const simple = useSimpleInterface()
  const items = useMemo(() => navItemsForMode(navItems, simple), [simple])
  const activeId = activeNavId(pathname, items)
  const activeGroupId = useMemo(() => {
    if (activeId === null) return null
    return (
      items.find(
        (item) =>
          item.children?.some((child) => child.id === activeId) === true,
      )?.id ?? null
    )
  }, [activeId, items])

  // Открытый раздел разворачивает свою группу сам — при смене адреса,
  // в том числе на другой пункт той же группы. Вручную свёрнутую группу
  // это не трогает, пока адрес не сменился. Настройка состояния по смене
  // адреса — при рендере (шаблон React «подстройка под изменившийся вход»)
  const [lastPathname, setLastPathname] = useState<string | null>(null)
  if (lastPathname !== pathname) {
    const groupOf = (path: string): string | null => {
      const id = activeNavId(path, items)
      if (id === null) return null
      return (
        items.find(
          (item) => item.children?.some((child) => child.id === id) === true,
        )?.id ?? null
      )
    }
    const previousGroup = lastPathname === null ? null : groupOf(lastPathname)
    setLastPathname(pathname)
    const next = new Set(closedGroups)
    let changed = false
    if (activeGroupId !== null && next.has(activeGroupId)) {
      next.delete(activeGroupId)
      changed = true
    }
    // Аккордеон: при уходе из раздела его группа сворачивается; вручную
    // открытая группа остаётся — одновременно раскрыты не более двух
    if (
      previousGroup !== null &&
      previousGroup !== activeGroupId &&
      !next.has(previousGroup)
    ) {
      next.add(previousGroup)
      changed = true
    }
    for (const groupId of allGroupIds()) {
      if (
        groupId !== activeGroupId &&
        groupId !== manualGroup &&
        !next.has(groupId)
      ) {
        next.add(groupId)
        changed = true
      }
    }
    if (changed) setClosedGroups(next)
  }

  useEffect(() => {
    writeStorage(COLLAPSE_KEY, String(collapsed))
  }, [collapsed])

  useEffect(() => {
    writeStorage(GROUPS_VERSION_KEY, GROUPS_VERSION)
  }, [])

  useEffect(() => {
    saveClosedGroups(closedGroups)
  }, [closedGroups])

  const toggleGroup = (id: string) => {
    const next = new Set(closedGroups)
    if (next.has(id)) {
      next.delete(id)
      // Аккордеон: открытие вручную сворачивает остальные раскрытые
      // вручную группы; группа открытого раздела остаётся раскрытой
      for (const groupId of allGroupIds()) {
        if (groupId !== id && groupId !== activeGroupId) next.add(groupId)
      }
      setManualGroup(id)
      saveManualGroup(id)
    } else {
      next.add(id)
      if (manualGroup === id) {
        setManualGroup(null)
        saveManualGroup(null)
      }
    }
    setClosedGroups(next)
  }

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
        {items.map((item) => {
          const dirty = navHasDirtyForms(item.id, states)
          const label = t(item.labelKey)
          const unsavedLabel = `${label}: ${t('sidebar.unsaved')}`
          return (
            <li key={item.id}>
              {item.path ? (
                <Link
                  to={item.path}
                  {...linkProps(item.id)}
                  aria-label={
                    collapsed ? (dirty ? unsavedLabel : label) : undefined
                  }
                  title={collapsed ? (dirty ? unsavedLabel : label) : undefined}
                >
                  <item.icon size={16} aria-hidden="true" />
                  {collapsed ? null : (
                    <>
                      {label}
                      {dirty ? (
                        <>
                          <span
                            className="sbx-nav-dirty"
                            aria-hidden="true"
                            title={t('sidebar.unsaved')}
                          />
                          <span className="sr-only">
                            {' '}
                            {t('sidebar.unsaved')}
                          </span>
                        </>
                      ) : null}
                    </>
                  )}
                  {collapsed && dirty ? (
                    <span className="sbx-nav-dirty" aria-hidden="true" />
                  ) : null}
                </Link>
              ) : collapsed ? (
                // Ключ с адресом: смена адреса перемонтирует группу — список
                // закрывается по-настоящему (иначе на «Назад» он открылся бы сам,
                // со старыми координатами)
                <CollapsedGroup
                  key={`${item.id}@${pathname}`}
                  item={item}
                  active={
                    item.children?.some((child) => child.id === activeId) ===
                    true
                  }
                  linkProps={linkProps}
                  states={states}
                />
              ) : (
                <div>
                  <button
                    type="button"
                    className="sbx-nav-group-toggle"
                    aria-expanded={!closedGroups.has(item.id)}
                    onClick={() => toggleGroup(item.id)}
                  >
                    <item.icon size={16} aria-hidden="true" />
                    {label}
                    {closedGroups.has(item.id) ? (
                      <ChevronRight
                        size={16}
                        aria-hidden="true"
                        className="ml-auto"
                      />
                    ) : (
                      <ChevronDown
                        size={16}
                        aria-hidden="true"
                        className="ml-auto"
                      />
                    )}
                  </button>
                  {closedGroups.has(item.id) ? null : (
                    <ul className="sbx-nav-children m-0 list-none p-0">
                      {item.children?.map((child) => {
                        const childDirty = navHasDirtyForms(child.id, states)
                        return (
                          <li key={child.id}>
                            <Link
                              to={child.path ?? '/'}
                              {...linkProps(child.id)}
                            >
                              <child.icon size={16} aria-hidden="true" />
                              {t(child.labelKey)}
                              {childDirty ? (
                                <>
                                  <span
                                    className="sbx-nav-dirty"
                                    aria-hidden="true"
                                    title={t('sidebar.unsaved')}
                                  />
                                  <span className="sr-only">
                                    {' '}
                                    {t('sidebar.unsaved')}
                                  </span>
                                </>
                              ) : null}
                            </Link>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
