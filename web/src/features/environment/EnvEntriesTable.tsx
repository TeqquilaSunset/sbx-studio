// Таблица переменных окружения (SC-15, FR-ENV-03/05): имя, значение,
// источник. Одна таблица для эффективных переменных образа и фактических
// переменных песочницы; значения, похожие на ключи, скрыты ядром.

import { useTranslation } from 'react-i18next'

import type { EnvEntry } from '@/shared/api/contracts'
import { EmptyState } from '@/features/shell/states'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { envSourceText, type EnvTableKind } from './env-model'

export interface EnvEntriesTableProps {
  entries: readonly EnvEntry[]
  kind: EnvTableKind
  ariaLabel: string
  emptyTitle: string
  emptyHint?: string
}

export function EnvEntriesTable({
  entries,
  kind,
  ariaLabel,
  emptyTitle,
  emptyHint,
}: EnvEntriesTableProps) {
  const { t } = useTranslation('environment')

  if (entries.length === 0) {
    return <EmptyState title={emptyTitle} hint={emptyHint} />
  }

  const columns = `variables.${kind === 'image' ? 'imageSection' : 'sandboxSection'}`

  return (
    <div className="overflow-x-auto">
      <Table aria-label={ariaLabel}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t(`${columns}.columnName`)}</TableHead>
            <TableHead scope="col">{t(`${columns}.columnValue`)}</TableHead>
            <TableHead scope="col">{t(`${columns}.columnSource`)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((entry) => (
            <TableRow key={entry.name}>
              <TableCell className="sbx-mono">{entry.name}</TableCell>
              <TableCell className="sbx-mono break-all">
                {entry.secretLike ? (
                  <span className="sbx-muted">
                    {t('variables.sandboxSection.hiddenByCore')}
                  </span>
                ) : (
                  entry.value
                )}
              </TableCell>
              <TableCell>
                {envSourceText(entry.source, kind, (key, options) =>
                  options === undefined ? t(key) : t(key, options),
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
