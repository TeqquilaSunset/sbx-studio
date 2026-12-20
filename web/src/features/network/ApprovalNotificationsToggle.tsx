// Переключатель «Системные уведомления о запросах доступа» (T-3.2.1,
// FR-NET-08). Включение — явное действие пользователя: в тот же клик
// интерфейс запрашивает у браузера разрешение на уведомления
// (Notification.requestPermission) и только при «granted» сохраняет
// настройку ядра. Разрешение не дано, уведомления не поддерживаются или
// настройки не читаются — пояснение в интерфейсе, настройка не меняется.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useSettings, useUpdateSettings } from '@/shared/api/queries'
import { notificationPermission } from '@/features/network/use-approval-notifications'
import { Switch } from '@/shared/ui/switch'

export function ApprovalNotificationsToggle() {
  const { t } = useTranslation('settings')
  const settings = useSettings()
  const update = useUpdateSettings()
  // Разрешение перечитывается после запроса: без этого подпись «не дано»
  // не появилась бы до следующего монтирования
  const [requested, setRequested] = useState<NotificationPermission | null>(
    null,
  )
  const supported =
    typeof window !== 'undefined' && typeof window.Notification !== 'undefined'
  const permission = requested ?? notificationPermission()
  // Настройка включена, только если браузер дал разрешение
  const enabled =
    (settings.data?.approvalSystemNotifications ?? false) &&
    permission === 'granted'

  const change = (next: boolean) => {
    if (!next) {
      setRequested(null)
      update.mutate({ approvalSystemNotifications: false })
      return
    }
    if (!supported) return
    void window.Notification.requestPermission().then((result) => {
      setRequested(result)
      if (result === 'granted') {
        update.mutate({ approvalSystemNotifications: true })
      }
    })
  }

  return (
    <div className="flex flex-col gap-1">
      <Switch
        label={t('approvals.systemNotifications')}
        checked={enabled}
        disabled={
          !supported ||
          permission === 'denied' ||
          settings.isPending ||
          settings.isError
        }
        onCheckedChange={change}
      />
      <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
        {t('approvals.systemNotificationsHint')}
      </p>
      {!supported ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('approvals.unsupported')}
        </p>
      ) : settings.isError ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('approvals.coreUnavailable')}
        </p>
      ) : permission === 'denied' ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('approvals.permissionDenied')}
        </p>
      ) : null}
    </div>
  )
}
