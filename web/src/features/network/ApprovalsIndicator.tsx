// Индикатор входящих разрешений в верхней строке (6.3, T-3.2.1, FR-NET-08):
// кликабельная кнопка со счётчиком ожидающих запросов; ведёт на /network к
// разделу «Входящие разрешения». Без запросов индикатор не показывается —
// он не должен мешать. Здесь же монтируются системные уведомления о новых
// запросах: верхняя строка смонтирована всегда.

import { BellRing } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { useEnvironment } from '@/features/shell/use-environment'
import { useApprovals } from './use-approvals'
import { useApprovalNotifications } from './use-approval-notifications'

export function ApprovalsIndicator() {
  const { t } = useTranslation('shell')
  const navigate = useNavigate()
  const locale = useLocale()
  const environment = useEnvironment()
  // В ограниченном режиме список недоступен: запрос не собирает 503 в фоне
  const approvals = useApprovals(environment.kind === 'ok')
  useApprovalNotifications(environment.kind === 'ok')

  const count = approvals.data?.length ?? 0
  if (count === 0) return null

  const ariaLabel = t('topbar.approvalsAria', { count })

  return (
    <button
      type="button"
      className="sbx-icon-btn"
      onClick={() =>
        void navigate({ to: '/network', search: { tab: 'access' } })
      }
      aria-label={ariaLabel}
      title={ariaLabel}
      data-testid="approvals-indicator"
    >
      <BellRing size={16} aria-hidden="true" />
      <span className="sbx-badge" aria-hidden="true">
        {formatNumber(count, { lang: locale, grouping: false })}
      </span>
    </button>
  )
}
