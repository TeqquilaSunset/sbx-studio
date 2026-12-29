// Карточка входящего разрешения (T-3.2.1, FR-NET-08, SC-14): подробности
// запроса из GET /network/approvals/{id} и ответ вариантом из списка
// (`allow` — «Разрешить», `dismiss` — «Отклонить», прочие идентификаторы —
// подпись из ответа CLI). Ответ подаётся операцией `policy.approval`:
// ход — панелью шагов, ошибка подачи — карточкой ошибки. Запрос, уже
// отвеченный или снятый (`network.approval_expired`), — карточкой с
// предложением перечитать список.

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { isTerminalOperationStatus, queryKeys, toErrorBody } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import type {
  ApprovalOption,
  ApprovalView,
} from '@/shared/api/domains/network-approvals'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { formatDateTime } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { ApiErrorCard, errorBodyOf } from '@/features/network/ApiErrorCard'
import { ApprovalReason } from '@/features/network/ApprovalReason'
import {
  useApprovalDetail,
  useApprovalOperation,
  useRespondApproval,
} from '@/features/network/use-approvals'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'

export interface ApprovalDialogProps {
  approval: ApprovalView
  /** Демо-режим: карточку можно открыть, ответ недоступен */
  demo?: boolean
  onClose: () => void
  /** Ответ ушёл операцией — панель ведёт её завершение */
  onResponded?: () => void
  /** Перечитать список (запрос истёк или уже отвечен) */
  onRefresh?: () => void
}

/** Подпись варианта: известные идентификаторы — из словаря, прочие — из ответа */
function approvalOptionLabel(
  option: ApprovalOption,
  t: (key: string) => string,
): string {
  if (option.id === 'allow') return t('approvals.optionAllow')
  if (option.id === 'dismiss') return t('approvals.optionDismiss')
  return option.label
}

export function ApprovalDialog({
  approval,
  demo = false,
  onClose,
  onResponded,
  onRefresh,
}: ApprovalDialogProps) {
  const { t } = useTranslation('network')
  const locale = useLocale()
  const queryClient = useQueryClient()
  const detail = useApprovalDetail(approval.id)
  const respond = useRespondApproval()
  const [operationId, setOperationId] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const operation = useApprovalOperation(operationId)
  const finishedRef = useRef<string | null>(null)

  // Успешный ответ закрывает карточку: запрос исчез из списка; ошибка
  // операции остаётся на месте — карточка ошибки внутри панели шагов.
  // В обоих случаях список перечитывается: событие op.updated могло прийти
  // раньше завершения собственной подачи
  useEffect(() => {
    const data = operation.data
    if (!operationId || !data || finishedRef.current === operationId) return
    if (!isTerminalOperationStatus(data.status)) return
    finishedRef.current = operationId
    void queryClient.invalidateQueries({ queryKey: queryKeys.approvals })
    if (data.status === 'succeeded') {
      onResponded?.()
      onClose()
    }
  }, [operationId, operation.data, onClose, onResponded, queryClient])

  const answer = (option: ApprovalOption) => {
    if (respond.isPending) return
    setSubmitError(null)
    respond.mutate(
      { approvalId: approval.id, option: option.id },
      {
        onSuccess: (operation) => {
          setOperationId(operation.id)
        },
        onError: (error) => {
          setSubmitError(toErrorBody(error))
        },
      },
    )
  }

  const expired =
    submitError !== null && submitError.code === 'network.approval_expired'

  // Варианты ответа: подробности уточняют список, пока карточка читается
  const options: ApprovalOption[] = detail.data?.options ?? approval.options

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('approvals.cardTitle')}
      size="md"
      // Единственная кнопка — «Обновить»; в выборе вариантов основной кнопки
      // нет: ответ на разрешение даётся только явным нажатием
      onPrimary={
        expired
          ? () => {
              onRefresh?.()
              onClose()
            }
          : undefined
      }
      footer={
        expired ? (
          <Button
            variant="primary"
            onClick={() => {
              onRefresh?.()
              onClose()
            }}
          >
            {t('approvals.expiredRefresh')}
          </Button>
        ) : demo ? (
          <Button variant="secondary" onClick={onClose}>
            {t('approvals.close')}
          </Button>
        ) : operationId !== null ? (
          <Button variant="secondary" onClick={onClose}>
            {t('approvals.close')}
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              {t('approvals.cancel')}
            </Button>
            {options.map((option) => (
              <Button
                key={option.id}
                variant={option.id === 'allow' ? 'primary' : 'secondary'}
                disabled={respond.isPending}
                loading={respond.isPending}
                onClick={() => answer(option)}
              >
                {approvalOptionLabel(option, t)}
              </Button>
            ))}
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="m-0 text-md">
            {t('approvals.sandboxLine', { sandbox: approval.sandbox })}
          </p>
          <p className="sbx-mono m-0 text-md">{approval.title}</p>
          {approval.detail !== '' ? (
            <div className="sbx-muted m-0 text-md">
              <ApprovalReason text={approval.detail} />
            </div>
          ) : null}
        </div>

        {detail.isError ? (
          <ApiErrorCard
            title={t('approvals.detailUnavailable')}
            error={errorBodyOf(detail.error)}
            namespaces={['network', 'operations']}
            onRetry={() => void detail.refetch()}
            showDiagnostics
          />
        ) : null}
        {detail.data ? (
          <dl className="m-0 flex flex-col gap-1 text-md">
            {detail.data.method ? (
              <div className="flex gap-2">
                <dt className="text-fg-muted">{t('approvals.methodLabel')}</dt>
                <dd className="m-0">{detail.data.method}</dd>
              </div>
            ) : null}
            {detail.data.path ? (
              <div className="flex gap-2">
                <dt className="text-fg-muted">{t('approvals.pathLabel')}</dt>
                <dd className="sbx-mono m-0">{detail.data.path}</dd>
              </div>
            ) : null}
            {detail.data.protocol ? (
              <div className="flex gap-2">
                <dt className="text-fg-muted">
                  {t('approvals.protocolLabel')}
                </dt>
                <dd className="m-0">{detail.data.protocol}</dd>
              </div>
            ) : null}
            {detail.data.resourceType ? (
              <div className="flex gap-2">
                <dt className="text-fg-muted">
                  {t('approvals.resourceTypeLabel')}
                </dt>
                <dd className="m-0">{detail.data.resourceType}</dd>
              </div>
            ) : null}
            {detail.data.reason ? (
              <div className="flex gap-2">
                <dt className="text-fg-muted">{t('approvals.reasonLabel')}</dt>
                <dd className="m-0">
                  <ApprovalReason text={detail.data.reason} />
                </dd>
              </div>
            ) : null}
            {detail.data.createdAt ? (
              <div className="flex gap-2">
                <dt className="text-fg-muted">
                  {t('approvals.createdAtLabel')}
                </dt>
                <dd className="m-0">
                  {formatDateTime(new Date(detail.data.createdAt), {
                    lang: locale,
                  })}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {demo ? (
          <p role="status" className="sbx-muted m-0 text-md">
            {t('approvals.demoReadOnly')}
          </p>
        ) : null}

        {expired ? (
          <section
            role="alert"
            className="flex flex-col gap-2 rounded-sm border border-border bg-surface px-4 py-4"
          >
            <p className="m-0 font-medium text-md">
              {t('approvals.expiredTitle')}
            </p>
            <p className="m-0 text-md">{t('approvals.expiredText')}</p>
          </section>
        ) : submitError ? (
          <ApiErrorCard
            title={t('approvals.respondFailed')}
            error={submitError}
            namespaces={['network', 'operations']}
          />
        ) : null}

        {operation.data ? (
          <OperationSummary operation={operation.data} />
        ) : null}
      </div>
    </Dialog>
  )
}
