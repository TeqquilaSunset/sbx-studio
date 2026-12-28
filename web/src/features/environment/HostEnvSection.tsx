// Раздел «Ключи в окружении хоста» (FR-SEC-08): перечень переменных окружения
// этой машины с именами встроенных сервисов — без значений. У записи видны
// переменная, сервис, привязанные провайдеры и пометка «ключ записан».
// Выбранные записи импортируются операцией secret.import с подтверждением
// замены уже записанных ключей.

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  EnvKeyCandidate,
  ErrorBody,
  Operation,
} from '@/shared/api/contracts'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { importSummary } from './secrets-model'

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

export interface HostEnvSectionProps {
  /** В демо-режиме импорт недоступен: перечень виден, кнопки нет */
  demo: boolean
}

export function HostEnvSection({ demo }: HostEnvSectionProps) {
  const { t, i18n } = useTranslation(['environment', 'common'])
  const queryClient = useQueryClient()

  const candidates = useQuery({
    queryKey: ['environment', 'secrets', 'env-candidates'],
    queryFn: () => api.listEnvCandidates(),
  })

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)

  const tracked = useSandboxOperation(operation, () => {
    void queryClient.invalidateQueries({ queryKey: ['environment', 'secrets'] })
  })

  const importMutation = useMutation({
    mutationFn: (items: Array<{ service: string; env: string }>) =>
      api.importFromEnv({
        items,
        // Записанные ключи выбранных сервисов заменяются: пользователь
        // подтвердил это в диалоге (пометка «заменит записанный ключ»)
        force: true,
      }),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setActionError(null)
      setSelected(new Set())
      setConfirmOpen(false)
      importMutation.reset()
    },
    onError: (error) => {
      setOperation(null)
      setActionError(toErrorBody(error))
      setConfirmOpen(false)
      importMutation.reset()
    },
  })

  if (
    candidates.isError &&
    candidates.error instanceof ApiError &&
    candidates.error.status === 503 &&
    candidates.error.body.code === 'system.no_sbx'
  ) {
    // Без sbx раздел не нужен: главный список уже объясняет окружение
    return null
  }

  const entries = candidates.data?.entries ?? []
  const chosen = entries.filter((entry) => selected.has(entry.env))
  const anyStored = chosen.some((entry) => entry.stored === true)

  const toggle = (env: string, on: boolean): void => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (on) next.add(env)
      else next.delete(env)
      return next
    })
  }

  const storedText = (stored: boolean | null | undefined): string =>
    stored === true
      ? t('keys.hostEnv.storedYes')
      : stored === false
        ? t('keys.hostEnv.storedNo')
        : t('keys.hostEnv.storedUnknown')

  const currentOperation = tracked.current ?? operation
  const importResult = importSummary(currentOperation)

  return (
    <section
      className="flex flex-col gap-2"
      aria-label={t('keys.hostEnv.title')}
    >
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-md font-medium">{t('keys.hostEnv.title')}</h2>
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('keys.hostEnv.intro')}
        </p>
      </div>

      {candidates.isPending ? (
        <LoadingState label={t('keys.hostEnv.loading')} />
      ) : candidates.isError ? (
        <div className="flex flex-col items-start gap-2">
          <ErrorCard
            error={
              candidates.error instanceof ApiError
                ? candidates.error.body
                : toErrorBody(candidates.error)
            }
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void candidates.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <EmptyState title={t('keys.hostEnv.empty')} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table aria-label={t('keys.hostEnv.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" className="w-10" />
                  <TableHead scope="col">
                    {t('keys.hostEnv.columnEnv')}
                  </TableHead>
                  <TableHead scope="col">
                    {t('keys.hostEnv.columnService')}
                  </TableHead>
                  <TableHead scope="col">
                    {t('keys.hostEnv.columnProviders')}
                  </TableHead>
                  <TableHead scope="col">
                    {t('keys.hostEnv.columnStored')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry: EnvKeyCandidate) => (
                  <TableRow key={entry.env}>
                    <TableCell>
                      <Checkbox
                        label=""
                        inputProps={{
                          'aria-label': t('keys.hostEnv.select', {
                            env: entry.env,
                          }),
                          checked: selected.has(entry.env),
                          onChange: (event) =>
                            toggle(entry.env, event.target.checked),
                        }}
                      />
                    </TableCell>
                    <TableCell className="sbx-mono">{entry.env}</TableCell>
                    <TableCell className="sbx-mono">{entry.service}</TableCell>
                    <TableCell className="sbx-mono">
                      {entry.providers !== undefined &&
                      entry.providers.length > 0
                        ? entry.providers.join(', ')
                        : t('keys.hostEnv.noProviders')}
                    </TableCell>
                    <TableCell>{storedText(entry.stored)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {demo ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                disabled={chosen.length === 0}
                loading={importMutation.isPending}
                onClick={() => setConfirmOpen(true)}
              >
                {t('keys.hostEnv.import')}
              </Button>
            </div>
          )}
        </>
      )}

      {actionError ? (
        <ApiErrorCard
          title={t('keys.hostEnv.importFailed')}
          error={actionError}
          namespaces={['environment', 'common']}
        />
      ) : null}

      {currentOperation ? (
        <OperationSummary
          operation={currentOperation}
          successText={
            importResult
              ? t('keys.importSummary', {
                  written: formatNumber(importResult.written, {
                    lang: i18n.language,
                  }),
                  skipped: formatNumber(importResult.skipped, {
                    lang: i18n.language,
                  }),
                  failed: formatNumber(importResult.failed, {
                    lang: i18n.language,
                  }),
                })
              : undefined
          }
        />
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          if (chosen.length === 0) return
          importMutation.mutate(
            chosen.map((entry) => ({
              service: entry.service,
              env: entry.env,
            })),
          )
        }}
        destructive={anyStored}
        title={t('keys.hostEnv.confirmTitle')}
        description={t('keys.hostEnv.confirmDescription')}
        consequences={chosen.map((entry) =>
          entry.stored === true
            ? t('keys.hostEnv.consequenceReplace', {
                env: entry.env,
                service: entry.service,
              })
            : t('keys.hostEnv.consequence', {
                env: entry.env,
                service: entry.service,
              }),
        )}
        confirmLabel={t('keys.hostEnv.confirm')}
      />
    </section>
  )
}
