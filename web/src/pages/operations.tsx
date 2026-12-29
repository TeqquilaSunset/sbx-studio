// Список операций (FR-OPS-01): поиск по типу, объекту и идентификатору,
// фильтр статуса и постраничный вывод «Показать ещё» по 50. Состояние поиска
// и фильтра хранится в адресе (?q=, ?status=).

import { useMemo, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'

import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { OperationListItem } from '@/features/operations/OperationListItem'
import {
  OPERATIONS_MAX_LIMIT,
  OPERATIONS_PAGE_SIZE,
  operationMatchesQuery,
  operationMatchesStatus,
  parseOperationStatusFilter,
  type OperationStatusFilter,
} from '@/features/operations/list-query'
import { useOperationsPage } from '@/features/operations/use-operations'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'

export function OperationsPage() {
  const { t, i18n } = useTranslation('operations')
  const navigate = useNavigate()
  const search = useSearch({ from: '/operations' })
  const query = search.q ?? ''
  const status: OperationStatusFilter = search.status ?? 'all'
  const [limit, setLimit] = useState(OPERATIONS_PAGE_SIZE)

  const updateAddress = (
    nextQuery: string,
    nextStatus: OperationStatusFilter,
  ) => {
    const next: { q?: string; status?: OperationStatusFilter } = {}
    if (nextQuery !== '') next.q = nextQuery
    if (nextStatus !== 'all') next.status = nextStatus
    void navigate({ to: '/operations', search: next, replace: true })
  }

  const changeQuery = (value: string) => {
    updateAddress(value, status)
  }

  const changeStatus = (value: string) => {
    updateAddress(query, parseOperationStatusFilter(value))
  }

  const resetFilters = () => {
    updateAddress('', 'all')
  }

  const list = useOperationsPage(limit)
  const filtered = useMemo(
    () =>
      list.items.filter(
        (item) =>
          operationMatchesStatus(item, status) &&
          operationMatchesQuery(item, query),
      ),
    [list.items, status, query],
  )
  const hasFilters = query.trim() !== '' || status !== 'all'
  const showContent = !list.isPending && (!list.error || list.items.length > 0)

  return (
    <section aria-label={t('list.title')} className="flex flex-col gap-3">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('list.title')}
      </h1>
      {list.unreadable > 0 ? (
        <p
          role="status"
          className="m-0 flex flex-wrap items-center gap-2 text-md text-danger"
        >
          <CircleAlert aria-hidden className="size-4 flex-none" />
          <span>
            {t('list.unreadableWarning', {
              count: list.unreadable,
              countText: formatNumber(list.unreadable, {
                lang: i18n.language,
              }),
            })}
          </span>
        </p>
      ) : null}
      {list.isPending ? <LoadingState label={t('list.slowLoading')} /> : null}
      {list.error ? <ErrorState error={list.error} retry={list.retry} /> : null}
      {showContent ? (
        list.items.length === 0 && !hasFilters ? (
          <EmptyState title={t('list.empty')} hint={t('list.emptyHint')} />
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              <Field label={t('list.searchLabel')} className="max-w-[20rem]">
                <Input
                  type="search"
                  placeholder={t('list.searchPlaceholder')}
                  value={query}
                  onChange={(event) => changeQuery(event.target.value)}
                />
              </Field>
              <Field label={t('list.statusLabel')} className="max-w-[14rem]">
                <Select
                  value={status}
                  onChange={(event) => changeStatus(event.target.value)}
                >
                  <option value="all">{t('list.statusAll')}</option>
                  <option value="active">{t('list.statusActive')}</option>
                  <option value="failed">{t('list.statusFailed')}</option>
                  <option value="interrupted">
                    {t('list.statusInterrupted')}
                  </option>
                  <option value="succeeded">{t('list.statusSucceeded')}</option>
                </Select>
              </Field>
            </div>

            {filtered.length === 0 ? (
              <EmptyState
                title={t('list.filterEmpty')}
                hint={t('list.filterEmptyHint')}
                action={
                  <Button variant="secondary" onClick={resetFilters}>
                    {t('list.clearFilters')}
                  </Button>
                }
              />
            ) : (
              <div className="flex flex-col gap-2">
                {filtered.map((item) => (
                  <OperationListItem
                    key={item.id}
                    operation={item}
                    onOpen={(id) =>
                      void navigate({
                        to: '/operations/$id',
                        params: { id },
                      })
                    }
                  />
                ))}
              </div>
            )}

            {list.hasMore ? (
              <div className="flex justify-center pt-2">
                <Button
                  variant="secondary"
                  loading={list.loadingMore}
                  onClick={() =>
                    setLimit((current) =>
                      Math.min(
                        current + OPERATIONS_PAGE_SIZE,
                        OPERATIONS_MAX_LIMIT,
                      ),
                    )
                  }
                >
                  {t('list.showMore')}
                </Button>
              </div>
            ) : null}
          </>
        )
      ) : null}
    </section>
  )
}
