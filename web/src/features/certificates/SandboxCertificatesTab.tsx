// Вкладка «Сертификаты» карточки песочницы (SC-06, FR-CRT-06/07/09):
// сертификаты из образа (builtin, inImage) и установленные вручную
// (manual, temporary — «до удаления песочницы»), установка из хранилища
// операцией cert.install и удаление операцией cert.uninstall. Остановленная
// песочница не поднимается; в демо меняющие действия скрыты с пояснением.

import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  SandboxCertificate,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { formatDate, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'
import { StatusBadge } from '@/shared/ui/status-badge'

import { TlsCheckPanel } from './TlsCheckPanel'

const ISSUE_NAMESPACES = ['certificates', 'common']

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

function certificateDate(
  entry: SandboxCertificate,
  lang: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const stamp = entry.certificate?.lastNotAfter
  if (!stamp) return ''
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return ''
  return t('expiry.until', { date: formatDate(date, { lang }) })
}

export interface SandboxCertificatesTabProps {
  sandbox: string
  state: string
  /** Имя образа библиотеки для ссылки «Включить в образ» (если известно) */
  imageId?: string | null
}

export function SandboxCertificatesTab({
  sandbox,
  state,
  imageId,
}: SandboxCertificatesTabProps) {
  const { t, i18n } = useTranslation(['certificates', 'common'])
  const lang = i18n.language
  const queryClient = useQueryClient()
  const demo = useSystemStatus().data?.demo === true
  const stopped = state !== '' && state !== 'running'
  const running = state === 'running'

  const query = useQuery({
    queryKey: ['sandboxes', 'certificates', sandbox],
    queryFn: () => api.sandboxCertificates(sandbox),
  })

  const [installOpen, setInstallOpen] = useState(false)
  const [installChoice, setInstallChoice] = useState('')
  const [installError, setInstallError] = useState<ErrorBody | null>(null)
  const [installAttempted, setInstallAttempted] = useState(false)
  const [uninstallTarget, setUninstallTarget] =
    useState<SandboxCertificate | null>(null)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [action, setAction] = useState<'install' | 'uninstall'>('install')
  const [successMeta, setSuccessMeta] = useState<{ name: string } | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)

  const tracked = useSandboxOperation(operation, () => {
    void queryClient.invalidateQueries({
      queryKey: ['sandboxes', 'certificates', sandbox],
    })
  })

  const storeCertificates = useQuery({
    queryKey: ['certificates', 'list'],
    queryFn: () => api.listCertificates(),
    enabled: installOpen,
  })

  const storeList = storeCertificates.data ?? []
  const choice = storeList.some((item) => item.name === installChoice)
    ? installChoice
    : (storeList[0]?.name ?? '')

  const installMutation = useMutation({
    mutationFn: (name: string) => api.installCertificate(sandbox, name),
    onSuccess: (next, name) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setAction('install')
      setSuccessMeta({ name })
      setActionError(null)
      setInstallOpen(false)
      setInstallChoice('')
      setInstallError(null)
      setInstallAttempted(false)
    },
    onError: (error) => {
      setInstallError(toErrorBody(error))
    },
  })

  const uninstallMutation = useMutation({
    mutationFn: (name: string) => api.uninstallCertificate(sandbox, name),
    onSuccess: (next, name) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setAction('uninstall')
      setSuccessMeta({ name })
      setActionError(null)
    },
    onError: (error) => {
      setActionError(toErrorBody(error))
    },
  })

  const openInstall = () => {
    setInstallOpen(true)
    setInstallError(null)
    setInstallAttempted(false)
  }

  const submitInstall = () => {
    setInstallAttempted(true)
    if (choice === '' || installMutation.isPending) return
    setInstallError(null)
    installMutation.mutate(choice)
  }

  const confirmUninstall = () => {
    const target = uninstallTarget
    setUninstallTarget(null)
    if (!target) return
    setActionError(null)
    setSuccessMeta(null)
    uninstallMutation.mutate(target.name)
  }

  let body: ReactNode
  if (query.isPending) {
    body = <LoadingState label={t('sandboxTab.loading')} />
  } else if (query.isError) {
    if (
      query.error instanceof ApiError &&
      query.error.status === 503 &&
      query.error.body.code === 'system.no_sbx'
    ) {
      body = <EnvironmentNotice kind="no_sbx" />
    } else if (query.error instanceof ApiError) {
      body = (
        <div className="flex flex-col items-start gap-2">
          <ErrorCard error={query.error.body} />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    } else {
      body = (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="m-0 text-sm text-danger">
            {t('sandboxTab.loadFailed')}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
  } else {
    const data = query.data
    const builtin = data?.builtin ?? []
    const manual = data?.manual ?? []
    const currentOperation = tracked.current ?? operation
    const successText =
      currentOperation?.status === 'succeeded' && successMeta
        ? action === 'install'
          ? t('sandboxTab.installSuccess', {
              name: successMeta.name,
              sandbox,
            })
          : t('sandboxTab.uninstallSuccess', {
              name: successMeta.name,
              sandbox,
            })
        : undefined

    const renderCertificate = (entry: SandboxCertificate) => {
      const dateText = certificateDate(entry, lang, (key, options) =>
        options === undefined ? t(key) : t(key, options),
      )
      const subject = entry.certificate?.chain?.[0]?.subject
      return (
        <div className="flex min-w-0 flex-col">
          <span className="sbx-mono text-sm break-all">{entry.name}</span>
          {subject ? (
            <span className="sbx-muted text-sm break-all">{subject}</span>
          ) : null}
          {dateText ? (
            <span className="sbx-muted text-sm">{dateText}</span>
          ) : null}
        </div>
      )
    }

    body = (
      <>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="m-0 text-lg font-medium">{t('sandboxTab.title')}</h2>
          {data ? (
            <span className="sbx-muted text-sm">
              {t('sandboxTab.installedCount', {
                count: formatNumber(data.installedCount, { lang }),
              })}
            </span>
          ) : null}
          {!stopped && !demo ? (
            <Button
              variant="primary"
              size="sm"
              disabled={!running}
              onClick={openInstall}
            >
              {t('sandboxTab.install')}
            </Button>
          ) : null}
        </div>

        {stopped ? (
          <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
            {t('sandboxTab.stopped', { name: sandbox })}
          </p>
        ) : null}
        {demo ? (
          <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
            {t('sandboxTab.demo')}
          </p>
        ) : null}

        {actionError ? (
          <ApiErrorCard
            title={
              action === 'install'
                ? t('sandboxTab.installFailed')
                : t('sandboxTab.uninstallFailed')
            }
            error={actionError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}

        {currentOperation ? (
          <OperationSummary
            operation={currentOperation}
            successText={successText}
          />
        ) : null}

        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-md font-medium">
            {t('sandboxTab.builtinTitle')}
          </h3>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('sandboxTab.builtinHint')}
          </p>
          {builtin.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">
              {t('sandboxTab.builtinEmpty')}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {builtin.map((entry) => (
                <li
                  key={entry.name}
                  className="flex flex-wrap items-center gap-3 rounded-xs border border-border-subtle p-2"
                >
                  {renderCertificate(entry)}
                  <StatusBadge tone="neutral" variant="pill">
                    {t('sandboxTab.builtinBadge')}
                  </StatusBadge>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-md font-medium">
            {t('sandboxTab.manualTitle')}
          </h3>
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('sandboxTab.manualHint')}
          </p>
          {manual.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">
              {t('sandboxTab.manualEmpty')}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {manual.map((entry) => (
                <li
                  key={entry.name}
                  className="flex flex-wrap items-center gap-3 rounded-xs border border-border-subtle p-2"
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    {renderCertificate(entry)}
                    <StatusBadge tone="warning" variant="pill">
                      {t('sandboxTab.manualBadge')}
                    </StatusBadge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {entry.temporary ? (
                      imageId ? (
                        <Link
                          to="/images"
                          search={{ image: imageId }}
                          className="text-sm underline underline-offset-2 hover:text-fg-muted"
                        >
                          {t('sandboxTab.includeInImage')}
                        </Link>
                      ) : (
                        <Link
                          to="/images"
                          className="text-sm underline underline-offset-2 hover:text-fg-muted"
                        >
                          {t('sandboxTab.includeInImage')}
                        </Link>
                      )
                    ) : null}
                    {!stopped && !demo ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={uninstallMutation.isPending}
                        onClick={() => setUninstallTarget(entry)}
                      >
                        {t('actions.delete')}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <Dialog
          open={installOpen}
          onClose={() => {
            if (installMutation.isPending) return
            setInstallOpen(false)
            setInstallError(null)
          }}
          title={t('sandboxTab.installTitle', { sandbox })}
          size="sm"
          onPrimary={submitInstall}
          footer={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setInstallOpen(false)
                  setInstallError(null)
                }}
                disabled={installMutation.isPending}
              >
                {t('sandboxTab.cancel')}
              </Button>
              <Button
                variant="primary"
                type="submit"
                form="sandbox-cert-install-form"
                loading={installMutation.isPending}
                disabled={choice === ''}
              >
                {t('sandboxTab.submitInstall')}
              </Button>
            </>
          }
        >
          <form
            id="sandbox-cert-install-form"
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              submitInstall()
            }}
          >
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('sandboxTab.installHint')}
            </p>
            {storeCertificates.isPending ? (
              <LoadingState label={t('loading')} />
            ) : storeCertificates.isError ? (
              storeCertificates.error instanceof ApiError ? (
                <ErrorCard error={storeCertificates.error.body} />
              ) : (
                <p role="alert" className="m-0 text-sm text-danger">
                  {t('loadFailed')}
                </p>
              )
            ) : storeList.length === 0 ? (
              <EmptyState
                title={t('sandboxTab.noStoreCerts')}
                hint={t('sandboxTab.noStoreCertsHint')}
              />
            ) : (
              <Field
                label={t('sandboxTab.selectLabel')}
                hint={t('sandboxTab.selectHint')}
                error={
                  installAttempted && choice === ''
                    ? t('sandboxTab.selectRequired')
                    : undefined
                }
              >
                <Select
                  value={choice}
                  onChange={(event) => setInstallChoice(event.target.value)}
                >
                  {storeList.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {installError ? (
              <ApiErrorCard
                title={t('sandboxTab.installFailed')}
                error={installError}
                namespaces={ISSUE_NAMESPACES}
              />
            ) : null}
          </form>
        </Dialog>

        <ConfirmDialog
          open={uninstallTarget !== null}
          onClose={() => setUninstallTarget(null)}
          onConfirm={confirmUninstall}
          destructive
          title={t('sandboxTab.uninstallTitle', {
            name: uninstallTarget?.name ?? '',
            sandbox,
          })}
          description={t('sandboxTab.uninstallDescription')}
          consequences={[
            t('sandboxTab.uninstallConsequence', {
              name: uninstallTarget?.name ?? '',
              sandbox,
            }),
          ]}
          confirmLabel={t('sandboxTab.uninstallConfirm')}
        />
      </>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {body}
      <TlsCheckPanel sandbox={sandbox} state={state} />
    </div>
  )
}
