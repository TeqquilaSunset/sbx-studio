// Раздел «Тары вне образов библиотеки» (SC-20, T-3.11.10, FR-DST-04/05): тары
// папки раздачи, у которых в библиотеке нет образа с тем же именем и версией
// — прошлые версии, удалённые или переименованные образы. После переноса
// таров в карточку образа (вкладка «Шаблон и тар») они остались бы без
// действий; здесь копирование в папку и публикация на GitHub теми же
// диалогами, что и в карточке. Раздел показывается, только когда такие тары
// есть; в демо-режиме действия скрыты с пояснением.

import { useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { Operation, TarView } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { StatusChip } from '@/features/operations/status'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'

import { CopyTarDialog } from './CopyTarDialog'
import { unknownOperationError } from './error-body'
import { OperationProgressView } from './OperationProgressView'
import { PublishDialog, type PublishDraft } from './PublishDialog'
import { useDistributionOperation, useTars } from './use-distribution'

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
  const titleId = useId()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const tars = useTars()

  const [copyTarget, setCopyTarget] = useState<TarView | null>(null)
  const [publishTarget, setPublishTarget] = useState<PublishTarget | null>(null)
  const [active, setActive] = useState<ActiveOperation | null>(null)
  const publishSeq = useRef(0)

  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

  const allTars = tars.data ?? []
  // Без образа библиотеки с тем же именем и версией — решает ядро (image = null)
  const orphans = allTars.filter((tar) => tar.image === null)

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

  // Список ещё читается или не прочитан, и таров вне образов нет —
  // раздел не мешает остальной странице
  if (!tars.isSuccess && active === null) return null
  if (tars.isSuccess && orphans.length === 0 && active === null) return null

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
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {orphans.map((tar) => (
          <li
            key={tar.name}
            data-orphan-tar={tar.name}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xs border border-border p-2"
          >
            <span className="sbx-mono min-w-0 flex-1 break-all">
              {tar.name}
            </span>
            <span className="sbx-muted text-sm">
              {formatSize(tar.size, { lang: i18n.language })}
            </span>
            {demo ? null : (
              <>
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
              </>
            )}
          </li>
        ))}
      </ul>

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
