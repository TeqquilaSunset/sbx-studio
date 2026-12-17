// Вкладка «Файлы» карточки песочницы (FR-SBX-06): просмотр папок внутри
// песочницы; выгрузка и загрузка — версия 0.2 (FR-SBX-09).

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { SandboxDirEntry } from '@/shared/api/contracts'
import type { SandboxInfo } from '@/shared/api/domains/sandboxes'
import { EmptyState, ErrorCard } from '@/features/shell/states'
import { formatDateTime, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { sandboxErrorBody } from './error-body'
import { useSandboxDir } from './use-sandboxes'

export interface SandboxFilesTabProps {
  /** Имя песочницы */
  name: string
  /** Карточка песочницы: состояние и рабочий каталог */
  info: SandboxInfo
}

const DEFAULT_PATH = '/home/agent'

const KIND_KEYS: Record<SandboxDirEntry['kind'], string> = {
  dir: 'card.files.kindDir',
  file: 'card.files.kindFile',
  link: 'card.files.kindLink',
  other: 'card.files.kindOther',
}

const FILE_ERROR_KEYS: Record<string, string> = {
  'sandbox.files.not_found': 'card.files.notFound',
  'sandbox.files.not_dir': 'card.files.notDir',
  'sandbox.files.permission_denied': 'card.files.permissionDenied',
  'sandbox.files.path_invalid': 'card.files.pathInvalid',
}

function parentPath(path: string): string | null {
  if (path === '/' || path === '') return null
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

function childPath(path: string, name: string): string {
  return path === '/' ? `/${name}` : `${path}/${name}`
}

interface Crumb {
  label: string
  path: string
}

function pathCrumbs(path: string): Crumb[] {
  const crumbs: Crumb[] = [{ label: '/', path: '/' }]
  let current = ''
  for (const segment of path.split('/')) {
    if (segment === '') continue
    current = `${current}/${segment}`
    crumbs.push({ label: segment, path: current })
  }
  return crumbs
}

function FilesError({ error }: { error: unknown }) {
  const { t } = useTranslation('sandboxes')
  const body = sandboxErrorBody(error)
  const key = FILE_ERROR_KEYS[body.code]
  if (key === undefined) {
    return <ErrorCard error={body} />
  }
  return (
    <div role="alert" className="flex flex-col items-start gap-1">
      <p className="m-0 text-sm font-medium text-danger">{t(key)}</p>
      {body.technical !== '' ? (
        <p className="sbx-mono sbx-muted m-0 text-xs break-all">
          {body.technical}
        </p>
      ) : null}
    </div>
  )
}

function FilesBrowser({ name, info }: SandboxFilesTabProps) {
  const { t } = useTranslation('sandboxes')
  const locale = useLocale()
  const [path, setPath] = useState(info.effectiveWorkingDir || DEFAULT_PATH)
  const running = info.state === 'running'
  const dir = useSandboxDir(name, path, running)

  if (!running) {
    return (
      <div className="flex flex-col gap-4">
        <EmptyState
          title={t('card.files.stopped')}
          hint={t('card.files.startHint')}
        />
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('card.files.note')}
        </p>
      </div>
    )
  }

  const data = dir.data
  const parent = data?.parent ?? parentPath(path)
  const upDisabled = data === undefined ? path === '/' : data.parent === null
  const crumbs = pathCrumbs(path)
  const entries = data?.entries ?? []

  return (
    <div className="flex flex-col gap-4">
      <nav
        aria-label={t('card.tabs.files')}
        className="flex flex-wrap items-center gap-2"
      >
        <Button
          variant="secondary"
          size="sm"
          disabled={upDisabled}
          onClick={() => {
            if (parent !== null) setPath(parent)
          }}
        >
          {t('card.files.up')}
        </Button>
        <div className="flex flex-wrap items-center gap-1">
          {crumbs.map((crumb) => (
            <Button
              key={crumb.path}
              variant="ghost"
              size="sm"
              className="sbx-mono"
              onClick={() => setPath(crumb.path)}
            >
              {crumb.label}
            </Button>
          ))}
        </div>
        <span className="sbx-mono text-sm">{path}</span>
      </nav>

      {dir.isPending ? (
        <p role="status" className="sbx-muted m-0 text-sm">
          {t('card.files.loading')}
        </p>
      ) : dir.isError ? (
        <FilesError error={dir.error} />
      ) : entries.length === 0 ? (
        <p role="status" className="sbx-muted m-0 text-sm">
          {t('card.files.empty')}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('card.tabs.files')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('card.files.columnName')}</TableHead>
                <TableHead scope="col">{t('card.files.columnSize')}</TableHead>
                <TableHead scope="col">
                  {t('card.files.columnModified')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => {
                const kindText = t(KIND_KEYS[entry.kind])
                const target = entry.target ?? null
                return (
                  <TableRow key={`${entry.kind}:${entry.name}`}>
                    <TableCell>
                      <span className="inline-flex flex-wrap items-center gap-2">
                        {entry.kind === 'dir' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="sbx-mono"
                            onClick={() => setPath(childPath(path, entry.name))}
                          >
                            {entry.name}
                          </Button>
                        ) : (
                          <span
                            className="sbx-mono"
                            title={kindText}
                            aria-label={kindText}
                          >
                            {entry.name}
                          </span>
                        )}
                        {entry.kind === 'link' && target ? (
                          <span className="sbx-mono sbx-muted text-sm">
                            {target}
                          </span>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell className="sbx-mono whitespace-nowrap">
                      {entry.kind === 'file' && entry.size != null
                        ? formatSize(entry.size, { lang: locale })
                        : t('card.state.none')}
                    </TableCell>
                    <TableCell className="sbx-mono whitespace-nowrap">
                      {entry.modifiedAt != null
                        ? formatDateTime(new Date(entry.modifiedAt * 1000), {
                            lang: locale,
                          })
                        : t('card.state.none')}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('card.files.note')}
      </p>
    </div>
  )
}

export function SandboxFilesTab(props: SandboxFilesTabProps) {
  return <FilesBrowser key={props.name} {...props} />
}
