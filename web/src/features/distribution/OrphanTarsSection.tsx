// Раздел «Тары вне образов библиотеки» (SC-20, T-3.11.10, FR-DST-04/05,
// T-3.12.14): тары папки раздачи, у которых в библиотеке нет образа с тем же
// именем и версией. Таблица с выбором строк, копирование и публикация теми же
// диалогами, что и в карточке, удаление выбранных и по одному с подтверждением
// и итогом. Раздел показывается, пока есть такие тары или итог удаления; в
// демо-режиме действия скрыты с пояснением.

import { useEffect, useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  TarRemoveResult,
  TarView,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { messageText } from '@/features/shell/message-text'
import { formatNumber, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Notification } from '@/shared/ui/notification'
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

import { CopyTarDialog } from './CopyTarDialog'
import { distributionErrorBody, unknownOperationError } from './error-body'
import { OperationCancelButton } from '@/features/operations/OperationCancelButton'
import { OperationProgressView } from './OperationProgressView'
import { PublishDialog, type PublishDraft } from './PublishDialog'
import {
  distributionKeys,
  useDistributionOperation,
  useTars,
} from './use-distribution'

/** Строка состояния операции с таром: копирование или публикация */
interface ActiveOperation {
  kind: 'copy' | 'publish'
  name: string
  operation: Operation
  /** Черновик публикации — для повтора с перезаписью существующего тега */
  publishDraft?: PublishDraft
}

/** Цель публикации — пересоздание диалога при повторе с перезаписью тега */
interface PublishTarget {
  id: number
  initialName: string | null
  draft: PublishDraft | null
  existingTag: string
}

export function OrphanTarsSection() {
  const { t, i18n } = useTranslation('distribution')
  const locale = useLocale()
  const queryClient = useQueryClient()
  const titleId = useId()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const tars = useTars()

  const [copyTarget, setCopyTarget] = useState<TarView | null>(null)
  const [publishTarget, setPublishTarget] = useState<PublishTarget | null>(null)
  const [active, setActive] = useState<ActiveOperation | null>(null)
  const [removeNames, setRemoveNames] = useState<string[] | null>(null)
  const [removeError, setRemoveError] = useState<ErrorBody | null>(null)
  const [removeResult, setRemoveResult] = useState<TarRemoveResult[] | null>(
    null,
  )
  const [removing, setRemoving] = useState(false)
  const publishSeq = useRef(0)
  const selectAllRef = useRef<HTMLInputElement>(null)

  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

  const allTars = tars.data ?? []
  // Без образа библиотеки с тем же именем и версией — решает ядро (image = null)
  const orphans = allTars.filter((tar) => tar.image === null)
  const selection = useRowSelection({ ids: orphans.map((tar) => tar.name) })

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selection.someSelected
    }
  }, [selection.someSelected])

  const openPublish = (
    initialName: string | null,
    draft: PublishDraft | null = null,
    existingTag: string = '',
  ) => {
    publishSeq.current += 1
    setPublishTarget({
      id: publishSeq.current,
      initialName,
      draft,
      existingTag,
    })
  }

  // Повтор публикации с перезаписью существующего тега (release.tag_exists)
  const openOverwrite = () => {
    if (!active || !current || active.kind !== 'publish') return
    const draft = active.publishDraft ?? null
    const tagParam = current.error?.params?.tag
    const existingTag =
      typeof tagParam === 'string' && tagParam !== ''
        ? tagParam
        : (draft?.tag ?? '')
    openPublish(draft?.names[0] ?? null, draft, existingTag)
  }

  const openRemove = (names: string[]) => {
    setRemoveError(null)
    setRemoveResult(null)
    setRemoveNames(names)
  }

  const confirmRemove = async () => {
    const names = removeNames
    if (!names || names.length === 0 || removing) return
    setRemoveNames(null)
    setRemoveError(null)
    setRemoveResult(null)
    setRemoving(true)
    try {
      const results = await api.removeTars(names)
      setRemoveResult(results)
      selection.clear()
    } catch (cause) {
      setRemoveError(distributionErrorBody(cause))
    } finally {
      setRemoving(false)
      await queryClient.invalidateQueries({ queryKey: distributionKeys.tars })
      await queryClient.invalidateQueries({ queryKey: ['library'] })
    }
  }

  // Раздел не мешает странице, пока список не прочитан и таров вне образов
  // нет, итога удаления нет и операции нет; ошибка чтения показывается
  // карточкой с повтором
  const hasOutcome = removeResult !== null || removeError !== null
  const showSection =
    hasOutcome ||
    active !== null ||
    tars.isError ||
    (tars.isSuccess && orphans.length > 0)
  if (!showSection) return null

  const failures = removeResult?.filter((result) => !result.removed) ?? []
  const allRemoved = removeResult !== null && failures.length === 0

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-3"
      data-testid="orphan-tars"
    >
      <div className="flex flex-col gap-1">
        <h2 id={titleId} className="m-0 text-lg font-medium">
          {t('orphanTars.title')}
        </h2>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('orphanTars.subtitle')}
        </p>
      </div>
      {demo && orphans.length > 0 ? (
        <p role="status" className="sbx-muted m-0 text-sm">
          {t('orphanTars.demoHint')}
        </p>
      ) : null}
      {tars.isError ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('orphanTars.loadFailed')}
            error={distributionErrorBody(tars.error)}
            namespaces={['distribution']}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void tars.refetch()}
          >
            {t('actions.retry', { ns: 'common' })}
          </Button>
        </div>
      ) : null}

      {removeResult ? (
        <Notification
          tone={allRemoved ? 'success' : 'warning'}
          title={
            allRemoved
              ? t('orphanTars.removedCount', {
                  count: formatNumber(removeResult.length, { lang: locale }),
                })
              : t('orphanTars.removeFailedTitle')
          }
          description={
            failures.length > 0 ? (
              <span className="flex flex-col gap-0.5">
                {failures.map((failure) => (
                  <span key={failure.name}>
                    {t('orphanTars.removeFailedItem', {
                      name: failure.name,
                      reason: messageText(
                        i18n,
                        failure.error ??
                          unknownOperationError(
                            'tar remove failed without error',
                          ),
                      ),
                    })}
                  </span>
                ))}
              </span>
            ) : undefined
          }
          onDismiss={() => setRemoveResult(null)}
        />
      ) : null}
      {removeError ? (
        <ApiErrorCard
          title={t('orphanTars.removeFailedTitle')}
          error={removeError}
          namespaces={['distribution']}
        />
      ) : null}

      {orphans.length > 0 ? (
        <>
          {!demo ? (
            <SelectionBar
              count={selection.selected.length}
              onClear={selection.clear}
            >
              <Button
                variant="destructive"
                size="sm"
                disabled={removing}
                onClick={() => openRemove(selection.selected.slice())}
              >
                {t('orphanTars.removeSelected')}
              </Button>
            </SelectionBar>
          ) : null}
          <div className="overflow-x-auto">
            <Table
              aria-label={t('orphanTars.tableLabel')}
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
                  <TableHead scope="col">{t('orphanTars.columnTar')}</TableHead>
                  <TableHead scope="col">
                    {t('orphanTars.columnSize')}
                  </TableHead>
                  <TableHead
                    scope="col"
                    className="sticky right-0 z-10 bg-surface"
                  >
                    {t('orphanTars.columnActions')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orphans.map((tar) => (
                  <TableRow
                    key={tar.name}
                    data-orphan-tar={tar.name}
                    className="group"
                  >
                    {demo ? null : (
                      <SelectionCell
                        checked={selection.isSelected(tar.name)}
                        label={t('orphanTars.selectName', { name: tar.name })}
                        onToggle={(modifiers) =>
                          selection.toggle(tar.name, modifiers)
                        }
                      />
                    )}
                    <TableCell className="sbx-mono break-all">
                      {tar.name}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatSize(tar.size, { lang: i18n.language })}
                    </TableCell>
                    <TableCell className="sticky right-0 z-10 bg-surface focus-within:z-30 group-hover:bg-surface-2">
                      {demo ? null : (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setCopyTarget(tar)}
                          >
                            {t('orphanTars.copyAction')}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => openPublish(tar.name)}
                          >
                            {t('orphanTars.publishAction')}
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={removing}
                            onClick={() => openRemove([tar.name])}
                          >
                            {t('actions.delete', { ns: 'common' })}
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      ) : null}

      {active && current ? (
        <div
          className="flex flex-col gap-2"
          role="status"
          data-testid="orphan-tar-operation"
        >
          <div className="flex flex-wrap items-center gap-2 text-md">
            <Link
              to="/operations/$id"
              params={{ id: current.id }}
              className="underline underline-offset-2 hover:text-fg-muted"
            >
              {active.kind === 'copy'
                ? t('tars.copying', { name: active.name })
                : t('tars.publishing', { name: active.name })}
            </Link>
            <StatusChip status={current.status} />
            <OperationCancelButton operation={current} />
          </div>
          {current.progress ? (
            <OperationProgressView progress={current.progress} />
          ) : null}
        </div>
      ) : null}
      {active && current?.status === 'failed' ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('tars.operationFailed')}
            error={
              current.error ??
              unknownOperationError('distribution operation failed')
            }
            namespaces={['distribution']}
          />
          {active.kind === 'publish' &&
          current.error?.code === 'release.tag_exists' ? (
            <Button variant="secondary" size="sm" onClick={openOverwrite}>
              {t('tars.publishOverwrite')}
            </Button>
          ) : null}
          <Link
            to="/operations/$id"
            params={{ id: current.id }}
            className="text-sm underline underline-offset-2 hover:text-fg-muted"
          >
            {t('tars.openLog')}
          </Link>
        </div>
      ) : null}

      <ConfirmDialog
        open={removeNames !== null}
        onClose={() => setRemoveNames(null)}
        onConfirm={() => void confirmRemove()}
        destructive
        title={t('orphanTars.removeTitle', {
          count: formatNumber(removeNames?.length ?? 0, { lang: locale }),
        })}
        description={t('orphanTars.removeDescription')}
        consequences={removeNames ?? []}
        confirmLabel={t('orphanTars.removeConfirm')}
      />

      {copyTarget !== null ? (
        <CopyTarDialog
          key={copyTarget.name}
          open
          tar={copyTarget}
          onClose={() => setCopyTarget(null)}
          onStarted={(operation, tarName) => {
            setCopyTarget(null)
            setActive({ kind: 'copy', name: tarName, operation })
          }}
        />
      ) : null}
      {publishTarget !== null ? (
        <PublishDialog
          key={publishTarget.id}
          open
          tars={orphans}
          initialName={publishTarget.initialName}
          initialDraft={publishTarget.draft}
          existingTag={publishTarget.existingTag || null}
          onClose={() => setPublishTarget(null)}
          onStarted={(operation, draft) => {
            setPublishTarget(null)
            setActive({
              kind: 'publish',
              name: draft.names.join(', '),
              operation,
              publishDraft: draft,
            })
          }}
        />
      ) : null}
    </section>
  )
}
