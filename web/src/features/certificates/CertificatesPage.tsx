// Экран «Сертификаты» (SC-25, FR-CRT-01…04): список хранилища certs/ со
// сроками, использованием и проблемами, импорт файла или текста, карточка
// сертификата с цепочкой, отпечатком и PEM, удаление с подтверждением.
// Работает без sbx: хранилище библиотеки локальное.

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Plus, TriangleAlert } from 'lucide-react'

import { ApiError, api, toErrorBody } from '@/shared/api'
import type {
  CertInfo,
  CertificateDetail,
  CertificateView,
  ErrorBody,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { issueText } from '@/features/network/issue-text'
import { LibraryBrokenWarning } from '@/features/library/LibraryBrokenWarning'
import {
  EmptyState,
  ErrorState,
  LoadingState,
  WarningList,
} from '@/features/shell/states'
import { formatDate, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'
import { TextArea } from '@/features/images/TextArea'

const CERT_NAME_RE = /^[a-zA-Z0-9-]{2,41}$/
const ISSUE_NAMESPACES = ['certificates', 'common']

/**
 * Содержимое файла сертификата: корректный UTF-8 — текстом как есть, иначе
 * строкой Latin-1 (DER): ядро кодирует её обратно в байты `latin-1`.
 */
function decodeCertificateBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // Двоичные байты DER: строка Latin-1 собирается кусками, не по символу
    const parts: string[] = []
    const chunk = 0x2000
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      parts.push(String.fromCharCode(...bytes.subarray(offset, offset + chunk)))
    }
    return parts.join('')
  }
}

async function readCertificateFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  return decodeCertificateBytes(new Uint8Array(buffer))
}

type CertStatus = 'valid' | 'expiresSoon' | 'expired' | 'problem'

function certStatus(cert: CertificateView): CertStatus {
  if (cert.problem) return 'problem'
  if (cert.expired) return 'expired'
  if (cert.expiresSoon) return 'expiresSoon'
  return 'valid'
}

function statusTone(status: CertStatus): 'success' | 'warning' | 'danger' {
  if (status === 'valid') return 'success'
  if (status === 'expiresSoon') return 'warning'
  return 'danger'
}

function firstCert(cert: CertificateView): CertInfo | null {
  return cert.chain?.[0] ?? null
}

/** Порог длительного срока (около 100 лет) и шаг округления — десять лет */
const LONG_TERM_MIN_DAYS = 90 * 365.25
const DAYS_PER_DECADE = 10 * 365.25

/** Длительный срок в годах (кратно десяти); null — обычный срок */
function longTermYears(days: number | null | undefined): number | null {
  if (days === null || days === undefined) return null
  if (days < LONG_TERM_MIN_DAYS) return null
  return Math.max(10, Math.round(days / DAYS_PER_DECADE) * 10)
}

function expiryText(
  cert: CertificateView,
  t: (key: string, options?: Record<string, unknown>) => string,
  lang: string,
): string {
  // t вызывается только с объектом параметров — сигнатура упрощена для обёртки
  const days = cert.daysLeft
  if (days === null || days === undefined) return ''
  if (cert.expired) {
    if (days < 0) {
      return t('expiry.daysAgo', { count: Math.abs(days) })
    }
    return t('expiry.today')
  }
  if (days === 0) return t('expiry.today')
  const longYears = longTermYears(days)
  if (longYears !== null) {
    return t('expiry.longTerm', {
      years: formatNumber(longYears, { lang }),
    })
  }
  return t('expiry.daysLeft', { count: days })
}

function detailDaysLeft(
  days: number | null | undefined,
  lang: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const longYears = longTermYears(days)
  if (longYears !== null) {
    return t('detail.longTerm', {
      years: formatNumber(longYears, { lang }),
    })
  }
  return formatNumber(days ?? 0, { lang })
}

function safeDate(stamp: string | null | undefined, lang: string): string {
  if (!stamp) return '—'
  const date = new Date(stamp)
  return Number.isNaN(date.getTime()) ? '—' : formatDate(date, { lang })
}

function UsageLinks({ cert }: { cert: CertificateView }) {
  const { t } = useTranslation('certificates')
  const images = cert.usedBy?.images ?? []
  const providers = cert.usedBy?.providers ?? []
  if (images.length === 0 && providers.length === 0) {
    return <span className="sbx-muted">{t('usedBy.none')}</span>
  }
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
      {images.map((name) => (
        <Link
          key={`image:${name}`}
          to="/images"
          search={{ image: name }}
          className="underline underline-offset-2 hover:text-fg-muted"
        >
          {t('usedBy.imageLink', { name })}
        </Link>
      ))}
      {providers.map((name) => (
        <Link
          key={`provider:${name}`}
          to="/environment/providers"
          className="underline underline-offset-2 hover:text-fg-muted"
        >
          {t('usedBy.providerLink', { name })}
        </Link>
      ))}
    </div>
  )
}

function CertificateDetailCard({
  detail,
  onClose,
}: {
  detail: CertificateDetail
  onClose: () => void
}) {
  const { t, i18n } = useTranslation('certificates')
  const lang = i18n.language
  const chain = detail.chain ?? []
  return (
    <section
      aria-label={t('detail.title', { name: detail.name })}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
    >
      <div className="flex items-center gap-3">
        <h2 className="m-0 flex-1 text-lg font-medium">
          {t('detail.title', { name: detail.name })}
        </h2>
        <Button variant="secondary" size="sm" onClick={onClose}>
          {t('detail.close')}
        </Button>
      </div>
      {/* Предупреждения чтения: файл записан, но история не сохранена (СИСТ-2) */}
      <WarningList items={detail.warnings ?? []} />

      <div className="flex flex-col gap-2">
        <h3 className="m-0 text-md font-medium">{t('detail.chainTitle')}</h3>
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {chain.map((cert, index) => (
            <li
              key={`${cert.fingerprint}:${index}`}
              className="rounded-xs border border-border-subtle p-2"
            >
              <p className="m-0 mb-1 text-sm font-medium">
                {t('detail.chainItem', {
                  number: formatNumber(index + 1, { lang }),
                })}
              </p>
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="sbx-muted">{t('detail.subject')}</dt>
                <dd className="m-0 break-all">{cert.subject}</dd>
                <dt className="sbx-muted">{t('detail.issuer')}</dt>
                <dd className="m-0 break-all">{cert.issuer}</dd>
                <dt className="sbx-muted">{t('detail.kind')}</dt>
                <dd className="m-0">{t(`kind.${cert.kind}`)}</dd>
                <dt className="sbx-muted">{t('detail.notBefore')}</dt>
                <dd className="sbx-mono m-0">
                  {safeDate(cert.notBefore, lang)}
                </dd>
                <dt className="sbx-muted">{t('detail.notAfter')}</dt>
                <dd className="sbx-mono m-0">
                  {safeDate(cert.notAfter, lang)}
                </dd>
                <dt className="sbx-muted">{t('detail.daysLeft')}</dt>
                <dd className="sbx-mono m-0">
                  {detailDaysLeft(cert.daysLeft, lang, (key, options) =>
                    options === undefined ? t(key) : t(key, options),
                  )}
                </dd>
                <dt className="sbx-muted">{t('detail.fingerprint')}</dt>
                <dd className="sbx-mono m-0 break-all">{cert.fingerprint}</dd>
                <dt className="sbx-muted">{t('detail.serial')}</dt>
                <dd className="sbx-mono m-0 break-all">{cert.serial}</dd>
              </dl>
            </li>
          ))}
        </ol>
      </div>

      {detail.problem ? (
        <p role="alert" className="m-0 text-sm text-danger">
          {t('problem', {
            text: issueText(i18n, detail.problem, ISSUE_NAMESPACES),
          })}
        </p>
      ) : null}

      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-md font-medium">{t('detail.pemTitle')}</h3>
        {detail.pem === '' ? (
          <p className="sbx-muted m-0 text-sm">{t('detail.emptyPem')}</p>
        ) : (
          <pre className="sbx-mono m-0 max-h-64 overflow-auto rounded-xs border border-border bg-surface-2 p-2 text-sm whitespace-pre-wrap">
            {detail.pem}
          </pre>
        )}
      </div>
    </section>
  )
}

function InUseList({
  cert,
  body,
}: {
  cert: CertificateView | null
  body: ErrorBody
}) {
  const { t, i18n } = useTranslation('certificates')
  const images = cert?.usedBy?.images ?? []
  const providers = cert?.usedBy?.providers ?? []
  const entries: Array<{ kind: 'image' | 'provider'; name: string }> = [
    ...images.map((name) => ({ kind: 'image' as const, name })),
    ...providers.map((name) => ({ kind: 'provider' as const, name })),
  ]
  if (entries.length === 0) {
    const raw = body.params?.usedBy
    if (typeof raw === 'string') {
      for (const part of raw.split(',')) {
        const text = part.trim()
        if (text.startsWith('image:')) {
          entries.push({ kind: 'image', name: text.slice(6) })
        } else if (text.startsWith('provider:')) {
          entries.push({ kind: 'provider', name: text.slice(9) })
        }
      }
    }
  }
  return (
    <div className="flex flex-col gap-1 rounded-xs border border-danger bg-surface px-3 py-2">
      <p className="m-0 text-sm font-medium text-danger">
        {t('delete.inUseTitle')}
      </p>
      <p className="sbx-muted m-0 text-sm">{t('delete.inUseHint')}</p>
      {entries.length > 0 ? (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
          {entries.map((entry) =>
            entry.kind === 'image' ? (
              <li key={`image:${entry.name}`}>
                <Link
                  to="/images"
                  search={{ image: entry.name }}
                  className="underline underline-offset-2 hover:text-fg-muted"
                >
                  {t('delete.inUseImage', { name: entry.name })}
                </Link>
              </li>
            ) : (
              <li key={`provider:${entry.name}`}>
                <Link
                  to="/environment/providers"
                  className="underline underline-offset-2 hover:text-fg-muted"
                >
                  {t('delete.inUseProvider', { name: entry.name })}
                </Link>
              </li>
            ),
          )}
        </ul>
      ) : null}
      <p className="sbx-mono sbx-muted m-0 text-sm break-all">
        {issueText(i18n, body, ISSUE_NAMESPACES)}
      </p>
    </div>
  )
}

export function CertificatesPage() {
  const { t, i18n } = useTranslation(['certificates', 'common'])
  const lang = i18n.language
  const queryClient = useQueryClient()
  const list = useQuery({
    queryKey: ['certificates', 'list'],
    queryFn: () => api.listCertificates(),
  })

  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importContent, setImportContent] = useState('')
  const [importFileName, setImportFileName] = useState('')
  const [importAttempted, setImportAttempted] = useState(false)
  const [importError, setImportError] = useState<ErrorBody | null>(null)
  const [importSuccess, setImportSuccess] = useState<string | null>(null)

  const [selectedName, setSelectedName] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CertificateView | null>(null)
  const [deleteError, setDeleteError] = useState<{
    name: string
    body: ErrorBody
    cert: CertificateView | null
  } | null>(null)
  const [deleteSuccess, setDeleteSuccess] = useState<string | null>(null)

  const detail = useQuery({
    queryKey: ['certificates', 'detail', selectedName ?? ''],
    queryFn: () => api.readCertificate(selectedName as string),
    enabled: selectedName !== null,
  })

  const importMutation = useMutation({
    mutationFn: (variables: { name: string; content: string }) =>
      api.importCertificate(variables.name, variables.content),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['certificates'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      setImportOpen(false)
      setImportName('')
      setImportContent('')
      setImportFileName('')
      setImportAttempted(false)
      setImportError(null)
      setImportSuccess(t('import.success', { name: result.name }))
    },
    onError: (error) => {
      setImportError(toErrorBody(error))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (name: string) => api.deleteCertificate(name),
    onSuccess: (_result, name) => {
      void queryClient.invalidateQueries({ queryKey: ['certificates'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      if (selectedName === name) setSelectedName(null)
      setDeleteError(null)
      setDeleteSuccess(t('delete.success', { name }))
    },
    onError: (error, name) => {
      const body = toErrorBody(error)
      const cert = (list.data ?? []).find((item) => item.name === name) ?? null
      setDeleteError({ name, body, cert })
    },
  })

  const openImport = () => {
    setImportOpen(true)
    setImportAttempted(false)
    setImportError(null)
    setImportContent('')
    setImportName('')
    setImportFileName('')
    setImportSuccess(null)
  }

  const closeImport = () => {
    if (importMutation.isPending) return
    setImportOpen(false)
    setImportAttempted(false)
    setImportError(null)
  }

  const nameTrimmed = importName.trim()
  const nameError =
    importAttempted && nameTrimmed === ''
      ? t('import.nameInvalid')
      : nameTrimmed !== '' && !CERT_NAME_RE.test(nameTrimmed)
        ? t('import.nameInvalid')
        : undefined
  const contentError =
    importAttempted && importContent.trim() === ''
      ? t('import.contentRequired')
      : undefined

  const submitImport = () => {
    setImportAttempted(true)
    if (
      nameTrimmed === '' ||
      !CERT_NAME_RE.test(nameTrimmed) ||
      importContent.trim() === '' ||
      importMutation.isPending
    ) {
      return
    }
    setImportError(null)
    importMutation.mutate({ name: nameTrimmed, content: importContent })
  }

  const confirmDelete = () => {
    const target = deleteTarget
    setDeleteTarget(null)
    if (!target) return
    setDeleteSuccess(null)
    setDeleteError(null)
    deleteMutation.mutate(target.name)
  }

  const rows = list.data ?? []
  const attention = rows.filter(
    (cert) => cert.expired || cert.expiresSoon || cert.problem !== null,
  )
  const deleteInUse =
    deleteError !== null && deleteError.body.code === 'certificate.in_use'

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {t('title')}
          </h1>
          <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>
        </div>
        <Button variant="primary" onClick={openImport}>
          <Plus aria-hidden />
          {t('actions.import')}
        </Button>
      </header>

      <LibraryBrokenWarning />

      {importSuccess ? (
        <p role="status" className="m-0 text-sm text-success">
          {importSuccess}
        </p>
      ) : null}
      {deleteSuccess ? (
        <p role="status" className="m-0 text-sm text-success">
          {deleteSuccess}
        </p>
      ) : null}

      {attention.length > 0 ? (
        <section
          role="status"
          aria-label={t('expiryWarning.title')}
          className="flex flex-wrap items-start gap-3 rounded-sm border border-warning bg-surface px-4 py-3"
        >
          <TriangleAlert
            aria-hidden
            className="mt-0.5 size-4 flex-none text-warning"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="m-0 font-medium">{t('expiryWarning.title')}</p>
            <p className="sbx-muted m-0 max-w-[70ch] text-sm">
              {t('expiryWarning.description')}
            </p>
            <ul
              aria-label={t('expiryWarning.listLabel')}
              className="m-0 flex list-none flex-wrap gap-2 p-0 text-sm"
            >
              {attention.map((cert) => (
                <li key={cert.name} className="sbx-mono">
                  {cert.name}
                </li>
              ))}
            </ul>
          </div>
          <Button asChild variant="secondary" size="sm">
            <Link to="/diagnostics">{t('expiryWarning.openDoctor')}</Link>
          </Button>
        </section>
      ) : null}

      {deleteError ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('delete.failed')}
            error={deleteError.body}
            namespaces={ISSUE_NAMESPACES}
          />
          {deleteInUse ? (
            <InUseList cert={deleteError.cert} body={deleteError.body} />
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setDeleteError(null)}
          >
            {t('common:actions.close')}
          </Button>
        </div>
      ) : null}

      {list.isPending ? (
        <LoadingState label={t('loading')} />
      ) : list.isError ? (
        list.error instanceof ApiError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('loadFailed')}
              error={list.error.body}
              namespaces={ISSUE_NAMESPACES}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void list.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : (
          <ErrorState error={list.error} retry={() => void list.refetch()} />
        )
      ) : rows.length === 0 ? (
        <EmptyState
          title={t('empty')}
          hint={t('emptyHint')}
          action={
            <Button variant="primary" onClick={openImport}>
              {t('actions.import')}
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('tableLabel')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('columns.name')}</TableHead>
                <TableHead scope="col">{t('columns.subject')}</TableHead>
                <TableHead scope="col">{t('columns.issuer')}</TableHead>
                <TableHead scope="col">{t('columns.kind')}</TableHead>
                <TableHead scope="col">{t('columns.expiry')}</TableHead>
                <TableHead scope="col">{t('columns.usedBy')}</TableHead>
                <TableHead scope="col">{t('columns.status')}</TableHead>
                <TableHead scope="col">{t('columns.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((cert) => {
                const status = certStatus(cert)
                const first = firstCert(cert)
                const days = expiryText(
                  cert,
                  (key, options) =>
                    options === undefined ? t(key) : t(key, options),
                  lang,
                )
                return (
                  <TableRow
                    key={cert.name}
                    data-certificate={cert.name}
                    selected={selectedName === cert.name}
                  >
                    <TableCell className="sbx-mono">{cert.name}</TableCell>
                    <TableCell className="max-w-60 break-all">
                      {first?.subject ?? '—'}
                    </TableCell>
                    <TableCell className="max-w-60 break-all">
                      {first?.issuer ?? '—'}
                    </TableCell>
                    <TableCell>
                      {t(`kind.${first?.kind ?? 'unknown'}`)}
                    </TableCell>
                    <TableCell>
                      <span className="sbx-mono whitespace-nowrap">
                        {safeDate(cert.lastNotAfter, lang)}
                      </span>
                      {days !== '' ? (
                        <span className="sbx-muted block text-sm">{days}</span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <UsageLinks cert={cert} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={statusTone(status)}>
                        {t(`status.${status}`)}
                      </StatusBadge>
                      {cert.problem ? (
                        <span className="mt-1 block max-w-60 text-sm text-danger">
                          {t('problem', {
                            text: issueText(
                              i18n,
                              cert.problem,
                              ISSUE_NAMESPACES,
                            ),
                          })}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setSelectedName(cert.name)}
                        >
                          {t('actions.view')}
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={deleteMutation.isPending}
                          onClick={() => setDeleteTarget(cert)}
                        >
                          {t('actions.delete')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {selectedName !== null ? (
        detail.isPending ? (
          <LoadingState label={t('detail.loading')} />
        ) : detail.isError ? (
          detail.error instanceof ApiError ? (
            <div className="flex flex-col items-start gap-2">
              <ApiErrorCard
                title={t('detail.loadFailed')}
                error={detail.error.body}
                namespaces={ISSUE_NAMESPACES}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setSelectedName(null)}
              >
                {t('detail.close')}
              </Button>
            </div>
          ) : (
            <ErrorState
              error={detail.error}
              retry={() => void detail.refetch()}
            />
          )
        ) : (
          <CertificateDetailCard
            detail={detail.data}
            onClose={() => setSelectedName(null)}
          />
        )
      ) : null}

      <Dialog
        open={importOpen}
        onClose={closeImport}
        title={t('import.title')}
        size="md"
        onPrimary={submitImport}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={closeImport}
              disabled={importMutation.isPending}
            >
              {t('import.cancel')}
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="certificate-import-form"
              loading={importMutation.isPending}
            >
              {importMutation.isPending
                ? t('import.saving')
                : t('import.submit')}
            </Button>
          </>
        }
      >
        <form
          id="certificate-import-form"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            submitImport()
          }}
        >
          <p className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('import.intro')}
          </p>
          <Field
            label={t('import.nameLabel')}
            hint={t('import.nameHint')}
            error={nameError}
          >
            <Input
              mono
              value={importName}
              placeholder={t('import.namePlaceholder')}
              aria-invalid={nameError ? true : undefined}
              onChange={(event) => setImportName(event.target.value)}
            />
          </Field>
          <Field
            label={t('import.contentLabel')}
            hint={t('import.contentHint')}
            error={contentError}
          >
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xs border border-border bg-surface px-2 py-1 text-sm hover:bg-surface-2">
                  <span>{t('import.fileLabel')}</span>
                  <input
                    type="file"
                    accept=".pem,.crt,.cer,.der,.txt"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      void readCertificateFile(file).then((text) => {
                        setImportContent(text)
                        setImportFileName(file.name)
                      })
                    }}
                  />
                </label>
                {importFileName !== '' ? (
                  <span role="status" className="text-sm text-fg-muted">
                    {t('import.fileRead', { name: importFileName })}
                  </span>
                ) : null}
              </div>
              <TextArea
                mono
                rows={6}
                value={importContent}
                placeholder={t('import.contentPlaceholder')}
                aria-invalid={contentError ? true : undefined}
                onChange={(event) => setImportContent(event.target.value)}
              />
            </div>
          </Field>
          {importError ? (
            <ApiErrorCard
              title={t('import.failed')}
              error={importError}
              namespaces={ISSUE_NAMESPACES}
            />
          ) : null}
        </form>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        destructive
        title={t('delete.title', { name: deleteTarget?.name ?? '' })}
        description={t('delete.description')}
        consequences={[
          t('delete.consequence', { name: deleteTarget?.name ?? '' }),
        ]}
        confirmLabel={t('delete.confirm')}
      />
    </div>
  )
}
