// Таблица переменных окружения (SC-15, FR-ENV-03/05): имя, значение,
// источник. Одна таблица для эффективных переменных образа и фактических
// переменных песочницы; значения, похожие на ключи, приходят под маской
// и показываются только по явному «Показать» до «Скрыть» или ухода со страницы.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import type { EnvEntry, ErrorBody } from '@/shared/api/contracts'
import { issueText } from '@/features/network/issue-text'
import { EmptyState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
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
  /** Имя песочницы: задано — у секретоподобных строк есть «Показать» */
  sandbox?: string
}

export function EnvEntriesTable({
  entries,
  kind,
  ariaLabel,
  emptyTitle,
  emptyHint,
  sandbox,
}: EnvEntriesTableProps) {
  const { t, i18n } = useTranslation('environment')
  const [revealed, setRevealed] = useState<ReadonlyMap<string, string>>(
    new Map(),
  )
  const [revealing, setRevealing] = useState<string | null>(null)
  const [revealError, setRevealError] = useState<{
    name: string
    body: ErrorBody
  } | null>(null)

  if (entries.length === 0) {
    return <EmptyState title={emptyTitle} hint={emptyHint} />
  }

  const showValue = (variable: string): void => {
    if (sandbox === undefined || revealing !== null) return
    setRevealError(null)
    setRevealing(variable)
    void api
      .revealSandboxEnv(sandbox, variable)
      .then((result) => {
        setRevealed((previous) => new Map(previous).set(variable, result.value))
      })
      .catch((error: unknown) => {
        const body: ErrorBody =
          error instanceof ApiError
            ? error.body
            : {
                code: 'api.unknown',
                params: {},
                technical:
                  error instanceof Error ? error.message : String(error),
                details: [],
                hints: [],
                output: '',
              }
        setRevealError({ name: variable, body })
      })
      .finally(() => {
        setRevealing(null)
      })
  }

  const hideValue = (variable: string): void => {
    setRevealed((previous) => {
      const next = new Map(previous)
      next.delete(variable)
      return next
    })
    setRevealError((current) => (current?.name === variable ? null : current))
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
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{revealed.get(entry.name) ?? entry.value}</span>
                    {revealed.has(entry.name) ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={t('variables.sandboxSection.hideAria', {
                          name: entry.name,
                        })}
                        onClick={() => hideValue(entry.name)}
                      >
                        {t('variables.sandboxSection.hide')}
                      </Button>
                    ) : sandbox !== undefined ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={revealing === entry.name}
                        disabled={
                          revealing !== null && revealing !== entry.name
                        }
                        aria-label={t('variables.sandboxSection.showAria', {
                          name: entry.name,
                        })}
                        onClick={() => showValue(entry.name)}
                      >
                        {t('variables.sandboxSection.show')}
                      </Button>
                    ) : null}
                    {revealError?.name === entry.name ? (
                      <span role="alert" className="text-sm text-danger">
                        {issueText(i18n, revealError.body, [
                          'environment',
                          'images',
                          'common',
                        ])}
                      </span>
                    ) : null}
                  </div>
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
