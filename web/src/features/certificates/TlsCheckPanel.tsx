// Блок «Проверка TLS» вкладки «Сертификаты» карточки песочницы (SC-26,
// FR-CRT-08/11, T-2.7.18): выбор провайдера с адресом, запуск операции
// cert.tls_check, шаги с пояснениями и итог по вердикту с действием.
// Установка сертификата из итога использует существующую операцию
// cert.install; хранилище сертификатов ОС приложение не изменяет и
// показывает инструкцию для ручной установки.

import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, CircleAlert, CircleDot } from 'lucide-react'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  OperationStep,
  ProviderView,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { messageText } from '@/features/shell/message-text'
import { ErrorCard } from '@/features/shell/states'
import { formatDate, formatNumber } from '@/shared/lib/format'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

const ISSUE_NAMESPACES = ['certificates', 'common']
const PROVIDERS_QUERY_KEY = ['tls', 'providers'] as const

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

/** Адрес провайдера в виде host:port с портом по умолчанию для схемы */
function endpointTarget(endpoint: string, lang: string): string {
  try {
    const url = new URL(endpoint)
    const scheme = url.protocol.replace(':', '')
    const parsedPort =
      url.port !== ''
        ? Number(url.port)
        : scheme === 'https'
          ? 443
          : scheme === 'http'
            ? 80
            : null
    const host = url.hostname
    if (parsedPort === null || !Number.isFinite(parsedPort)) return host
    return `${host}:${formatNumber(parsedPort, { lang })}`
  } catch {
    return endpoint
  }
}

export interface TlsCheckPanelProps {
  sandbox: string
  state: string
}

export function TlsCheckPanel({ sandbox, state }: TlsCheckPanelProps) {
  const { t, i18n } = useTranslation(['certificates', 'operations', 'common'])
  const lang = i18n.language
  const queryClient = useQueryClient()
  const demo = useSystemStatus().data?.demo === true
  const stopped = state !== '' && state !== 'running'

  const providersQuery = useQuery({
    queryKey: PROVIDERS_QUERY_KEY,
    queryFn: () => api.listProviders(),
  })
  const providers = useMemo<ProviderView[]>(
    () =>
      (providersQuery.data ?? []).filter(
        (provider) => provider.endpoint.trim() !== '',
      ),
    [providersQuery.data],
  )

  const [selected, setSelected] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null)
  const [checkError, setCheckError] = useState<ErrorBody | null>(null)

  const effectiveProvider = providers.some(
    (provider) => provider.name === selected,
  )
    ? selected
    : (providers[0]?.name ?? '')
  const selectedProvider =
    providers.find((provider) => provider.name === effectiveProvider) ?? null

  const checkMutation = useMutation({
    mutationFn: (provider: string) => api.tlsCheck(sandbox, provider),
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
  const certificate =
    typeof verdictDetail.certificate === 'string' &&
    verdictDetail.certificate !== ''
      ? verdictDetail.certificate
      : null
  const chainVerifiedAt =
    typeof verdictDetail.chainVerifiedAt === 'string'
      ? verdictDetail.chainVerifiedAt
      : null

  // Установка сертификата из итогового блока — та же операция cert.install.
  const [installOperation, setInstallOperation] = useState<Operation | null>(
    null,
  )
  const [installTarget, setInstallTarget] = useState<string | null>(null)
  const [installError, setInstallError] = useState<ErrorBody | null>(null)
  const [installedName, setInstalledName] = useState<string | null>(null)

  const installMutation = useMutation({
    mutationFn: (name: string) => api.installCertificate(sandbox, name),
    onSuccess: (next, name) => {
      applyOperation(queryClient, next)
      setInstallOperation(next)
      setInstallTarget(name)
      setInstallError(null)
      setInstalledName(null)
    },
    onError: (error) => {
      setInstallError(toErrorBody(error))
    },
  })

  const installTracked = useSandboxOperation(installOperation, (done) => {
    void queryClient.invalidateQueries({
      queryKey: ['sandboxes', 'certificates', sandbox],
    })
    if (done.status === 'succeeded') {
      setInstalledName(installTarget)
    } else if (done.status === 'failed' && done.error) {
      setInstallError(done.error)
    }
  })
  const installing = installMutation.isPending || installTracked.active

  const startCheck = () => {
    if (
      stopped ||
      effectiveProvider === '' ||
      checkMutation.isPending ||
      active
    )
      return
    setCheckError(null)
    // Новый запуск проверки сбрасывает прошлый итог установки.
    setInstallError(null)
    setInstalledName(null)
    checkMutation.mutate(effectiveProvider)
  }

  const installCertificate = (name: string) => {
    if (installing) return
    setInstallError(null)
    setInstalledName(null)
    installMutation.mutate(name)
  }

  // Предложение установить центр в песочницу: для вердикта fix_sandbox и —
  // если в песочнице не хватило именно центра — рядом с инструкцией для хоста.
  const renderInstallOffer = () =>
    certificate ? (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            loading={installing}
            disabled={installing || demo}
            onClick={() => installCertificate(certificate)}
          >
            {installing
              ? t('tls.verdict.installing')
              : t('tls.verdict.install', { name: certificate })}
          </Button>
        </div>
        {demo ? (
          <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('sandboxTab.demo')}
          </p>
        ) : null}
        {installError ? (
          <ApiErrorCard
            title={t('tls.verdict.installFailed')}
            error={installError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}
        {installedName === certificate ? (
          <p role="status" className="m-0 text-sm text-success">
            {t('tls.verdict.installed', { name: certificate })}
          </p>
        ) : null}
      </div>
    ) : (
      <div className="flex flex-col gap-1">
        <p className="m-0 max-w-[70ch] text-sm">
          {t('tls.verdict.fixSandboxNoCert')}
        </p>
        <Link
          to="/environment/certificates"
          className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
        >
          {t('tls.verdict.openCertificates')}
        </Link>
      </div>
    )

  const dateText = (value: unknown): string => {
    if (typeof value !== 'string' || value === '') return '—'
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return value
    return formatDate(date, { lang })
  }

  const numberText = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value)
      ? formatNumber(value, { lang })
      : '—'

  const reasonText = (value: unknown): string => {
    if (typeof value !== 'string' || value === '') return ''
    return t(`tls.reasons.${value}`, { defaultValue: value })
  }

  const sourceText = (value: unknown): string => {
    if (typeof value !== 'string' || value === '') return ''
    return t(`tls.sources.${value}`, { defaultValue: value })
  }

  const stepDetail = (step: OperationStep): string | null => {
    const detail = (step.detail ?? {}) as Record<string, unknown>
    switch (step.id) {
      case 'check': {
        const host = typeof detail.host === 'string' ? detail.host : ''
        if (host === '') return null
        return t('tls.details.check', {
          provider: typeof detail.provider === 'string' ? detail.provider : '',
          host,
          port: numberText(detail.port),
          scheme: typeof detail.scheme === 'string' ? detail.scheme : '',
        })
      }
      case 'resolve': {
        if (step.status === 'skipped') return reasonText(detail.reason)
        if (detail.resolved === true) {
          const addresses = Array.isArray(detail.addresses)
            ? detail.addresses.map(String).join(', ')
            : ''
          return t('tls.details.resolveOk', { addresses })
        }
        return t('tls.details.resolveFailed', {
          error: typeof detail.error === 'string' ? detail.error : '',
        })
      }
      case 'host': {
        if (detail.ok === true) {
          return t('tls.details.hostTrusted', {
            subject: typeof detail.subject === 'string' ? detail.subject : '—',
            issuer: typeof detail.issuer === 'string' ? detail.issuer : '—',
            date: dateText(detail.notAfter),
          })
        }
        if (detail.trusted === false) {
          return t('tls.details.hostUntrusted', {
            subject: typeof detail.subject === 'string' ? detail.subject : '—',
            date: dateText(detail.notAfter),
            message: typeof detail.message === 'string' ? detail.message : '',
          })
        }
        return t('tls.details.hostError', {
          error: typeof detail.error === 'string' ? detail.error : '',
        })
      }
      case 'rule': {
        if (step.status === 'skipped') return reasonText(detail.reason)
        const resource =
          typeof detail.resource === 'string' ? detail.resource : ''
        if (detail.granted === true) {
          return t('tls.details.ruleGranted', {
            resource,
            source: sourceText(detail.source),
          })
        }
        return t('tls.details.ruleNotGranted', { resource })
      }
      case 'sandbox': {
        if (step.status === 'skipped') return reasonText(detail.reason)
        if (detail.ok === true) {
          return t('tls.details.sandboxOk', {
            code: numberText(detail.httpCode),
          })
        }
        if (detail.reason === 'policy') {
          return t('tls.details.sandboxPolicy')
        }
        if (detail.reason === 'network') {
          return t('tls.details.sandboxNetwork', {
            exitCode: numberText(detail.exitCode),
            message: typeof detail.message === 'string' ? detail.message : '',
          })
        }
        return t('tls.details.sandboxTls', {
          reason: reasonText(detail.reason),
          message: typeof detail.message === 'string' ? detail.message : '',
        })
      }
      case 'chain': {
        if (step.status === 'skipped') {
          const reason = reasonText(detail.reason)
          const message =
            typeof detail.message === 'string' ? detail.message : ''
          return message === ''
            ? reason
            : t('tls.details.chainSkipped', { reason, message })
        }
        const proxy = typeof detail.proxy === 'string' ? detail.proxy : ''
        if (detail.same === true) {
          return t('tls.details.chainSame', {
            proxy,
            directIssuer:
              typeof detail.directIssuer === 'string'
                ? detail.directIssuer
                : '',
          })
        }
        return t('tls.details.chainDiffers', {
          proxy,
          directIssuer:
            typeof detail.directIssuer === 'string' ? detail.directIssuer : '',
          proxyIssuer:
            typeof detail.proxyIssuer === 'string' ? detail.proxyIssuer : '',
        })
      }
      case 'agent': {
        if (step.status === 'skipped') return reasonText(detail.reason)
        if (detail.ok === true) {
          return t('tls.details.agentOk', {
            code: numberText(detail.httpCode),
          })
        }
        return t('tls.details.agentError', {
          reason: reasonText(detail.reason),
          code: typeof detail.code === 'string' ? detail.code : '',
          message: typeof detail.message === 'string' ? detail.message : '',
        })
      }
      case 'verdict': {
        if (typeof detail.verdict !== 'string') return null
        return t(`tls.verdicts.${detail.verdict}`, {
          defaultValue: detail.verdict,
        })
      }
      default:
        return null
    }
  }

  const heading = selectedProvider
    ? t('tls.title', {
        provider: selectedProvider.name,
        target: endpointTarget(selectedProvider.endpoint, lang),
        sandbox,
      })
    : t('tls.titleNoProvider', { sandbox })

  return (
    <section
      aria-label={t('tls.titleNoProvider', { sandbox })}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
      data-testid="tls-check-panel"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="m-0 flex-1 text-md font-medium">{heading}</h3>
        <Button
          variant="secondary"
          size="sm"
          disabled={
            stopped ||
            selectedProvider === null ||
            active ||
            checkMutation.isPending
          }
          loading={checkMutation.isPending}
          onClick={startCheck}
        >
          {t('tls.start')}
        </Button>
      </div>

      {stopped ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('tls.stopped', { name: sandbox })}
        </p>
      ) : null}

      {providersQuery.isPending ? (
        <p className="sbx-muted m-0 text-sm">{t('tls.loadingProviders')}</p>
      ) : providersQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="m-0 text-sm text-danger">
            {t('tls.providersFailed')}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void providersQuery.refetch()}
          >
            {t('tls.loadProviders')}
          </Button>
        </div>
      ) : providers.length === 0 ? (
        <div className="flex flex-col gap-1">
          <p className="sbx-muted m-0 text-sm">{t('tls.providerEmpty')}</p>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('tls.providerEmptyHint')}
          </p>
        </div>
      ) : (
        <Field label={t('tls.providerLabel')} hint={t('tls.providerHint')}>
          <Select
            value={effectiveProvider}
            disabled={stopped || active}
            onChange={(event) => setSelected(event.target.value)}
          >
            {providers.map((provider) => (
              <option key={provider.name} value={provider.name}>
                {provider.name} · {endpointTarget(provider.endpoint, lang)}
              </option>
            ))}
          </Select>
        </Field>
      )}

      {checkError ? (
        <ApiErrorCard
          title={t('tls.operationFailed')}
          error={checkError}
          namespaces={ISSUE_NAMESPACES}
        />
      ) : null}

      {currentOperation ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">
              {messageText(i18n, currentOperation.title)}
            </span>
            <span className="sbx-muted text-xs">
              {t(`operations:status.${currentOperation.status}`)}
            </span>
            <Link
              to="/operations/$id"
              params={{ id: currentOperation.id }}
              className="text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('certificates:sandboxTab.openLog')}
            </Link>
          </div>

          {steps.length > 0 ? (
            <ol
              aria-label={t('tls.stepsAria')}
              className="m-0 flex list-none flex-col p-0"
              data-testid="tls-steps"
            >
              {steps.map((step) => {
                const detail = stepDetail(step)
                const runningStep = step.status === 'running'
                const skipped = step.status === 'skipped'
                return (
                  <li
                    key={step.id}
                    data-step-id={step.id}
                    data-step-status={step.status}
                    className={cn(
                      'grid grid-cols-[16px_minmax(0,1fr)] items-baseline gap-3 border-b border-border-subtle py-1.5 last:border-b-0',
                      step.status === 'pending' && 'text-fg-muted',
                      skipped && 'text-fg-muted',
                      step.status === 'failed' && 'font-medium',
                    )}
                  >
                    <span aria-hidden className="flex-none translate-y-0.5">
                      {step.status === 'succeeded' ? (
                        <span className="flex size-4 items-center justify-center rounded-full bg-success text-surface">
                          <Check className="size-3" />
                        </span>
                      ) : step.status === 'failed' ? (
                        <span className="flex size-4 items-center justify-center rounded-full bg-danger text-surface">
                          <CircleAlert className="size-3" />
                        </span>
                      ) : runningStep ? (
                        <span className="block size-4 animate-spin rounded-full border-2 border-accent border-r-transparent" />
                      ) : skipped ? (
                        <CircleDot className="size-4 text-fg-muted" />
                      ) : (
                        <span className="block size-4 rounded-full border-[1.5px] border-fg-muted" />
                      )}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm">
                        {messageText(i18n, step.title)}
                        <span className="sbx-muted ml-2 text-xs">
                          {t(`operations:stepStatus.${step.status}`)}
                        </span>
                      </span>
                      {detail ? (
                        <span className="sbx-muted block text-sm">
                          {detail}
                        </span>
                      ) : null}
                    </span>
                  </li>
                )
              })}
            </ol>
          ) : null}

          {currentOperation.status === 'failed' ? (
            <div className="flex flex-col gap-2">
              <p role="alert" className="m-0 text-sm font-medium text-danger">
                {t('tls.operationFailed')}
              </p>
              {currentOperation.error ? (
                <ErrorCard error={currentOperation.error} />
              ) : null}
            </div>
          ) : null}
          {currentOperation.status === 'interrupted' ? (
            <p role="status" className="m-0 text-sm">
              {t('tls.interrupted')}
            </p>
          ) : null}
        </div>
      ) : null}

      {verdict ? (
        <section
          aria-label={t('tls.verdictTitle')}
          className="flex flex-col gap-2 rounded-xs border border-border-subtle p-3"
        >
          <h4 className="m-0 text-sm font-medium">{t('tls.verdictTitle')}</h4>
          {verdict === 'ok' ? (
            <div className="flex flex-col gap-1">
              <p role="status" className="m-0 text-sm text-success">
                {t('tls.verdict.ok')}
              </p>
              {chainVerifiedAt === 'sandbox' ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('tls.verdict.okChainSandbox')}
                </p>
              ) : chainVerifiedAt === null ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('tls.verdict.okChainUnknown')}
                </p>
              ) : null}
            </div>
          ) : null}
          {verdict === 'fix_sandbox' ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 max-w-[70ch] text-sm">
                {t('tls.verdict.fixSandbox')}
              </p>
              {renderInstallOffer()}
            </div>
          ) : null}
          {verdict === 'fix_host' ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 max-w-[70ch] text-sm">
                {t('tls.verdict.fixHost')}
              </p>
              <p className="m-0 max-w-[70ch] text-sm">
                {t('tls.verdict.fixHostInstruction')}
              </p>
              <p className="m-0 max-w-[70ch] text-sm">
                {t('tls.verdict.fixHostWindowsTerminal')}
              </p>
              <code className="sbx-mono self-start rounded-xs border border-border bg-surface-2 px-2 py-1 text-xs">
                {t('tls.verdict.fixHostCommand')}
              </code>
              <p className="m-0 max-w-[70ch] text-sm">
                {t('tls.verdict.fixHostWindowsGui')}
              </p>
              {certificate ? (
                <div className="flex flex-col gap-2 border-t border-border-subtle pt-2">
                  <p className="m-0 max-w-[70ch] text-sm">
                    {t('tls.verdict.fixHostSandboxAlso', { name: certificate })}
                  </p>
                  {renderInstallOffer()}
                </div>
              ) : null}
            </div>
          ) : null}
          {verdict === 'fix_network' ? (
            <div className="flex flex-col gap-1">
              <p className="m-0 max-w-[70ch] text-sm">
                {t('tls.verdict.fixNetwork')}
              </p>
              <Link
                to="/sandboxes/$name"
                params={{ name: sandbox }}
                search={{ tab: 'network' }}
                className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
              >
                {t('tls.verdict.openNetwork')}
              </Link>
            </div>
          ) : null}
          {verdict === 'fix_name' ? (
            <p className="m-0 max-w-[70ch] text-sm">
              {t('tls.verdict.fixName')}
            </p>
          ) : null}
          {verdict === 'not_https' ? (
            <p className="m-0 max-w-[70ch] text-sm">
              {t('tls.verdict.notHttps')}
            </p>
          ) : null}
        </section>
      ) : null}
    </section>
  )
}
