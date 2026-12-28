// Раздел «Импорт тара» (SC-20, T-3.11.10, FR-DST-03): импорт чужого тара в
// хранилище sbx — папка браузером каталогов ядра и имя файла. После
// переработки «Раздачи» таблицы таров на экране нет: тар образа и его
// действия переехали в карточку образа (вкладка «Шаблон и тар»); здесь
// остались импорт и шаблоны. Итог импорта — ссылка на созданный образ или
// подсказка, если паспорта в таре не было (T-3.13.78); при существующем
// образе предлагается заменить его повтором с replace. В демо-режиме импорт
// недоступен — пояснение.

import { useEffect, useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { hintText } from '@/features/shell/message-text'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Notification } from '@/shared/ui/notification'

import { ImportDialog } from './ImportDialog'
import { OperationCancelButton } from '@/features/operations/OperationCancelButton'
import { OperationProgressView } from './OperationProgressView'
import { distributionErrorBody, unknownOperationError } from './error-body'
import { useDistributionOperation, useImportTemplate } from './use-distribution'

const ISSUE_NAMESPACES = ['distribution', 'images', 'operations', 'common']

interface ActiveImport {
  name: string
  path: string
  operation: Operation
}

interface ImportOutcome {
  /** Образ, записанный в библиотеку шагом `image` */
  image: string | null
  /** Создан ли образ заново (false — заменён) */
  created: boolean
  /** Код подсказки, когда паспорта в таре не было */
  hint: string | null
}

function importOutcome(operation: Operation): ImportOutcome {
  const step = (operation.steps ?? []).find((item) => item.id === 'image')
  const detail = step?.detail as Record<string, unknown> | undefined
  if (
    step?.status === 'succeeded' &&
    typeof detail?.image === 'string' &&
    detail.image !== ''
  ) {
    return {
      image: detail.image,
      created: detail.created !== false,
      hint: null,
    }
  }
  if (step?.status === 'skipped' && detail?.reason === 'no_passport') {
    return {
      image: null,
      created: false,
      hint:
        typeof detail.hint === 'string' && detail.hint !== ''
          ? detail.hint
          : 'template.hint.create_image',
    }
  }
  return { image: null, created: false, hint: null }
}

function imageName(error: ErrorBody | null, fallback: string): string {
  const name = error?.params?.name
  return typeof name === 'string' && name !== '' ? name : fallback
}

export function ImportSection({
  initialImportOpen = false,
}: {
  /** Открыть диалог импорта тара сразу (переход с якорем import=1) */
  initialImportOpen?: boolean
} = {}) {
  const { t, i18n } = useTranslation('distribution')
  const titleId = useId()
  const status = useSystemStatus()
  const demo = status.data?.demo === true

  const [importOpen, setImportOpen] = useState(initialImportOpen)
  const [active, setActive] = useState<ActiveImport | null>(null)
  const [replaceTarget, setReplaceTarget] = useState<{
    name: string
    path: string
  } | null>(null)
  const [replaceError, setReplaceError] = useState<ErrorBody | null>(null)
  const prompted = useRef<string | null>(null)
  const importTemplate = useImportTemplate()
  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

  useEffect(() => {
    if (!active || !current) return
    if (current.status !== 'failed') return
    if (current.error?.code !== 'image.already_exists') return
    if (prompted.current === current.id) return
    prompted.current = current.id
    setReplaceTarget({
      name: imageName(current.error, active.name),
      path: active.path,
    })
  }, [active, current])

  const confirmReplace = () => {
    const target = replaceTarget
    if (!target || importTemplate.isPending) return
    setReplaceTarget(null)
    setReplaceError(null)
    importTemplate.mutate(
      { path: target.path, replace: true },
      {
        onSuccess: (operation) => {
          setActive({
            name: active?.name ?? target.name,
            path: target.path,
            operation,
          })
        },
        onError: (cause) => {
          setReplaceError(distributionErrorBody(cause))
        },
      },
    )
  }

  const outcome =
    active && current?.status === 'succeeded' ? importOutcome(current) : null

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={titleId} className="m-0 flex-1 text-lg font-medium">
          {t('importSection.title')}
        </h2>
        {!demo ? (
          <Button variant="primary" onClick={() => setImportOpen(true)}>
            {t('tars.import')}
          </Button>
        ) : null}
      </div>
      <p className="sbx-muted m-0 max-w-[70ch] text-md">
        {t('importSection.subtitle')}
      </p>
      {demo ? (
        <p role="status" className="sbx-muted m-0 text-md">
          {t('importSection.demoHint')}
        </p>
      ) : null}

      {active && current ? (
        <div
          className="flex flex-col gap-2"
          role="status"
          data-testid="import-operation-status"
        >
          <div className="flex flex-wrap items-center gap-2 text-md">
            <Link
              to="/operations/$id"
              params={{ id: current.id }}
              className="underline underline-offset-2 hover:text-fg-muted"
            >
              {t('tars.importing', { name: active.name })}
            </Link>
            <StatusChip status={current.status} />
            <OperationCancelButton operation={current} />
          </div>
          {current.progress ? (
            <OperationProgressView progress={current.progress} />
          ) : null}
          {outcome ? (
            outcome.image !== null ? (
              <Notification
                tone="success"
                title={t('tars.importDoneTitle', { name: active.name })}
                description={
                  outcome.created
                    ? t('tars.importImageCreated', { image: outcome.image })
                    : t('tars.importImageUpdated', { image: outcome.image })
                }
                action={
                  <Button variant="secondary" size="sm" asChild>
                    <Link to="/images" search={{ image: outcome.image }}>
                      {t('tars.openImage')}
                    </Link>
                  </Button>
                }
              />
            ) : outcome.hint !== null ? (
              <Notification
                tone="warning"
                title={t('tars.importDoneTitle', { name: active.name })}
                description={hintText(i18n, outcome.hint)}
                action={
                  <Button variant="secondary" size="sm" asChild>
                    <Link to="/images/new">{t('tars.createImage')}</Link>
                  </Button>
                }
              />
            ) : (
              <Notification
                tone="success"
                title={t('tars.importDoneTitle', { name: active.name })}
              />
            )
          ) : null}
        </div>
      ) : null}
      {replaceError ? (
        <ApiErrorCard
          title={t('tars.importFailed')}
          error={replaceError}
          namespaces={ISSUE_NAMESPACES}
        />
      ) : null}
      {active && current?.status === 'failed' ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('tars.operationFailed')}
            error={
              current.error ??
              unknownOperationError('distribution operation failed')
            }
            namespaces={ISSUE_NAMESPACES}
          />
          {current.error?.code === 'image.already_exists' ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                setReplaceTarget({
                  name: imageName(current.error ?? null, active.name),
                  path: active.path,
                })
              }
            >
              {t('tars.replaceImageAction')}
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

      <ImportDialog
        open={importOpen && !demo}
        onClose={() => setImportOpen(false)}
        onStarted={(operation, fileName, path) => {
          setReplaceError(null)
          setActive({ name: fileName, path, operation })
        }}
      />
      <ConfirmDialog
        open={replaceTarget !== null}
        onClose={() => setReplaceTarget(null)}
        onConfirm={confirmReplace}
        title={t('tars.replaceImageTitle')}
        description={t('tars.replaceImageDescription', {
          name: replaceTarget?.name ?? '',
        })}
        consequences={[
          t('tars.replaceImageConsequence', {
            name: replaceTarget?.name ?? '',
          }),
        ]}
        confirmLabel={t('tars.replaceImageConfirm')}
      />
    </section>
  )
}
