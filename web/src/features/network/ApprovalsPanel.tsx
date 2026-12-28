// Раздел «Входящие разрешения» на экране «Сеть» (T-3.2.1, FR-NET-08, SC-14):
// список ожидающих запросов доступа, карточка с ответом и настройка
// системных уведомлений. Список обновляется сам: стартовое чтение, дальше —
// событие approval.updated (ядро опрашивает `policy approval ls` раз в 5 с,
// пока есть подписчики) и перечитывание после операции ответа. Кнопка
// «Обновить» — ручное перечитывание. В демо-режиме список читается, ответ
// недоступен; в ограниченном режиме раздел объясняет недоступность.

import { RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { ApprovalView } from '@/shared/api/domains/network-approvals'
import { useSystemStatus } from '@/shared/api/queries'
import { queryKeys } from '@/shared/api'
import { useQueryClient } from '@tanstack/react-query'
import { ApprovalDialog } from '@/features/network/ApprovalDialog'
import { ApprovalReason } from '@/features/network/ApprovalReason'
import { ApiErrorCard, errorBodyOf } from '@/features/network/ApiErrorCard'
import { ApprovalNotificationsToggle } from '@/features/network/ApprovalNotificationsToggle'
import { useApprovals } from '@/features/network/use-approvals'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { EmptyState, LoadingState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { Button } from '@/shared/ui/button'
import { Notification } from '@/shared/ui/notification'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

/** Уведомление об отправленном ответе закрывается само через 8 секунд */
const ANSWERED_NOTICE_MS = 8_000

export function ApprovalsPanel() {
  const { t } = useTranslation('network')
  const queryClient = useQueryClient()
  const status = useSystemStatus()
  const environment = useEnvironment()
  const demo = status.data?.demo ?? false
  const approvals = useApprovals(environment.kind === 'ok')
  // Выбранный запрос хранится целиком: после ответа он исчезает из списка,
  // а карточка должна дожить до конца операции с панелью шагов
  const [open, setOpen] = useState<ApprovalView | null>(null)
  const [answered, setAnswered] = useState(0)

  useEffect(() => {
    if (answered === 0) return
    const timer = window.setTimeout(() => setAnswered(0), ANSWERED_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [answered])

  if (environment.kind === 'loading') {
    return <LoadingState label={t('approvals.loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }

  const rows = approvals.data ?? []

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.approvals })
  }

  const openDialog = (approval: ApprovalView) => {
    setAnswered(0)
    setOpen(approval)
  }

  return (
    <div className="flex flex-col gap-4" id="network-approvals">
      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('approvals.demoReadOnly')}
        </p>
      ) : null}
      {answered > 0 ? (
        <Notification
          tone="success"
          title={t('approvals.respondDone')}
          onDismiss={() => setAnswered(0)}
        />
      ) : null}

      <ApprovalNotificationsToggle />

      {approvals.isPending ? (
        <LoadingState label={t('approvals.loading')} />
      ) : null}
      {approvals.isError ? (
        <ApiErrorCard
          title={t('approvals.loadFailed')}
          error={errorBodyOf(approvals.error)}
          namespaces={['network']}
          onRetry={() => void approvals.refetch()}
          showDiagnostics
        />
      ) : null}
      {approvals.isSuccess && rows.length === 0 ? (
        <EmptyState
          title={t('approvals.empty')}
          hint={t('approvals.emptyHint')}
          action={
            <Button variant="secondary" onClick={refresh}>
              <RefreshCw aria-hidden className="size-4" />
              {t('approvals.refresh')}
            </Button>
          }
        />
      ) : null}
      {approvals.isSuccess && rows.length > 0 ? (
        <Table aria-label={t('approvals.tableLabel')}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('approvals.columnSandbox')}</TableHead>
              <TableHead scope="col">{t('approvals.columnRequest')}</TableHead>
              <TableHead scope="col">{t('approvals.columnReason')}</TableHead>
              <TableHead scope="col">{t('approvals.columnActions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((approval) => (
              <TableRow
                key={approval.id}
                className="cursor-pointer"
                // Клик по строке открывает карточку; кнопка в строке — сама
                // карточка, повторного открытия не нужно
                onClick={(event) => {
                  const target = event.target as HTMLElement
                  if (target.closest('button, a, input, select, label')) return
                  openDialog(approval)
                }}
              >
                <TableCell className="font-mono">{approval.sandbox}</TableCell>
                <TableCell className="font-mono">{approval.title}</TableCell>
                <TableCell className="max-w-[24rem]">
                  <ApprovalReason text={approval.detail} />
                </TableCell>
                <TableCell>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => openDialog(approval)}
                  >
                    {t('approvals.open')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      {open ? (
        <ApprovalDialog
          key={open.id}
          approval={open}
          demo={demo}
          onClose={() => setOpen(null)}
          onResponded={() => setAnswered((count) => count + 1)}
          onRefresh={refresh}
        />
      ) : null}
    </div>
  )
}
