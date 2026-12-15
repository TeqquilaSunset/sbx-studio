// Обзор (T-1.8.5, FR-DASH-01/05/06, FR-GEN-10/12): состояние окружения
// по SystemStatus — версия, клиент и демон sbx, предупреждение кодом из
// словаря, «sbx не найден» — и последние операции; клик по операции открывает
// журнал. Метка демо-режима — одна, в верхней строке каркаса (6.7).
// Обновление — по кнопке и по событиям system.status и op.updated через мост
// (shared/api/bridge).

import { useId } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw, TriangleAlert } from 'lucide-react'

import { queryKeys, type SbxInfo } from '@/shared/api'
import { useOperations, useSystemStatus } from '@/shared/api/queries'
import { formatNumber, formatRelativeTime } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { Banner, BannerAction } from '@/shared/ui/banner'
import { KeyValueList } from '@/shared/ui/key-value'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'

import { OperationListItem } from '@/features/operations/OperationListItem'
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SbxMissingState,
} from '@/features/shell/states'
import { messageText } from '@/features/shell/message-text'

const RECENT_LIMIT = 5

/** Метка демона: слово из словаря или исходное состояние моноширинно */
function DaemonBadge({ sbx }: { sbx: SbxInfo | null | undefined }) {
  const { t, i18n } = useTranslation('shell')
  if (!sbx || !sbx.daemonState) {
    return <span>—</span>
  }
  const state = sbx.daemonState
  const tone: StatusTone =
    state === 'running'
      ? 'success'
      : state === 'stopped'
        ? 'warning'
        : 'neutral'
  const label = i18n.exists(`daemon.${state}`, { ns: 'shell' })
    ? t(`daemon.${state}`)
    : state
  return <StatusBadge tone={tone}>{label}</StatusBadge>
}

export function OverviewPage() {
  const { t, i18n } = useTranslation('overview')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const locale = useLocale()
  const status = useSystemStatus()
  const operations = useOperations()

  const envTitleId = useId()
  const opsTitleId = useId()

  // Кнопка: немедленное перечитывание; иначе данные приходят по событиям
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.status })
    void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
  }

  const data = status.data
  const recent = (operations.data ?? []).slice(0, RECENT_LIMIT)
  const sbxMissing =
    data !== undefined && (data.sbx === null || data.sbx === undefined)

  return (
    <section aria-label={t('title')} className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          onClick={refresh}
          title={t('refreshAria')}
        >
          <RefreshCw aria-hidden />
          {t('refresh')}
        </Button>
      </div>

      {status.isPending ? <LoadingState label={t('title')} /> : null}
      {status.isError ? (
        <ErrorState error={status.error} retry={() => void status.refetch()} />
      ) : null}

      {data ? (
        <>
          {sbxMissing ? (
            <SbxMissingState
              action={
                <BannerAction
                  onClick={() => {
                    void navigate({ to: '/settings' })
                  }}
                >
                  {t('sbxMissingAction')}
                </BannerAction>
              }
            />
          ) : null}
          {data.warning ? (
            <Banner
              icon={TriangleAlert}
              title={t('warningTitle')}
              description={messageText(i18n, data.warning)}
            />
          ) : null}

          <section aria-labelledby={envTitleId} className="flex flex-col gap-3">
            <h2 id={envTitleId} className="m-0 text-lg font-medium">
              {t('environment')}
            </h2>
            <KeyValueList
              items={[
                { term: t('core.version'), value: data.version, mono: true },
                {
                  term: t('core.port'),
                  value: formatNumber(data.port, { lang: locale }),
                  mono: true,
                },
                {
                  term: t('core.startedAt'),
                  value: formatRelativeTime(new Date(data.startedAt), {
                    lang: locale,
                  }),
                },
                {
                  term: t('core.client'),
                  value: data.sbx?.clientVersion ?? '—',
                  mono: true,
                },
                {
                  term: t('core.server'),
                  value: data.sbx?.serverVersion ?? '—',
                  mono: true,
                },
                {
                  term: t('core.daemon'),
                  value: <DaemonBadge sbx={data.sbx} />,
                },
              ]}
            />
          </section>

          <section aria-labelledby={opsTitleId} className="flex flex-col gap-3">
            <h2 id={opsTitleId} className="m-0 text-lg font-medium">
              {t('operations')}
            </h2>
            {operations.isPending ? (
              <LoadingState label={t('operations')} />
            ) : operations.isError ? (
              <ErrorState
                error={operations.error}
                retry={() => void operations.refetch()}
              />
            ) : recent.length === 0 ? (
              <EmptyState
                title={t('operationsEmpty')}
                hint={t('operationsEmptyHint')}
              />
            ) : (
              <div className="flex flex-col gap-2">
                {recent.map((operation) => (
                  <OperationListItem
                    key={operation.id}
                    operation={operation}
                    onOpen={(id) => {
                      void navigate({ to: '/operations/$id', params: { id } })
                    }}
                  />
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </section>
  )
}
