// Раздел «Шаблоны sbx» (SC-11, T-2.3.6, FR-IMG-14, T-3.12.14): таблица шаблонов
// хранилища sbx, соответствие образам и песочницам, удаление по одному и
// выбранных строк. Шаблон с песочницами отметить и удалить нельзя — флажок и
// кнопка недоступны с пояснением; удаление — подтверждение второго класса,
// по одному запросу на шаблон с итогом списком.

import { useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { waitForOperation } from '@/shared/api'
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
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import {
  SelectionBar,
  SelectionCell,
  useRowSelection,
} from '@/shared/ui/row-selection'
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
  const [cleanupConfirmOpen, setCleanupConfirmOpen] = useState(false)
  const [cleanupRunning, setCleanupRunning] = useState(false)
  const cleanupRunningRef = useRef(false)
  const [cleanupCurrent, setCleanupCurrent] = useState<string | null>(null)
  const [cleanupResults, setCleanupResults] = useState<CleanupResult[] | null>(
    null,
  )
  const selectAllRef = useRef<HTMLInputElement>(null)
  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

  const lang = i18n.language
  const rows = templates.data ?? []
  const byReference = new Map(rows.map((item) => [item.reference, item]))
  const selection = useRowSelection({
    ids: rows.map((item) => item.reference),
    isDisabled: (reference) =>
      (byReference.get(reference)?.sandboxes.length ?? 0) > 0,
  })
  const selecting = selection.selected.length > 0

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selection.someSelected
    }
  }, [selection.someSelected])

  const startCleanup = async () => {
    const references = selection.selected.slice()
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
      selection.clear()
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
              selection.clear()
              for (const item of rows) {
                if (item.images.length === 0 && item.sandboxes.length === 0) {
                  selection.toggle(item.reference)
                }
              }
            }}
          >
            {t('templates.selectUnused')}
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

      {!demo ? (
        <SelectionBar
          count={selection.selected.length}
          onClear={selection.clear}
        >
          <Button
            variant="destructive"
            size="sm"
            disabled={cleanupRunning}
            onClick={() => {
              setCleanupResults(null)
              setCleanupConfirmOpen(true)
            }}
          >
            {t('templates.removeSelected')}
          </Button>
        </SelectionBar>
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
          <Table
            aria-label={t('templates.title')}
            data-row-selection={
              selection.selected.length > 0 ? 'active' : undefined
            }
            onKeyDown={selection.onKeyDown}
          >
            <TableHeader>
              <TableRow>
                {demo ? null : (
                  <TableHead scope="col" className="w-10">
                    {/* Прозрачная зона 24×24 вокруг флажка 16×16 (T-3.13.116) */}
                    <label className="flex size-6 cursor-pointer items-center justify-center">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        className="size-4 cursor-pointer accent-accent-solid"
                        aria-label={t('ui:selection.selectAll', { ns: 'ui' })}
                        checked={selection.allSelected}
                        onChange={(event) => {
                          if (event.target.checked) selection.selectAll()
                          else selection.clear()
                        }}
                      />
                    </label>
                  </TableHead>
                )}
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
                    {demo ? null : (
                      <SelectionCell
                        checked={selection.isSelected(item.reference)}
                        disabled={inUse}
                        disabledReason={
                          inUse
                            ? t('templates.inUse', {
                                sandboxes: item.sandboxes.join(', '),
                              })
                            : undefined
                        }
                        label={t('templates.selectName', {
                          reference: item.reference,
                        })}
                        onToggle={(modifiers) => {
                          selection.toggle(item.reference, modifiers)
                        }}
                      />
                    )}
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
                          disabled={selecting}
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
        consequences={[
          t('templates.deleteConsequence', {
            reference: deleteTarget?.reference ?? '',
          }),
        ]}
        confirmLabel={t('templates.delete')}
      />

      <ConfirmDialog
        open={cleanupConfirmOpen}
        onClose={() => setCleanupConfirmOpen(false)}
        onConfirm={() => void startCleanup()}
        destructive
        title={t('templates.cleanup.confirmTitle', {
          count: formatNumber(selection.selected.length, { lang: locale }),
        })}
        description={t('templates.cleanup.confirmDescription', {
          count: formatNumber(selection.selected.length, { lang: locale }),
        })}
        consequences={selection.selected}
        keeps={[t('templates.cleanup.confirmKeeps')]}
        confirmLabel={t('templates.cleanup.confirmAction')}
      />
    </section>
  )
}
