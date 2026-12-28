// Раздел «Импорт тара» (SC-20, T-3.11.10, FR-DST-03): импорт чужого тара в
// хранилище sbx — папка браузером каталогов ядра и имя файла. После
// переработки «Раздачи» таблицы таров на экране нет: тар образа и его
// действия переехали в карточку образа (вкладка «Шаблон и тар»); здесь
// остались импорт и шаблоны. В демо-режиме импорт недоступен — пояснение.

import { useId, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { Operation } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { Button } from '@/shared/ui/button'

import { ImportDialog } from './ImportDialog'
import { OperationCancelButton } from './OperationCancelButton'
import { OperationProgressView } from './OperationProgressView'
import { unknownOperationError } from './error-body'
import { useDistributionOperation } from './use-distribution'

interface ActiveImport {
  name: string
  operation: Operation
}

export function ImportSection({
  initialImportOpen = false,
}: {
  /** Открыть диалог импорта тара сразу (переход с якорем import=1) */
  initialImportOpen?: boolean
} = {}) {
  const { t } = useTranslation('distribution')
  const titleId = useId()
  const status = useSystemStatus()
  const demo = status.data?.demo === true

  const [importOpen, setImportOpen] = useState(initialImportOpen)
  const [active, setActive] = useState<ActiveImport | null>(null)
  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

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
        onStarted={(operation, fileName) => {
          setActive({ name: fileName, operation })
        }}
      />
    </section>
  )
}
