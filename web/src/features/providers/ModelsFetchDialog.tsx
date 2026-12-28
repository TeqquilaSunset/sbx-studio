// Диалог загрузки моделей с сервера провайдера (FR-PRV-03, T-3.8.6):
// выбор работающей песочницы, запрос `POST /providers/{name}/models/fetch`
// и предложенный список с флажками. Уже записанные у провайдера модели
// помечены и не выбираются: загруженный список только предлагается,
// записи не затираются — выбранное попадает в таблицу моделей формы.

import { useMemo, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import type { ErrorBody, ProviderModelsFetched } from '@/shared/api/contracts'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

export interface ModelsFetchDialogProps {
  open: boolean
  onClose: () => void
  /** Имя провайдера библиотеки; у нового провайдера диалог не открывается */
  providerName: string
  /** Идентификаторы, уже записанные у провайдера и в строках формы */
  existingIds: string[]
  /** Добавить выбранные идентификаторы в таблицу моделей формы */
  onAdd: (ids: string[]) => void
}

function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

export function ModelsFetchDialog({
  open,
  onClose,
  providerName,
  existingIds,
  onAdd,
}: ModelsFetchDialogProps) {
  const { t } = useTranslation(['providers', 'common'])
  const sandboxes = useSandboxes()
  const running = useMemo(
    () => (sandboxes.data ?? []).filter((item) => item.status === 'running'),
    [sandboxes.data],
  )

  const [sandbox, setSandbox] = useState('')
  const [fetched, setFetched] = useState<ProviderModelsFetched | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<ErrorBody | null>(null)

  const effectiveSandbox = running.some((item) => item.name === sandbox)
    ? sandbox
    : (running[0]?.name ?? '')

  const fetchMutation = useMutation({
    mutationFn: (sandboxName: string) =>
      api.fetchModels(providerName, sandboxName),
    onSuccess: (next) => {
      setFetched(next)
      setSelected(new Set())
      setError(null)
    },
    onError: (cause) => {
      setError(toErrorBody(cause))
    },
  })

  const recorded = useMemo(() => {
    const set = new Set<string>()
    for (const id of fetched?.existing ?? []) set.add(id)
    for (const id of existingIds) set.add(id.trim())
    return set
  }, [fetched, existingIds])

  const models = fetched?.models ?? []
  const selectedCount = selected.size

  const toggle = (id: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const addSelected = () => {
    if (selected.size === 0) return
    onAdd([...selected].sort())
    onClose()
  }

  const loading = sandboxes.isPending

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={t('editor.modelsFetch.title', { name: providerName })}
      onPrimary={() => {
        if (fetched !== null) {
          if (selectedCount > 0) addSelected()
          return
        }
        if (loading || effectiveSandbox === '' || fetchMutation.isPending) {
          return
        }
        setError(null)
        fetchMutation.mutate(effectiveSandbox)
      }}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <div className="ml-auto flex items-center gap-2">
            {fetched !== null ? (
              <Button
                variant="primary"
                disabled={selectedCount === 0}
                onClick={addSelected}
              >
                {t('editor.modelsFetch.add')}
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={fetchMutation.isPending}
                disabled={
                  loading || effectiveSandbox === '' || fetchMutation.isPending
                }
                onClick={() => {
                  if (effectiveSandbox === '') return
                  setError(null)
                  fetchMutation.mutate(effectiveSandbox)
                }}
              >
                {t('editor.modelsFetch.fetch')}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3" data-testid="models-fetch-dialog">
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('editor.modelsFetch.intro')}
        </p>

        {loading ? (
          <p className="sbx-muted m-0 text-sm">
            {t('editor.modelsFetch.loading')}
          </p>
        ) : running.length === 0 ? (
          <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('editor.modelsFetch.noRunning')}
          </p>
        ) : (
          <Field
            label={t('editor.modelsFetch.sandboxLabel')}
            hint={t('editor.modelsFetch.sandboxHint')}
            className="max-w-xs"
          >
            <Select
              value={effectiveSandbox}
              disabled={fetchMutation.isPending}
              onChange={(event) => setSandbox(event.target.value)}
            >
              {running.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {error ? (
          <ApiErrorCard
            title={t('editor.modelsFetch.failed')}
            error={error}
            namespaces={['providers', 'common']}
          />
        ) : null}

        {fetched !== null ? (
          models.length === 0 ? (
            <p className="sbx-muted m-0 text-sm">
              {t('editor.modelsFetch.empty')}
            </p>
          ) : (
            <fieldset
              aria-label={t('editor.modelsTableLabel')}
              className="flex flex-col gap-1"
            >
              {models.map((model) => {
                const isRecorded = recorded.has(model.id)
                return (
                  <Checkbox
                    key={model.id}
                    label={
                      isRecorded
                        ? `${model.id} — ${t('editor.modelsFetch.existing')}`
                        : model.id
                    }
                    inputProps={{
                      checked: isRecorded || selected.has(model.id),
                      disabled: isRecorded,
                      onChange: (event) =>
                        toggle(model.id, event.target.checked),
                    }}
                  />
                )
              })}
            </fieldset>
          )
        ) : null}
      </div>
    </Dialog>
  )
}
