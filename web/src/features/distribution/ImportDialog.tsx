// Диалог импорта тара (T-2.3.9, FR-DST-03): папка выбирается браузером
// каталогов ядра, имя файла <имя>-<версия>.tar вводится полем. Импорт —
// операция template.load; сумма проверяется ядром, при несовпадении
// операция завершается ошибкой tar.checksum_mismatch.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { FolderPicker } from '@/features/onboarding/FolderPicker'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { distributionErrorBody } from './error-body'
import { useImportTemplate } from './use-distribution'

export interface ImportDialogProps {
  open: boolean
  onClose: () => void
  /** Операция подана: показать строку «Импортирую …» со статусом */
  onStarted: (operation: Operation, fileName: string, path: string) => void
}

/** Абсолютный путь из папки и имени файла; разделитель — «/», ядро его понимает */
function joinPath(folder: string, fileName: string): string {
  const base = folder.replace(/[\\/]+$/, '')
  return `${base}/${fileName}`
}

/** Архивы с другим сжатием тара: ядро их не принимает — нужен именно .tar */
const COMPRESSED_TAR_RE = /\.(tar\.gz|tgz|tar\.bz2|tar\.xz|tar\.zst)$/i

function fileNameError(fileName: string): string | null {
  if (fileName === '') return null
  if (fileName.includes('/') || fileName.includes('\\')) return 'invalid'
  if (fileName.toLowerCase().endsWith('.tar')) return null
  if (COMPRESSED_TAR_RE.test(fileName)) return 'compressed'
  return 'invalid'
}

export function ImportDialog({ open, onClose, onStarted }: ImportDialogProps) {
  const { t } = useTranslation(['distribution', 'common'])
  const importTemplate = useImportTemplate()
  const [folder, setFolder] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<ErrorBody | null>(null)

  const trimmed = fileName.trim()
  const fileError = fileNameError(trimmed)
  const invalid = fileError !== null
  const canSubmit =
    folder !== null && trimmed !== '' && !invalid && !importTemplate.isPending

  const reset = () => {
    setFolder(null)
    setFileName('')
    setPicking(false)
    setError(null)
  }

  const handleClose = () => {
    reset()
    onClose()
  }

  const submit = () => {
    if (!canSubmit || folder === null) return
    setError(null)
    const path = joinPath(folder, trimmed)
    importTemplate.mutate(
      { path },
      {
        onSuccess: (operation) => {
          const name = trimmed
          onStarted(operation, name, path)
          reset()
          onClose()
        },
        onError: (cause) => {
          setError(distributionErrorBody(cause))
        },
      },
    )
  }

  return (
    <>
      <Dialog
        open={open && !picking}
        onClose={handleClose}
        title={t('tars.importDialogTitle')}
        size="md"
        onPrimary={submit}
        footer={
          <>
            <Button variant="secondary" onClick={handleClose}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!canSubmit}
              loading={importTemplate.isPending}
              onClick={submit}
            >
              {t('tars.importConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {error ? (
            <ApiErrorCard
              title={t('tars.importFailed')}
              error={error}
              namespaces={['distribution', 'images']}
            />
          ) : null}
          <div className="flex flex-col gap-1">
            <span className="font-medium">{t('tars.importFolder')}</span>
            <div className="flex items-center gap-2">
              <p className="sbx-mono m-0 min-w-0 flex-1 truncate text-md text-fg-muted">
                {folder ?? '—'}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPicking(true)}
              >
                {t('tars.importChooseFolder')}
              </Button>
            </div>
            <p className="sbx-muted m-0 text-sm">
              {t('tars.importFolderHint')}
            </p>
          </div>
          <Field
            label={t('tars.importFileName')}
            hint={t('tars.importFileNameHint')}
            error={
              fileError === 'compressed'
                ? t('tars.importFileNameNeedsTar')
                : invalid
                  ? t('tars.importFileNameInvalid')
                  : undefined
            }
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={fileName}
              placeholder={t('tars.importFileNamePlaceholder')}
              onChange={(event) => {
                setFileName(event.target.value)
                setError(null)
              }}
            />
          </Field>
        </div>
      </Dialog>
      {open && picking ? (
        <FolderPicker
          open
          onClose={() => setPicking(false)}
          onChoose={(path) => {
            setFolder(path)
            setPicking(false)
          }}
        />
      ) : null}
    </>
  )
}
