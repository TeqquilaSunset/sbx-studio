// Панель «Нужен ключ» (T-3.14.8, FR-PRF-16, SC-36): запуск остановился
// ошибкой provider.key_missing с подсказкой add_key — показываем провайдера и
// переменную из паспорта, маскированное поле ключа и «Записать и запустить».
// Ключ пишется операцией secret.set (значение только в теле запроса и памяти
// формы, после отправки поле очищается), затем запуск подаётся заново тем же
// действием, что и в начале. После успешного запуска ключ проверяется запросом
// из песочницы (secret.check): 200 — работает, 401 — не подошёл (поле снова,
// повторная запись и повторная проверка), 403 — домен закрыт сетью. Сбой
// проверки показывается карточкой, не скрывая успешный запуск.

import { useEffect, useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  api,
  applyOperation,
  toErrorBody,
  unknownOperationError,
  waitForOperation,
} from '@/shared/api'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import {
  providerSecretHost,
  useProviderCards,
} from '@/features/providers/use-providers'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

const ISSUE_NAMESPACES = ['runs', 'environment', 'network', 'common']

type Busy = 'write' | 'launch' | 'check' | null
type VerdictKind = 'ok' | 'invalid' | 'network' | 'unresolved' | 'unknown'
type ErrorStage = 'write' | 'launch' | 'check'

interface KeyNeededVerdict {
  verdict: VerdictKind
  httpCode: number | null
}

interface KeyNeededError {
  stage: ErrorStage
  body: ErrorBody
}

export interface KeyNeededPanelProps {
  /** Имя провайдера из ошибки запуска */
  provider: string
  /** Имя переменной ключа из ошибки запуска */
  env: string
  /** Заново подать запуск (то же действие, что и в начале); отказ — исключением */
  relaunch: () => Promise<Operation>
}

function verdictOf(operation: Operation): KeyNeededVerdict {
  const step = operation.steps?.find((item) => item.id === 'verdict')
  const detail = (step?.detail ?? {}) as Record<string, unknown>
  const raw = typeof detail.verdict === 'string' ? detail.verdict : ''
  const verdict: VerdictKind =
    raw === 'ok' ||
    raw === 'invalid' ||
    raw === 'network' ||
    raw === 'unresolved'
      ? raw
      : 'unknown'
  const httpCode = typeof detail.httpCode === 'number' ? detail.httpCode : null
  return { verdict, httpCode }
}

function sandboxOf(operation: Operation): string {
  const done = operation.steps?.find((step) => step.id === 'done')
  const detail = (done?.detail ?? {}) as Record<string, unknown>
  if (typeof detail.sandbox === 'string' && detail.sandbox !== '') {
    return detail.sandbox
  }
  const object = operation.object ?? ''
  const [first = ''] = object.split(':')
  return first !== '' ? first : object
}

function failedOperationBody(
  operation: Operation,
  stage: ErrorStage,
): ErrorBody {
  const fallback =
    stage === 'write'
      ? `secret set operation ${operation.id} finished with status ${operation.status}`
      : stage === 'launch'
        ? `launch operation ${operation.id} finished with status ${operation.status}`
        : `key check operation ${operation.id} finished with status ${operation.status}`
  return operation.error ?? unknownOperationError(fallback)
}

export function KeyNeededPanel({
  provider,
  env,
  relaunch,
}: KeyNeededPanelProps) {
  const { t, i18n } = useTranslation(['runs', 'environment', 'common'])
  const lang = i18n.language
  const titleId = useId()
  const queryClient = useQueryClient()
  const providers = useProviderCards()
  const card =
    (providers.data ?? []).find((item) => item.name === provider) ?? null
  const host = card === null ? '' : providerSecretHost(card)

  const [value, setValue] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [busy, setBusy] = useState<Busy>(null)
  const [launched, setLaunched] = useState(false)
  const [sandbox, setSandbox] = useState('')
  const [verdict, setVerdict] = useState<KeyNeededVerdict | null>(null)
  const [error, setError] = useState<KeyNeededError | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(
    () => () => {
      abortRef.current?.abort()
    },
    [],
  )

  const showForm = verdict === null || verdict.verdict === 'invalid'
  useEffect(() => {
    if (showForm && busy === null) inputRef.current?.focus()
  }, [showForm, busy])

  const valueError =
    attempted && value.trim() === '' ? t('keyNeeded.valueRequired') : undefined
  const providerMissing =
    !providers.isPending && !providers.isError && host === ''

  const submit = async () => {
    if (busy !== null) return
    if (host === '' || value.trim() === '') {
      setAttempted(true)
      return
    }
    setAttempted(false)
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    let stage: ErrorStage = 'write'
    setBusy('write')
    try {
      const submittedSecret = await api.setSecret(
        { hosts: [host], env, source: 'value' },
        value,
      )
      // Значение отправлено — в состоянии формы его больше не держим
      setValue('')
      const finishedSecret = await waitForOperation(submittedSecret, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      applyOperation(queryClient, finishedSecret)
      if (finishedSecret.status !== 'succeeded') {
        setError({
          stage: 'write',
          body: failedOperationBody(finishedSecret, 'write'),
        })
        return
      }
      if (!launched) {
        stage = 'launch'
        setBusy('launch')
        const submittedLaunch = await relaunch()
        applyOperation(queryClient, submittedLaunch)
        const finishedLaunch = await waitForOperation(submittedLaunch, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        applyOperation(queryClient, finishedLaunch)
        if (finishedLaunch.status !== 'succeeded') {
          setError({
            stage: 'launch',
            body: failedOperationBody(finishedLaunch, 'launch'),
          })
          return
        }
        const name = sandboxOf(finishedLaunch)
        setSandbox(name)
        setLaunched(true)
        stage = 'check'
        setBusy('check')
        const submittedCheck = await api.checkKey(name, { provider })
        const finishedCheck = await waitForOperation(submittedCheck, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        applyOperation(queryClient, finishedCheck)
        if (finishedCheck.status !== 'succeeded') {
          setError({
            stage: 'check',
            body: failedOperationBody(finishedCheck, 'check'),
          })
          return
        }
        setVerdict(verdictOf(finishedCheck))
        return
      }
      stage = 'check'
      setBusy('check')
      const submittedCheck = await api.checkKey(sandbox, { provider })
      const finishedCheck = await waitForOperation(submittedCheck, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      applyOperation(queryClient, finishedCheck)
      if (finishedCheck.status !== 'succeeded') {
        setError({
          stage: 'check',
          body: failedOperationBody(finishedCheck, 'check'),
        })
        return
      }
      setVerdict(verdictOf(finishedCheck))
    } catch (cause) {
      if (controller.signal.aborted) return
      setError({ stage, body: toErrorBody(cause) })
    } finally {
      if (!controller.signal.aborted) setBusy(null)
    }
  }

  const codeText =
    verdict !== null && verdict.httpCode !== null
      ? formatNumber(verdict.httpCode, { lang })
      : '—'

  const busyText =
    busy === 'write'
      ? t('keyNeeded.writing')
      : busy === 'launch'
        ? t('keyNeeded.launching')
        : busy === 'check'
          ? t('keyNeeded.checking')
          : null

  return (
    <section
      aria-labelledby={titleId}
      data-testid="key-needed-panel"
      className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-4"
      onKeyDown={(event) => {
        if (
          event.key === 'Enter' &&
          (event.ctrlKey || event.metaKey) &&
          showForm &&
          host !== ''
        ) {
          event.preventDefault()
          void submit()
        }
      }}
    >
      <h3 id={titleId} className="m-0 text-md font-medium">
        {t('keyNeeded.title', { provider, env })}
      </h3>
      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('keyNeeded.hint')}
      </p>

      {verdict !== null ? (
        <section
          aria-label={t('keyNeeded.verdictTitle')}
          data-testid="key-needed-verdict"
          className="flex flex-col gap-2 rounded-xs border border-border-subtle p-3"
        >
          <h4 className="m-0 text-sm font-medium">
            {t('keyNeeded.verdictTitle')}
          </h4>
          {verdict.verdict === 'ok' ? (
            <p role="status" className="m-0 text-sm text-success">
              {t('keyNeeded.verdict.ok', { code: codeText })}
            </p>
          ) : null}
          {verdict.verdict === 'invalid' ? (
            <p role="alert" className="m-0 max-w-[70ch] text-sm">
              {t('keyNeeded.verdict.invalid')}
            </p>
          ) : null}
          {verdict.verdict === 'network' ? (
            <div className="flex flex-col gap-1">
              <p role="alert" className="m-0 max-w-[70ch] text-sm">
                {t('keyNeeded.verdict.network')}
              </p>
              {sandbox !== '' ? (
                <Link
                  to="/sandboxes/$name"
                  params={{ name: sandbox }}
                  search={{ tab: 'network' }}
                  className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
                >
                  {t('keyNeeded.openNetwork')}
                </Link>
              ) : null}
            </div>
          ) : null}
          {verdict.verdict === 'unresolved' ? (
            <div className="flex flex-col gap-1">
              <p role="alert" className="m-0 max-w-[70ch] text-sm">
                {t('keyNeeded.verdict.unresolved')}
              </p>
              {sandbox !== '' ? (
                <Link
                  to="/sandboxes/$name"
                  params={{ name: sandbox }}
                  search={{ tab: 'certificates' }}
                  className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
                >
                  {t('keyNeeded.openTls')}
                </Link>
              ) : null}
            </div>
          ) : null}
          {verdict.verdict === 'unknown' ? (
            <p role="alert" className="m-0 max-w-[70ch] text-sm">
              {t('keyNeeded.verdict.unknown', { code: codeText })}
            </p>
          ) : null}
        </section>
      ) : null}

      {providers.isPending ? (
        <p role="status" className="sbx-muted m-0 text-sm">
          {t('keyNeeded.providersLoading')}
        </p>
      ) : null}
      {providers.isError ? (
        <ApiErrorCard
          title={t('keyNeeded.providersFailed')}
          error={toErrorBody(providers.error)}
          namespaces={ISSUE_NAMESPACES}
          onRetry={() => void providers.refetch()}
        />
      ) : null}
      {providerMissing ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="m-0 max-w-[70ch] text-sm">
            {t('keyNeeded.providerMissing', { provider })}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void providers.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : null}

      {showForm && card !== null && host !== '' ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Field label={t('keyNeeded.valueLabel')} error={valueError}>
            <Input
              ref={inputRef}
              type="password"
              mono
              autoComplete="new-password"
              spellCheck={false}
              value={value}
              disabled={busy !== null}
              aria-invalid={valueError ? true : undefined}
              onChange={(event) => setValue(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              variant="primary"
              loading={busy !== null}
              disabled={busy !== null}
            >
              {launched ? t('keyNeeded.resubmit') : t('keyNeeded.submit')}
            </Button>
            {busyText !== null ? (
              <span role="status" className="sbx-muted text-sm">
                {busyText}
              </span>
            ) : null}
          </div>
        </form>
      ) : null}

      {busyText !== null && !showForm ? (
        <p role="status" className="sbx-muted m-0 text-sm">
          {busyText}
        </p>
      ) : null}

      {error !== null ? (
        <ApiErrorCard
          title={
            error.stage === 'write'
              ? t('keyNeeded.writeFailed')
              : error.stage === 'launch'
                ? t('keyNeeded.launchFailed')
                : t('keyNeeded.checkFailed')
          }
          error={error.body}
          namespaces={ISSUE_NAMESPACES}
        />
      ) : null}
    </section>
  )
}
