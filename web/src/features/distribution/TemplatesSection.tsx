// Раздел «Шаблоны sbx» (SC-11, T-2.3.6, FR-IMG-14): таблица шаблонов
// хранилища sbx, соответствие образам и песочницам, удаление с проверкой
// использования. Шаблон с песочницами удалить нельзя — кнопка недоступна с
// пояснением; удаление свободного шаблона — подтверждение второго класса.

import { useId, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation, TemplateView } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { messageText } from '@/features/shell/message-text'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatDate, formatNumber, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { distributionErrorBody, unknownOperationError } from './error-body'
import {
  distributionKeys,
  useDistributionOperation,
  useRemoveTemplate,
  useTemplates,
  waitForOperation,
} from './use-distribution'

interface ActiveRemove {
  reference: string
  operation: Operation
}

interface CleanupResult {
  reference: string
  ok: boolean
  error: ErrorBody | null
}

function formatDateSafe(iso: string, lang: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDate(date, { lang })
}

export function TemplatesSection() {
  const { t, i18n } = useTranslation('distribution')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const locale = useLocale()
  const titleId = useId()
  const environment = useEnvironment()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const templates = useTemplates()
  const removeTemplate = useRemoveTemplate()

  const [deleteTarget, setDeleteTarget] = useState<TemplateView | null>(null)
  const [active, setActive] = useState<ActiveRemove | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleanupSelected, setCleanupSelected] = useState<string[]>([])
  const [cleanupConfirmOpen, setCleanupConfirmOpen] = useState(false)
  const [cleanupRunning, setCleanupRunning] = useState(false)
  const cleanupRunningRef = useRef(false)
  const [cleanupCurrent, setCleanupCurrent] = useState<string | null>(null)
  const [cleanupResults, setCleanupResults] = useState<CleanupResult[] | null>(
    null,
  )
  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

  const lang = i18n.language
  const rows = templates.data ?? []
  const unusedTemplates = rows.filter(
    (item) => item.images.length === 0 && item.sandboxes.length === 0,
  )
  const allUnusedSelected =
    unusedTemplates.length > 0 &&
    unusedTemplates.every((item) => cleanupSelected.includes(item.reference))

  const toggleCleanup = (reference: string, checked: boolean) => {
    setCleanupSelected((selected) =>
      checked
        ? selected.includes(reference)
          ? selected
          : [...selected, reference]
        : selected.filter((item) => item !== reference),
    )
  }

  const startCleanup = async () => {
    const references = cleanupSelected.slice()
    if (references.length === 0 || cleanupRunningRef.current) return
    cleanupRunningRef.current = true
    setCleanupConfirmOpen(false)
    setCleanupRunning(true)
    setCleanupResults(null)
    const results: CleanupResult[] = []
    try {
      for (const reference of references) {
        setCleanupCurrent(reference)
        try {
          // Подача операции отвечает 202 асинхронной операцией: удаление
          // засчитывается только по её терминальному статусу.
          const submitted = await removeTemplate.mutateAsync(reference)
          const finished = await waitForOperation(submitted)
          if (finished.status === 'succeeded') {
            results.push({ reference, ok: true, error: null })
          } else {
            results.push({
              reference,
              ok: false,
              error:
                finished.error ??
                unknownOperationError(
                  `template remove operation ${finished.id} finished with status ${finished.status}`,
                ),
            })
          }
        } catch (cause) {
          results.push({
            reference,
            ok: false,
            error: distributionErrorBody(cause),
          })
        }
        setCleanupResults([...results])
        await queryClient.invalidateQueries({
          queryKey: distributionKeys.templates,
        })
      }
    } finally {
      cleanupRunningRef.current = false
      setCleanupCurrent(null)
      setCleanupRunning(false)
      setCleanupSelected([])
      await queryClient.invalidateQueries({
        queryKey: distributionKeys.templates,
      })
    }
  }
  const envKind =
    environment.kind === 'no_sbx' ||
    environment.kind === 'daemon_down' ||
    environment.kind === 'no_auth'
      ? environment.kind
      : null

  const confirmDelete = () => {
    const target = deleteTarget
    if (!target || removeTemplate.isPending) return
    setActionError(null)
    setActive(null)
    removeTemplate.mutate(target.reference, {
      onSuccess: (operation) => {
        setDeleteTarget(null)
        setActive({ reference: target.reference, operation })
      },
      onError: (cause) => {
        setDeleteTarget(null)
        setActionError(distributionErrorBody(cause))
      },
    })
  }

  const operationError =
    actionError ??
    (current?.status === 'failed'
      ? (current.error ??
        unknownOperationError('template remove operation failed'))
      : null)

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={titleId} className="m-0 flex-1 text-lg font-medium">
          {t('templates.title')}
        </h2>
        {!demo && rows.length > 0 ? (
          <Button
            variant="secondary"
            disabled={cleanupRunning}
            onClick={() => {
              setCleanupSelected([])
              setCleanupResults(null)
              setCleanupOpen(true)
            }}
          >
            {t('templates.cleanup.open')}
          </Button>
        ) : null}
      </div>
      <p className="sbx-muted m-0 max-w-[70ch] text-md">
        {t('templates.subtitle')}
      </p>
      {demo ? (
        <p role="status" className="sbx-muted m-0 text-md">
          {t('templates.demoHint')}
        </p>
      ) : null}

      {active && current ? (
        <div
          className="flex flex-wrap items-center gap-2 text-md"
          role="status"
          data-testid="templates-operation-status"
        >
          <Link
            to="/operations/$id"
            params={{ id: current.id }}
            className="underline underline-offset-2 hover:text-fg-muted"
          >
            {t('templates.removing', { reference: active.reference })}
          </Link>
          <StatusChip status={current.status} />
        </div>
      ) : null}
      {operationError ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('templates.operationFailed')}
            error={operationError}
            namespaces={['distribution']}
          />
          {active && current ? (
            <Link
              to="/operations/$id"
              params={{ id: current.id }}
              className="text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('templates.openLog')}
            </Link>
          ) : null}
        </div>
      ) : null}

      {cleanupRunning ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('templates.cleanup.running', {
            reference: cleanupCurrent ?? '',
          })}
        </p>
      ) : null}
      {cleanupResults && cleanupResults.length > 0 ? (
        <section
          role="status"
          aria-label={t('templates.cleanup.resultsTitle')}
          data-testid="templates-cleanup-results"
          className="flex flex-col gap-1 rounded-sm border border-border bg-surface-2 px-3 py-2"
        >
          <p className="m-0 text-sm font-medium">
            {t('templates.cleanup.resultsTitle')}
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {cleanupResults.map((result) => (
              <li key={result.reference} data-cleanup-result={result.reference}>
                {result.ok
                  ? t('templates.cleanup.resultRemoved', {
                      reference: result.reference,
                    })
                  : t('templates.cleanup.resultFailed', {
                      reference: result.reference,
                      reason: messageText(
                        i18n,
                        result.error ?? unknownOperationError(''),
                      ),
                    })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {envKind ? (
        <EnvironmentNotice kind={envKind} />
      ) : templates.isPending ? (
        <LoadingState label={t('templates.loading')} />
      ) : templates.isError ? (
        <ErrorState
          error={templates.error}
          retry={() => void templates.refetch()}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title={t('templates.empty')}
          hint={t('templates.emptyHint')}
          action={
            <Button
              variant="secondary"
              onClick={() => {
                void navigate({ to: '/images' })
              }}
            >
              {t('templates.toImages')}
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('templates.title')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t('templates.columnReference')}
                </TableHead>
                <TableHead scope="col">{t('templates.columnSize')}</TableHead>
                <TableHead scope="col">{t('templates.columnDate')}</TableHead>
                <TableHead scope="col">{t('templates.columnImages')}</TableHead>
                <TableHead scope="col">
                  {t('templates.columnSandboxes')}
                </TableHead>
                <TableHead scope="col">
                  {t('templates.columnActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((item) => {
                const inUse = item.sandboxes.length > 0
                return (
                  <TableRow
                    key={item.reference}
                    data-template-ref={item.reference}
                  >
                    <TableCell className="sbx-mono">{item.reference}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {item.size != null
                        ? formatSize(item.size, { lang })
                        : '—'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {item.createdAt != null
                        ? formatDateSafe(item.createdAt, lang)
                        : '—'}
                    </TableCell>
                    <TableCell>
                      {item.images.length > 0 ? (
                        <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                          {item.images.map((imageId) => (
                            <Link
                              key={imageId}
                              to="/images"
                              search={{ image: imageId }}
                              className="font-mono underline underline-offset-2 hover:text-fg-muted"
                            >
                              {imageId}
                            </Link>
                          ))}
                        </span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      {item.sandboxes.length > 0 ? (
                        <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                          {item.sandboxes.map((sandbox) => (
                            <Link
                              key={sandbox}
                              to="/"
                              className="font-mono underline underline-offset-2 hover:text-fg-muted"
                            >
                              {sandbox}
                            </Link>
                          ))}
                        </span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      {demo ? (
                        '—'
                      ) : inUse ? (
                        <div className="flex flex-col items-start gap-1">
                          <Button variant="secondary" size="sm" disabled>
                            {t('templates.delete')}
                          </Button>
                          <span className="sbx-muted text-sm">
                            {t('templates.inUse', {
                              sandboxes: item.sandboxes.join(', '),
                            })}
                          </span>
                        </div>
                      ) : (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => {
                            setActionError(null)
                            setDeleteTarget(item)
                          }}
                        >
                          {t('templates.delete')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        title={t('templates.deleteTitle', {
          reference: deleteTarget?.reference ?? '',
        })}
        description={t('templates.deleteDescription')}
        destructive
        confirmLabel={t('templates.delete')}
      />

      <Dialog
        open={cleanupOpen && !cleanupConfirmOpen}
        onClose={() => setCleanupOpen(false)}
        title={t('templates.cleanup.title')}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCleanupOpen(false)}>
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <Button
              variant="destructive"
              disabled={cleanupSelected.length === 0}
              onClick={() => {
                setCleanupOpen(false)
                setCleanupConfirmOpen(true)
              }}
            >
              {t('templates.cleanup.confirmButton')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="sbx-muted m-0 text-md">
            {t('templates.cleanup.description')}
          </p>
          {unusedTemplates.length === 0 ? (
            <EmptyState
              title={t('templates.cleanup.empty')}
              hint={t('templates.cleanup.emptyHint')}
            />
          ) : (
            <>
              <Checkbox
                label={t('templates.cleanup.selectAll')}
                inputProps={{
                  checked: allUnusedSelected,
                  onChange: (event) =>
                    setCleanupSelected(
                      event.target.checked
                        ? unusedTemplates.map((item) => item.reference)
                        : [],
                    ),
                }}
              />
              <ul
                aria-label={t('templates.cleanup.listLabel')}
                className="m-0 flex list-none flex-col gap-2 p-0"
              >
                {unusedTemplates.map((item) => (
                  <li key={item.reference}>
                    <Checkbox
                      label={<span className="sbx-mono">{item.reference}</span>}
                      inputProps={{
                        checked: cleanupSelected.includes(item.reference),
                        onChange: (event) =>
                          toggleCleanup(item.reference, event.target.checked),
                      }}
                    />
                  </li>
                ))}
              </ul>
              <p role="status" className="m-0 text-md font-medium">
                {t('templates.cleanup.selected', {
                  count: formatNumber(cleanupSelected.length, {
                    lang: locale,
                  }),
                })}
              </p>
            </>
          )}
        </div>
      </Dialog>

      <ConfirmDialog
        open={cleanupConfirmOpen}
        onClose={() => setCleanupConfirmOpen(false)}
        onConfirm={() => void startCleanup()}
        destructive
        title={t('templates.cleanup.confirmTitle', {
          count: formatNumber(cleanupSelected.length, { lang: locale }),
        })}
        description={t('templates.cleanup.confirmDescription', {
          count: formatNumber(cleanupSelected.length, { lang: locale }),
        })}
        consequences={[t('templates.cleanup.confirmConsequence')]}
        confirmLabel={t('templates.cleanup.confirmAction')}
      />
    </section>
  )
}
