// Диалог проверки ключа (FR-SEC-05, T-3.8.1, F-04): выбор работающей
// песочницы, операция `secret.check` с шагами check → request → verdict
// и карточка вердикта с расшифровкой и рекомендацией. Настоящий ключ не
// покидает хранилище sbx — запрос из песочницы подставляет его сам.
// Использование: кнопка «Проверить» в строке пользовательского ключа
// на «Ключах» (цель env) и «Проверить ключ» в редакторе провайдера
// (цель provider).

import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  ErrorBody,
  KeyCheckBody,
  Operation,
  OperationStep,
} from '@/shared/api/contracts'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

/** Пространства имён для разбора кодов ошибок ядра */
const ISSUE_NAMESPACES = ['environment', 'common']

/** Что проверять: пользовательский ключ по имени переменной или провайдер */
export type KeyCheckTarget =
  { kind: 'env'; env: string } | { kind: 'provider'; provider: string }

export interface KeyCheckDialogProps {
  open: boolean
  onClose: () => void
  target: KeyCheckTarget
  /**
   * Действие вердикта invalid — «обновите значение»: переход к форме ключа.
   * На «Ключах» форма открывается с заполненными полями, в редакторе
   * провайдера закрывает диалог — привязка ключа видна рядом.
   */
  onEditKey?: () => void
}

function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

function isActiveStatus(status: Operation['status']): boolean {
  return status === 'queued' || status === 'running' || status === 'cancelling'
}

/** Имя цели проверки для заголовка и журнала операций */
function targetName(target: KeyCheckTarget): string {
  return target.kind === 'env' ? target.env : target.provider
}

function requestBody(target: KeyCheckTarget): KeyCheckBody {
  return target.kind === 'env'
    ? { env: target.env }
    : { provider: target.provider }
}

export function KeyCheckDialog({
  open,
  onClose,
  target,
  onEditKey,
}: KeyCheckDialogProps) {
  const { t, i18n } = useTranslation('environment')
  const lang = i18n.language
  const queryClient = useQueryClient()
  const sandboxes = useSandboxes()
  const name = targetName(target)

  const running = useMemo(
    () => (sandboxes.data ?? []).filter((item) => item.status === 'running'),
    [sandboxes.data],
  )

  const [sandbox, setSandbox] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null)
  const [checkError, setCheckError] = useState<ErrorBody | null>(null)

  const effectiveSandbox = running.some((item) => item.name === sandbox)
    ? sandbox
    : (running[0]?.name ?? '')

  const checkMutation = useMutation({
    mutationFn: (sandboxName: string) =>
      api.checkKey(sandboxName, requestBody(target)),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setCheckError(null)
    },
    onError: (error) => {
      setOperation(null)
      setCheckError(toErrorBody(error))
    },
  })

  const tracked = useSandboxOperation(operation)
  const currentOperation = tracked.current ?? operation
  const active =
    currentOperation !== null && isActiveStatus(currentOperation.status)
  const steps = currentOperation?.steps ?? []

  const verdictStep = steps.find((step) => step.id === 'verdict')
  const verdictDetail = (verdictStep?.detail ?? {}) as Record<string, unknown>
  const verdict =
    currentOperation?.status === 'succeeded' &&
    typeof verdictDetail.verdict === 'string'
      ? verdictDetail.verdict
      : null

  const httpCode = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value)
      ? formatNumber(value, { lang })
      : '—'

  // Пояснение к шагам: цель проверки и пропуск запроса без curl/переменной
  const stepNote = (step: OperationStep): string | null => {
    const detail = (step.detail ?? {}) as Record<string, unknown>
    if (step.id === 'check') {
      const info = detail.target
      if (info === null || typeof info !== 'object') return null
      const record = info as Record<string, unknown>
      const kind = typeof record.kind === 'string' ? record.kind : ''
      const targetText =
        typeof record.name === 'string' && record.name !== ''
          ? record.name
          : null
      if (targetText === null) return null
      return t('keys.check.details.check', {
        kind: t(`keys.check.kinds.${kind}`, { defaultValue: kind }),
        name: targetText,
      })
    }
    if (step.id === 'request' && step.status === 'skipped') {
      const reason = typeof detail.reason === 'string' ? detail.reason : ''
      return reason === ''
        ? null
        : t(`keys.check.skip.${reason}`, { defaultValue: reason })
    }
    return null
  }

  const start = () => {
    if (effectiveSandbox === '' || checkMutation.isPending || active) return
    setCheckError(null)
    checkMutation.mutate(effectiveSandbox)
  }

  const loading = sandboxes.isPending

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={t('keys.check.title', { name })}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('keys.check.close')}
          </Button>
          <div className="ml-auto flex items-center gap-2">
            {verdict === 'invalid' && onEditKey ? (
              <Button
                variant="primary"
                onClick={() => {
                  onClose()
                  onEditKey()
                }}
              >
                {t('keys.check.editKey')}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              loading={checkMutation.isPending}
              disabled={
                loading ||
                effectiveSandbox === '' ||
                active ||
                checkMutation.isPending
              }
              onClick={start}
            >
              {t('keys.check.start')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3" data-testid="key-check-dialog">
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('keys.check.intro')}
        </p>

        {loading ? (
          <p className="sbx-muted m-0 text-sm">{t('keys.loading')}</p>
        ) : running.length === 0 ? (
          <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('keys.check.noRunning')}
          </p>
        ) : (
          <Field
            label={t('keys.check.sandboxLabel')}
            hint={t('keys.check.sandboxHint')}
            className="max-w-xs"
          >
            <Select
              value={effectiveSandbox}
              disabled={active}
              onChange={(event) => setSandbox(event.target.value)}
            >
              {running.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {checkError ? (
          <ApiErrorCard
            title={t('keys.check.failed')}
            error={checkError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}

        {currentOperation ? (
          <div className="flex flex-col gap-2">
            {active ? (
              <p role="status" className="m-0 text-sm text-fg-muted">
                {t('keys.check.running')}
              </p>
            ) : null}
            <OperationSummary
              operation={currentOperation}
              stepNote={(step) => {
                const note = stepNote(step)
                return note === null ? undefined : (
                  <span className="sbx-muted block text-sm">{note}</span>
                )
              }}
            />
          </div>
        ) : null}

        {verdict ? (
          <section
            aria-label={t('keys.check.verdictTitle')}
            className="flex flex-col gap-2 rounded-xs border border-border-subtle p-3"
            data-testid="key-check-verdict"
          >
            <h4 className="m-0 text-sm font-medium">
              {t('keys.check.verdictTitle')}
            </h4>
            {verdict === 'ok' ? (
              <p role="status" className="m-0 text-sm text-success">
                {t('keys.check.verdicts.ok', {
                  code: httpCode(verdictDetail.httpCode),
                })}
              </p>
            ) : null}
            {verdict === 'invalid' ? (
              <p role="alert" className="m-0 max-w-[70ch] text-sm">
                {t('keys.check.verdicts.invalid')}
              </p>
            ) : null}
            {verdict === 'unresolved' ? (
              <div className="flex flex-col gap-1">
                <p role="alert" className="m-0 max-w-[70ch] text-sm">
                  {t('keys.check.verdicts.unresolved')}
                </p>
                {effectiveSandbox !== '' ? (
                  <Link
                    to="/sandboxes/$name"
                    params={{ name: effectiveSandbox }}
                    search={{ tab: 'certificates' }}
                    className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
                  >
                    {t('keys.check.openTls')}
                  </Link>
                ) : null}
              </div>
            ) : null}
            {verdict === 'network' ? (
              <div className="flex flex-col gap-1">
                <p role="alert" className="m-0 max-w-[70ch] text-sm">
                  {t('keys.check.verdicts.network')}
                </p>
                {effectiveSandbox !== '' ? (
                  <Link
                    to="/sandboxes/$name"
                    params={{ name: effectiveSandbox }}
                    search={{ tab: 'network' }}
                    className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
                  >
                    {t('keys.check.openNetwork')}
                  </Link>
                ) : null}
              </div>
            ) : null}
            {verdict === 'unknown' ? (
              // Причина пропуска запроса объясняется у шага request (см. stepNote)
              <p role="alert" className="m-0 max-w-[70ch] text-sm">
                {t('keys.check.verdicts.unknown', {
                  code: httpCode(verdictDetail.httpCode),
                })}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    </Dialog>
  )
}
