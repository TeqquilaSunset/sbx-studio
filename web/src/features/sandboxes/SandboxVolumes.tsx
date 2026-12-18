// Блок «Тома» во вкладке «Состояние» карточки песочницы (FR-VOL-01…03):
// постоянные тома этой песочницы — путь, размер и признак монтирования.
// Пусто — пояснение, что у песочницы нет постоянных томов.

import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import { ErrorCard, LoadingState } from '@/features/shell/states'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

export interface SandboxVolumesProps {
  /** Имя песочницы: список её томов (`GET /volumes?sandbox=имя`) */
  sandbox: string
}

export function SandboxVolumes({ sandbox }: SandboxVolumesProps) {
  const { t } = useTranslation(['volumes', 'common'])
  const query = useQuery({
    queryKey: ['volumes', 'list', sandbox],
    queryFn: () => api.listVolumes(sandbox),
    enabled: sandbox !== '',
  })

  return (
    <section
      aria-labelledby="sandbox-volumes-heading"
      className="flex flex-col gap-2"
    >
      <h2 id="sandbox-volumes-heading" className="m-0 text-lg font-medium">
        {t('sandbox.heading')}
      </h2>
      {sandbox === '' ? null : query.isPending ? (
        <LoadingState label={t('sandbox.loading')} />
      ) : query.isError ? (
        query.error instanceof ApiError ? (
          <ErrorCard error={query.error.body} />
        ) : (
          <p role="alert" className="m-0 text-sm text-danger">
            {t('sandbox.loadFailed')}
          </p>
        )
      ) : (query.data ?? []).length === 0 ? (
        <p className="sbx-muted m-0 text-sm">{t('sandbox.empty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('sandbox.heading')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('sandbox.columnPath')}</TableHead>
                <TableHead scope="col">{t('sandbox.columnSize')}</TableHead>
                <TableHead scope="col">{t('sandbox.columnMounted')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(query.data ?? []).map((volume) => (
                <TableRow key={volume.name}>
                  <TableCell className="sbx-mono">
                    {volume.path || '—'}
                  </TableCell>
                  <TableCell>
                    {volume.size == null || volume.size === ''
                      ? '—'
                      : volume.size}
                  </TableCell>
                  <TableCell>
                    {volume.mounted
                      ? t('sandbox.mounted')
                      : t('sandbox.unmounted')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
