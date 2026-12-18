// Вкладка «Тома» редактора образа и одноимённый блок мастера (FR-VOL-01,
// T-3.7.5): таблица путей, размера, прав и признака tmpfs. Ошибки проверки
// ядра приходят в details сохранения ключами volumes[N].<поле> и подсвечивают
// строку; тексты ошибок — из словаря images (запасной слой common).

import { Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { ErrorDetail } from '@/shared/api/contracts'
import { issueText } from '@/features/network/issue-text'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import type { ImageDocument, ImageVolumeDocument } from './model'
import { isVolumeRowIssueKey, volumeIssuesByRow } from './volumes-model'

export interface VolumesBlockProps {
  volumes: readonly ImageVolumeDocument[]
  onChange: (volumes: ImageVolumeDocument[]) => void
  serverIssues?: readonly ErrorDetail[]
  heading?: string
  hint?: string
}

const EMPTY_VOLUME: ImageVolumeDocument = {
  path: '',
  size: null,
  mode: null,
  tmpfs: false,
}

export function VolumesBlock({
  volumes,
  onChange,
  serverIssues,
  heading,
  hint,
}: VolumesBlockProps) {
  const { t, i18n } = useTranslation(['images', 'common'])
  const issues = volumeIssuesByRow(serverIssues)
  const generalIssues = (serverIssues ?? []).filter(
    (detail) => !isVolumeRowIssueKey(detail.key ?? ''),
  )

  const update = (index: number, changes: Partial<ImageVolumeDocument>) => {
    onChange(
      volumes.map((volume, current) =>
        current === index ? { ...volume, ...changes } : volume,
      ),
    )
  }

  const textOf = (detail: ErrorDetail | undefined): string | undefined =>
    detail
      ? issueText(i18n, detail, ['images', 'network', 'common'])
      : undefined

  return (
    <div className="flex max-w-[900px] flex-col gap-3">
      {heading ? <h2 className="m-0 text-lg font-medium">{heading}</h2> : null}
      {hint ? <p className="sbx-muted m-0 text-md">{hint}</p> : null}
      {generalIssues.length > 0 ? (
        <div
          role="alert"
          className="flex flex-col gap-1 rounded-xs border border-danger bg-surface px-3 py-2"
        >
          {generalIssues.map((detail, index) => (
            <p key={index} className="m-0 text-sm text-danger">
              {textOf(detail)}
            </p>
          ))}
        </div>
      ) : null}
      {volumes.length === 0 ? (
        <p className="sbx-muted m-0 text-md">{t('editor.volumesEmpty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('editor.volumesTitle')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t('editor.volumePathColumn')}
                </TableHead>
                <TableHead scope="col">
                  {t('editor.volumeSizeColumn')}
                </TableHead>
                <TableHead scope="col">
                  {t('editor.volumeModeColumn')}
                </TableHead>
                <TableHead scope="col">
                  {t('editor.volumeTmpfsColumn')}
                </TableHead>
                <TableHead scope="col">
                  {t('editor.volumeActionsColumn')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {volumes.map((volume, index) => {
                const number = index + 1
                const rowIssues = issues.get(index)
                const invalid = rowIssues !== undefined && rowIssues.size > 0
                const pathError = textOf(rowIssues?.get('path'))
                const sizeError = textOf(rowIssues?.get('size'))
                const modeError = textOf(rowIssues?.get('mode'))
                const tmpfsError = textOf(rowIssues?.get('tmpfs'))
                const otherErrors = rowIssues
                  ? [...rowIssues.entries()].filter(
                      ([field]) =>
                        !['path', 'size', 'mode', 'tmpfs'].includes(field),
                    )
                  : []
                return (
                  <TableRow
                    key={index}
                    className={invalid ? 'bg-danger-bg' : undefined}
                  >
                    <TableCell>
                      <Field
                        label={
                          <span className="sr-only">
                            {t('editor.volumePathLabel', { number })}
                          </span>
                        }
                        error={pathError}
                        className="min-w-56"
                      >
                        <Input
                          mono
                          value={volume.path}
                          placeholder="/home/agent/.local/share"
                          aria-invalid={pathError ? true : undefined}
                          onChange={(event) =>
                            update(index, { path: event.target.value })
                          }
                        />
                      </Field>
                    </TableCell>
                    <TableCell>
                      <Field
                        label={
                          <span className="sr-only">
                            {t('editor.volumeSizeLabel', { number })}
                          </span>
                        }
                        error={sizeError}
                        className="w-28"
                      >
                        <Input
                          mono
                          value={volume.size ?? ''}
                          placeholder="2g"
                          aria-invalid={sizeError ? true : undefined}
                          onChange={(event) =>
                            update(index, {
                              size:
                                event.target.value === ''
                                  ? null
                                  : event.target.value,
                            })
                          }
                        />
                      </Field>
                    </TableCell>
                    <TableCell>
                      <Field
                        label={
                          <span className="sr-only">
                            {t('editor.volumeModeLabel', { number })}
                          </span>
                        }
                        error={modeError}
                        className="w-24"
                      >
                        <Input
                          mono
                          value={volume.mode ?? ''}
                          placeholder="0755"
                          aria-invalid={modeError ? true : undefined}
                          onChange={(event) =>
                            update(index, {
                              mode:
                                event.target.value === ''
                                  ? null
                                  : event.target.value,
                            })
                          }
                        />
                      </Field>
                    </TableCell>
                    <TableCell>
                      <Checkbox
                        label={
                          <span className="sr-only">
                            {t('editor.volumeTmpfsLabel', { number })}
                          </span>
                        }
                        inputProps={{
                          checked: volume.tmpfs,
                          onChange: (event) =>
                            update(index, { tmpfs: event.target.checked }),
                        }}
                      />
                      {tmpfsError ? (
                        <p role="alert" className="m-0 text-sm text-danger">
                          {tmpfsError}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('editor.volumeRemove', { number })}
                          onClick={() =>
                            onChange(
                              volumes.filter((_, current) => current !== index),
                            )
                          }
                        >
                          <X aria-hidden />
                        </Button>
                        {otherErrors.map(([field, detail]) => (
                          <p
                            key={field}
                            role="alert"
                            className="m-0 text-sm text-danger"
                          >
                            {textOf(detail)}
                          </p>
                        ))}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onChange([...volumes, { ...EMPTY_VOLUME }])}
        >
          <Plus aria-hidden />
          {t('editor.volumeAdd')}
        </Button>
      </div>
    </div>
  )
}

export interface VolumesTabProps {
  draft: ImageDocument
  patch: (changes: Partial<ImageDocument>) => void
  serverIssues?: readonly ErrorDetail[]
}

export function VolumesTab({ draft, patch, serverIssues }: VolumesTabProps) {
  const { t } = useTranslation('images')
  return (
    <VolumesBlock
      volumes={draft.volumes}
      onChange={(volumes) => patch({ volumes })}
      serverIssues={serverIssues}
      heading={t('editor.volumesTitle')}
      hint={t('editor.volumesHint')}
    />
  )
}
