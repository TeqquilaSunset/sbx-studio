// Системные уведомления о новых запросах доступа (T-3.2.1, FR-NET-08).
// Когда в снимке списка появляется идентификатор, которого не было в
// предыдущем, и настройка «Системные уведомления» включена с данным
// браузером разрешением — показывается системное уведомление с песочницей
// и адресом; клик по нему открывает раздел на /network. Хук монтируется в
// верхней строке (6.3) — она смонтирована всегда. В окне приложения
// разрешение `notifications` даёт оболочка (T-3.14.28, 10.83), а клик
// показывает главное окно, даже если оно свёрнуто в трей.

import { useEffect, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useSettings } from '@/shared/api/queries'
import { showMainWindow } from '@/shared/desktop'
import { useApprovals } from './use-approvals'

/** Разрешение браузера на уведомления; без API — «не дано» */
export function notificationPermission(): NotificationPermission {
  if (
    typeof window === 'undefined' ||
    typeof window.Notification === 'undefined'
  ) {
    return 'denied'
  }
  return window.Notification.permission
}

export function useApprovalNotifications(enabled: boolean): void {
  const { t } = useTranslation('network')
  const navigate = useNavigate()
  const settings = useSettings()
  const approvals = useApprovals(enabled)
  const previousIds = useRef<Set<string> | null>(null)

  useEffect(() => {
    const list = approvals.data
    if (!list) return
    const ids = new Set(list.map((item) => item.id))
    const allowed =
      settings.data?.approvalSystemNotifications === true &&
      notificationPermission() === 'granted'
    if (previousIds.current !== null && allowed) {
      for (const approval of list) {
        // Только новые идентификаторы: повторный снимок того же списка
        // уведомлений не повторяет
        if (previousIds.current.has(approval.id)) continue
        const notification = new Notification(
          t('approvals.notifyTitle', { sandbox: approval.sandbox }),
          {
            body: t('approvals.notifyBody', { request: approval.title }),
            tag: approval.id,
          },
        )
        notification.onclick = () => {
          // В окне приложения главное окно могло уйти в трей — мост оболочки
          // показывает его (в браузере метода нет, showMainWindow вернёт false).
          showMainWindow()
          window.focus()
          void navigate({ to: '/network', search: { tab: 'access' } })
        }
      }
    }
    previousIds.current = ids
  }, [approvals.data, settings.data, t, navigate])
}
