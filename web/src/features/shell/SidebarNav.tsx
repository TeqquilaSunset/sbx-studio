// Боковая навигация по разделам (6.2, 6.3): сворачивается, состояние
// запоминается. Пункты без готовых экранов ведут на заглушку.

import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'

import { navItems } from './nav'

const COLLAPSE_KEY = 'sbx.nav.collapsed'

export function SidebarNav() {
  const { t } = useTranslation('shell')
  const [collapsed, setCollapsed] = useState(
    () => window.localStorage.getItem(COLLAPSE_KEY) === 'true',
  )

  useEffect(() => {
    window.localStorage.setItem(COLLAPSE_KEY, String(collapsed))
  }, [collapsed])

  const collapseLabel = collapsed ? t('panel.open') : t('panel.close')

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
        {navItems.map((item) => (
          <li key={item.id}>
            {item.path ? (
              <Link
                to={item.path}
                className="sbx-nav-item"
                aria-label={collapsed ? t(item.labelKey) : undefined}
                title={collapsed ? t(item.labelKey) : undefined}
              >
                <item.icon size={16} aria-hidden="true" />
                {collapsed ? null : t(item.labelKey)}
              </Link>
            ) : (
              <div>
                <div className="sbx-nav-group-label">
                  {collapsed ? (
                    <item.icon size={16} aria-hidden="true" />
                  ) : (
                    t(item.labelKey)
                  )}
                </div>
                {collapsed ? null : (
                  <ul className="sbx-nav-children m-0 list-none p-0">
                    {item.children?.map((child) => (
                      <li key={child.id}>
                        <Link
                          to={child.path ?? '/'}
                          className="sbx-nav-item"
                          aria-label={collapsed ? t(child.labelKey) : undefined}
                        >
                          <child.icon size={16} aria-hidden="true" />
                          {collapsed ? null : t(child.labelKey)}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </nav>
  )
}
