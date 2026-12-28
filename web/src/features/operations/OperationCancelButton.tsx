// Отмена идущей операции на месте (T-3.13.52): кнопка есть, только пока
// операция отменяема и исполняется; во время отмены скрывается — статус
// «прерывается» уже показывает ход.

import { useTranslation } from 'react-i18next'

import type { Operation } from '@/shared/api/contracts'
import { useCancelOperation } from '@/features/operations/use-operations'
import { Button } from '@/shared/ui/button'

import { CancelErrorNotice } from './CancelErrorNotice'

export function OperationCancelButton({ operation }: { operation: Operation }) {
  const { t } = useTranslation('operations')
  const cancel = useCancelOperation()
  if (!operation.cancellable || operation.status !== 'running') return null
  return (
    <>
      <Button
        variant="destructive"
        size="sm"
        disabled={cancel.isPending}
        loading={cancel.isPending}
        onClick={() => cancel.mutate(operation.id)}
      >
        {cancel.isPending ? t('cancelBusy') : t('cancel')}
      </Button>
      {cancel.error ? (
        <CancelErrorNotice
          error={cancel.error}
          onDismiss={() => cancel.reset()}
          className="basis-full"
        />
      ) : null}
    </>
  )
}
