// Диалог проверки соединения хранилища (SC-31, T-3.1.11, FR-REG-04/10):
// подаёт операцию `store.check` (202), опрашивает её до терминального статуса
// и показывает шаги dns, tls, auth, catalog с пояснениями и подсказками из
// detail (коды переводятся через common/operations). Ошибка запуска и ошибка
// операции — карточкой с переводом кода; «Проверить снова» запускает проверку
// заново.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { i18n as I18nInstance } from 'i18next'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, applyOperation, isActiveOperationStatus } from '@/shared/api'
import { useTrackedOperation } from '@/shared/api/queries'
import type {
  ErrorBody,
  Operation,
  OperationStep,
  Params,
  StoreSummary,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip, StepChip } from '@/features/operations/status'
import { hintText, messageText } from '@/features/shell/message-text'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'

import { storesErrorBody, unknownStoreOperationError } from './error-body'

const CHECK_STEP_IDS = ['dns', 'tls', 'auth', 'catalog'] as const
const ISSUE_NAMESPACES = ['stores', 'network', 'common']

/** Параметры пояснения шага: detail.params или плоские поля detail */
function detailParams(detail: Record<string, unknown>): Params {
  const result: Record<string, unknown> = {}
  const nested = detail.params
  if (nested !== null && typeof nested === 'object' && !Array.isArray(nested)) {
    for (const [key, value] of Object.entries(
      nested as Record<string, unknown>,
    )) {
      if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        result[key] = value
      }
    }
  }
  for (const [key, value] of Object.entries(detail)) {
    if (key === 'code' || key === 'hint' || key === 'params') continue
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      result[key] = value
    }
  }
  return result as Params
}

function stepTitle(step: OperationStep, i18n: I18nInstance): string {
  if ((CHECK_STEP_IDS as readonly string[]).includes(step.id)) {
    return messageText(i18n, {
      code: `step.store.check.${step.id}`,
      params: {},
    })
  }
  if (step.title?.code) {
    return messageText(i18n, step.title)
  }
  return step.id
}

function stepExplanation(
  step: OperationStep,
  i18n: I18nInstance,
): { explanation: string | null; hint: string | null } {
  const detail = (step.detail ?? {}) as Record<string, unknown>
  const code = typeof detail.code === 'string' ? detail.code : ''
  const explanation =
    code !== ''
      ? messageText(i18n, { code, params: detailParams(detail) })
      : null
  const hintCode = typeof detail.hint === 'string' ? detail.hint : ''
  const hint = hintCode !== '' ? hintText(i18n, hintCode) : null
  return { explanation, hint }
}

export interface StoreCheckDialogProps {
  store: StoreSummary
  onClose: () => void
  /** Перейти к правке хранилища; без обработчика кнопки нет */
  onEdit?: (store: StoreSummary) => void
  /** Итог проверки: операция дошла до терминального статуса (истина — успех) */
  onFinished?: (ok: boolean) => void
}

export function StoreCheckDialog({
  store,
  onClose,
  onEdit,
  onFinished,
}: StoreCheckDialogProps) {
  const { t, i18n } = useTranslation(['stores', 'common'])
  const queryClient = useQueryClient()
  const [operation, setOperation] = useState<Operation | null>(null)
  const [submitting, setSubmitting] = useState(true)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const requestRef = useRef(0)

  const runCheck = useCallback(async () => {
    requestRef.current += 1
    const requestId = requestRef.current
    setSubmitting(true)
    setSubmitError(null)
    setOperation(null)
    try {
      const next = await api.checkStore(store.id)
      if (requestRef.current !== requestId) return
      applyOperation(queryClient, next)
      setOperation(next)
    } catch (error) {
      if (requestRef.current !== requestId) return
      setOperation(null)
      setSubmitError(storesErrorBody(error))
    } finally {
      if (requestRef.current === requestId) setSubmitting(false)
    }
  }, [queryClient, store.id])

  // Автозапуск при открытии: без синхронных setState в теле эффекта ответ
  // проверки применяется после await; при размонтировании он игнорируется.
  useEffect(() => {
    requestRef.current += 1
    const requestId = requestRef.current
    let cancelled = false
    api
      .checkStore(store.id)
      .then((next) => {
        if (cancelled || requestRef.current !== requestId) return
        applyOperation(queryClient, next)
        setOperation(next)
      })
      .catch((error: unknown) => {
        if (cancelled || requestRef.current !== requestId) return
        setOperation(null)
        setSubmitError(storesErrorBody(error))
      })
      .finally(() => {
        if (!cancelled && requestRef.current === requestId) {
          setSubmitting(false)
        }
      })
    return () => {
      cancelled = true
      requestRef.current += 1
    }
  }, [queryClient, store.id])

  const opId = operation?.id ?? null
  const initialActive =
    operation !== null && isActiveOperationStatus(operation.status)
  const tracked = useTrackedOperation(initialActive ? opId : null)

  const current = operation ? (tracked.data ?? operation) : null
  const active = current !== null && isActiveOperationStatus(current.status)
  const onFinishedRef = useRef(onFinished)
  const finishedRef = useRef<string | null>(null)
  useEffect(() => {
    onFinishedRef.current = onFinished
  })
  // Итог проверки сообщается один раз на операцию: повторная проверка — новый id
  useEffect(() => {
    if (current === null || active) return
    if (finishedRef.current === current.id) return
    finishedRef.current = current.id
    onFinishedRef.current?.(current.status === 'succeeded')
  }, [current, active])
  const steps = current?.steps ?? []
  const showLoading =
    submitting || (current !== null && active && steps.length === 0)
  const operationError =
    current?.status === 'failed'
      ? (current.error ??
        unknownStoreOperationError(
          `store check operation ${current.id} finished with status ${current.status}`,
        ))
      : null

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('check.title', { title: store.title || store.id })}
      size="md"
      onPrimary={() => {
        if (!submitting && !active) void runCheck()
      }}
      footer={
        <>
          {onEdit ? (
            <Button
              variant="secondary"
              className="mr-auto"
              onClick={() => onEdit(store)}
            >
              {t('list.edit')}
            </Button>
          ) : null}
          <Button variant="secondary" onClick={onClose}>
            {t('check.close')}
          </Button>
          <Button
            variant="primary"
            loading={submitting}
            disabled={submitting || active}
            onClick={() => void runCheck()}
          >
            {t('check.recheck')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {submitError ? (
          <ApiErrorCard
            title={t('check.failedTitle')}
            error={submitError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}

        {showLoading ? (
          <p role="status" className="sbx-muted m-0 text-md">
            {t('check.loading')}
          </p>
        ) : null}

        {current ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-md">
              <span className="font-medium">
                {messageText(i18n, current.title)}
              </span>
              <StatusChip status={current.status} />
              <Link
                to="/operations/$id"
                params={{ id: current.id }}
                className="text-sm underline underline-offset-2 hover:text-fg-muted"
              >
                {t('check.openLog')}
              </Link>
            </div>

            {steps.length > 0 ? (
              <ol
                aria-label={t('check.stepsLabel')}
                className="m-0 flex list-none flex-col gap-2 p-0"
              >
                {steps.map((step) => {
                  const { explanation, hint } = stepExplanation(step, i18n)
                  return (
                    <li
                      key={step.id}
                      data-step-id={step.id}
                      className="flex flex-col gap-1 rounded-xs border border-border p-2.5 text-sm"
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <StepChip status={step.status} />
                        <span className="font-medium text-fg">
                          {stepTitle(step, i18n)}
                        </span>
                      </span>
                      {explanation ? (
                        <span className="text-fg-muted">{explanation}</span>
                      ) : null}
                      {hint ? (
                        <span className="text-fg-muted">{hint}</span>
                      ) : null}
                    </li>
                  )
                })}
              </ol>
            ) : null}

            {operationError ? (
              <ApiErrorCard
                title={t('check.operationFailed')}
                error={operationError}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}

            {current.status === 'interrupted' ? (
              <p role="alert" className="m-0 text-md text-danger">
                {t('check.interrupted')}
              </p>
            ) : null}

            {current.status === 'interrupted' && current.error ? (
              <ApiErrorCard
                title={t('check.operationFailed')}
                error={current.error}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
