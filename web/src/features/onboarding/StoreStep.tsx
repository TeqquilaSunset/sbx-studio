// Шаг мастера «Подключение хранилища» (FR-ONB-12, D-80): объясняет, зачем
// хранилище, показывает уже подключённые хранилища (название, адрес,
// состояние входа) и открывает форму подключения поверх мастера. После
// сохранения форма закрывается, соединение проверяется, шаг отмечается
// выполненным; мастер остаётся на этом же шаге.

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CheckCircle2 } from 'lucide-react'

import type { OnboardingStepView, StoreSummary } from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'
import { useSystemStatus } from '@/shared/api/queries'
import { StepErrorCard } from '@/features/onboarding/StepErrorCard'
import { StoreCheckDialog } from '@/features/stores/StoreCheckDialog'
import { StoreFormDialog } from '@/features/stores/StoreForm'
import { storeKeys, useStores } from '@/features/stores/use-stores'
import { Button } from '@/shared/ui/button'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'

import { readStoreData, toErrorBody } from './model'

export interface StoreStepProps {
  step: OnboardingStepView
  onDone: (stepId: OnboardingStepId) => void
}

function storeAuthLabel(
  store: StoreSummary,
  t: (key: string) => string,
): { label: string; tone: StatusTone } {
  if (store.auth.method === 'anonymous') {
    return { label: t('store.authAnonymous'), tone: 'neutral' }
  }
  if (store.credentialPresent === true) {
    return { label: t('store.authPresent'), tone: 'success' }
  }
  if (store.credentialPresent === false) {
    return { label: t('store.authMissing'), tone: 'warning' }
  }
  return { label: t('store.authUnknown'), tone: 'neutral' }
}

export function StoreStep({ step, onDone }: StoreStepProps) {
  const { t } = useTranslation('onboarding')
  const queryClient = useQueryClient()
  const demo = useSystemStatus().data?.demo === true
  const data = readStoreData(step.data)
  const stores = useStores()
  const [creating, setCreating] = useState(false)
  const [checkTarget, setCheckTarget] = useState<StoreSummary | null>(null)
  const [savedTitle, setSavedTitle] = useState<string | null>(null)

  const markDone = () => onDone('store')

  const handleSaved = async (saved: { id: string; title: string }) => {
    setCreating(false)
    setSavedTitle(saved.title)
    await queryClient.invalidateQueries({ queryKey: storeKeys.list })
    const rows = queryClient.getQueryData<StoreSummary[]>(storeKeys.list) ?? []
    const found = rows.find((store) => store.id === saved.id)
    if (found) {
      setCheckTarget(found)
    } else {
      markDone()
    }
  }

  const connected = data.count > 0 || step.status === 'done'
  const rows = stores.data ?? []
  const loadError = stores.isError ? toErrorBody(stores.error) : null

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="status">
        <span className="sbx-muted text-sm">{t('store.statusLabel')}</span>
        <StatusBadge tone={connected ? 'success' : 'neutral'} variant="pill">
          {connected ? t('store.connected') : t('store.notConnected')}
        </StatusBadge>
        {data.count > 0 ? (
          <span className="sbx-muted text-sm">
            {t('store.count', { count: data.count })}
          </span>
        ) : null}
      </div>
      <p className="m-0 max-w-2xl text-md">{t('store.intro')}</p>

      <section
        aria-label={t('store.listLabel')}
        className="flex flex-col gap-2"
      >
        <h3 className="m-0 text-sm font-medium">{t('store.listLabel')}</h3>
        {stores.isPending ? (
          <p className="sbx-muted m-0 text-sm" role="status">
            {t('store.loading')}
          </p>
        ) : loadError ? (
          <StepErrorCard
            title={t('store.loadFailed')}
            error={loadError}
            namespaces={['stores', 'onboarding', 'settings', 'common']}
            onRetry={() => void stores.refetch()}
          />
        ) : rows.length === 0 ? (
          <p className="sbx-muted m-0 text-sm">{t('store.empty')}</p>
        ) : (
          <ul
            className="m-0 flex list-none flex-col gap-2 p-0"
            data-testid="store-step-stores"
          >
            {rows.map((store) => {
              const auth = storeAuthLabel(store, t)
              return (
                <li
                  key={store.id}
                  data-store-id={store.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-border bg-surface-2 px-3 py-2 text-sm"
                >
                  <span className="font-medium">{store.title || store.id}</span>
                  <span className="sbx-mono sbx-muted">{store.id}</span>
                  <span className="sbx-mono break-all">{store.endpoint}</span>
                  <StatusBadge tone={auth.tone} variant="pill">
                    {auth.label}
                  </StatusBadge>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {savedTitle !== null ? (
        <p
          className="m-0 flex items-center gap-2 text-md text-success"
          role="status"
        >
          <CheckCircle2 size={16} aria-hidden />
          {t('store.saved', { title: savedTitle })}
        </p>
      ) : null}

      {connected ? (
        <p
          className="m-0 flex items-center gap-2 text-md text-success"
          role="status"
        >
          <CheckCircle2 size={16} aria-hidden />
          {t('store.connectedHint')}
        </p>
      ) : null}

      {demo ? (
        <p className="sbx-muted m-0 text-sm">{t('store.demoNote')}</p>
      ) : (
        <div>
          <Button variant="primary" onClick={() => setCreating(true)}>
            {t('store.add')}
          </Button>
        </div>
      )}

      {creating ? (
        <StoreFormDialog
          store={null}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            void handleSaved(saved)
          }}
        />
      ) : null}

      {checkTarget !== null ? (
        <StoreCheckDialog
          key={checkTarget.id}
          store={checkTarget}
          onFinished={(ok) => {
            if (!ok) return
            setCheckTarget(null)
            markDone()
          }}
          onClose={() => {
            setCheckTarget(null)
            markDone()
          }}
        />
      ) : null}
    </div>
  )
}
