// Диалог копирования тара в папку (T-3.5.1, FR-DST-04): папка выбирается
// браузером каталогов ядра; для синхронизируемой с облаком или сетью папки
// ядро отвечает tar.destination_synced — показывается предупреждение по виду
// папки с повтором с confirmed: true. Операция dist.copy идёт с журналом и
// прогрессом по байтам.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TriangleAlert } from 'lucide-react'

import type {
  ErrorBody,
  Operation,
  TarCopyBody,
  TarView,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { FolderPicker } from '@/features/onboarding/FolderPicker'
import { hintText } from '@/features/shell/message-text'
import { Banner } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'

import { distributionErrorBody } from './error-body'
import { useCopyTar } from './use-distribution'

export interface CopyTarDialogProps {
  open: boolean
  tar: TarView
  onClose: () => void
  /** Операция подана: строка «Копирую … в папку» с прогрессом */
  onStarted: (operation: Operation, tarName: string) => void
}

export function CopyTarDialog({
  open,
  tar,
  onClose,
  onStarted,
}: CopyTarDialogProps) {
  const { t, i18n } = useTranslation(['distribution', 'common'])
  const copyTar = useCopyTar()
  const [destination, setDestination] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<ErrorBody | null>(null)
  const [syncedKind, setSyncedKind] = useState<string | null>(null)

  const reset = () => {
    setDestination(null)
    setPicking(false)
    setError(null)
    setSyncedKind(null)
  }

  const handleClose = () => {
    // Пока запрос подачи операции в полёте, диалог не закрывается: иначе
    // его результат или ошибка потеряются.
    if (copyTar.isPending) return
    reset()
    onClose()
  }

  const chooseFolder = () => {
    setPicking(true)
  }

  const submit = (confirmed: boolean) => {
    if (destination === null || copyTar.isPending) return
    setError(null)
    setSyncedKind(null)
    const body: TarCopyBody = { destination, confirmed }
    copyTar.mutate(
      { name: tar.name, body },
      {
        onSuccess: (operation) => {
          const name = tar.name
          reset()
          onStarted(operation, name)
        },
        onError: (cause) => {
          const body = distributionErrorBody(cause)
          if (body.code === 'tar.destination_synced') {
            const kind = body.params?.kind
            setError(null)
            setSyncedKind(
              typeof kind === 'string' && kind !== '' ? kind : 'network',
            )
            return
          }
          setSyncedKind(null)
          setError(body)
        },
      },
    )
  }

  const kindLabel =
    syncedKind !== null
      ? t(`tars.copySyncedKinds.${syncedKind}`, { defaultValue: syncedKind })
      : ''

  return (
    <>
      <Dialog
        open={open && !picking}
        onClose={handleClose}
        title={t('tars.copyDialogTitle')}
        size="md"
        onPrimary={() => submit(false)}
        footer={
          <>
            <Button variant="secondary" onClick={handleClose}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={destination === null || copyTar.isPending}
              loading={copyTar.isPending && syncedKind === null}
              onClick={() => submit(false)}
            >
              {t('tars.copyConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="sbx-muted m-0 text-md">{t('tars.copyDialogHint')}</p>
          <p className="sbx-mono m-0 text-md">
            {t('tars.copyTarget', { name: tar.name })}
          </p>
          {error ? (
            <ApiErrorCard
              title={t('tars.copyFailed')}
              error={error}
              namespaces={['distribution']}
            />
          ) : null}
          {syncedKind !== null ? (
            <Banner
              icon={TriangleAlert}
              title={t('tars.copySyncedTitle')}
              description={
                <span className="flex flex-col gap-1">
                  <span>
                    {t('tars.copySyncedDescription', {
                      path: destination ?? '',
                      kind: kindLabel,
                    })}
                  </span>
                  <span>{hintText(i18n, 'tar.hint.synced_folder')}</span>
                </span>
              }
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  loading={copyTar.isPending}
                  onClick={() => submit(true)}
                >
                  {t('tars.copyAnyway')}
                </Button>
              }
            />
          ) : null}
          <div className="flex flex-col gap-1">
            <span className="font-medium">{t('tars.copyFolder')}</span>
            <div className="flex items-center gap-2">
              <p className="sbx-mono m-0 min-w-0 flex-1 truncate text-md text-fg-muted">
                {destination ?? '—'}
              </p>
              <Button variant="secondary" size="sm" onClick={chooseFolder}>
                {t('tars.copyChooseFolder')}
              </Button>
            </div>
            <p className="sbx-muted m-0 text-sm">{t('tars.copyFolderHint')}</p>
          </div>
        </div>
      </Dialog>
      {open && picking ? (
        <FolderPicker
          open
          onClose={() => setPicking(false)}
          onChoose={(path) => {
            setDestination(path)
            setError(null)
            setSyncedKind(null)
            setPicking(false)
          }}
          initialPath={destination ?? undefined}
        />
      ) : null}
    </>
  )
}
