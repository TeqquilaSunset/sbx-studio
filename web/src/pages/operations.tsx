// Список операций (каркас механизма; полный экран — WP-1.8, T-1.8.4)

import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useOperations } from '@/shared/api/queries'

import { OperationListItem } from '@/features/operations/OperationListItem'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'

export function OperationsPage() {
  const { t } = useTranslation('operations')
  const navigate = useNavigate()
  const operations = useOperations()

  return (
    <section aria-label={t('list.title')}>
      <h1 className="m-0 mb-4 text-xl font-medium tracking-[-0.01em]">
        {t('list.title')}
      </h1>
      {operations.isPending ? <LoadingState label={t('list.title')} /> : null}
      {operations.isError ? (
        <ErrorState
          error={operations.error}
          retry={() => void operations.refetch()}
        />
      ) : null}
      {operations.isSuccess && operations.data.length === 0 ? (
        <EmptyState title={t('list.empty')} hint={t('list.emptyHint')} />
      ) : null}
      <div className="flex flex-col gap-2">
        {(operations.data ?? []).map((item) => (
          <OperationListItem
            key={item.id}
            operation={item}
            onOpen={(id) =>
              void navigate({ to: '/operations/$id', params: { id } })
            }
          />
        ))}
      </div>
    </section>
  )
}
