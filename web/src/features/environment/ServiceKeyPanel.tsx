// Блок «Сервисный ключ» (FR-SEC-07): выбор встроенного сервиса из каталога,
// область (все песочницы / одна), источник значения (те же четыре вида, что
// у пользовательского ключа) и замена записанного ключа. Для сервисов с
// OAuth — действие «Войти по OAuth»: ссылка на страницу входа берётся из
// detail.url шага start операции secret.oauth. В демо-режиме меняющие
// действия скрыты с пояснением (как в версии 0.1), каталог остаётся видимым.

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  BuiltInServiceView,
  ErrorBody,
  Operation,
  ServiceSecretInput,
} from '@/shared/api/contracts'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { ErrorCard, LoadingState } from '@/features/shell/states'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Field } from '@/shared/ui/field'
import { Radio } from '@/shared/ui/radio'
import { Select } from '@/shared/ui/select'

import { SecretSourcePicker } from './SecretSourcePicker'
import {
  INITIAL_SOURCE_STATE,
  sourceMissingField,
  sourceRequestFields,
  type SecretSourceState,
} from './secret-source-model'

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

/** Сбрасывает мутацию: её переменные со значением не остаются в кеше мутаций */
function dropMutation(mutation: { reset: () => void }): void {
  queueMicrotask(() => mutation.reset())
}

export interface ServiceKeyPanelProps {
  demo: boolean
  /** Имена песочниц для области «только песочница» */
  sandboxNames: string[]
}

export function ServiceKeyPanel({ demo, sandboxNames }: ServiceKeyPanelProps) {
  const { t } = useTranslation(['environment', 'common'])
  const queryClient = useQueryClient()

  const services = useQuery({
    queryKey: ['environment', 'secrets', 'services'],
    queryFn: () => api.listServices(),
  })

  const [service, setService] = useState('')
  const [scope, setScope] = useState<'global' | 'sandbox'>('global')
  const [chosenSandbox, setChosenSandbox] = useState('')
  const [force, setForce] = useState(false)
  const [sourceState, setSourceState] =
    useState<SecretSourceState>(INITIAL_SOURCE_STATE)
  const [attempted, setAttempted] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [actionKind, setActionKind] = useState<'service' | 'oauth'>('service')
  const [submittedService, setSubmittedService] = useState('')
  const [actionError, setActionError] = useState<ErrorBody | null>(null)

  const list = useMemo(() => services.data?.services ?? [], [services.data])
  const selectedService = list.some((item) => item.name === service)
    ? service
    : (list[0]?.name ?? '')
  const spec: BuiltInServiceView | undefined = list.find(
    (item) => item.name === selectedService,
  )
  const selectedSandbox = sandboxNames.some((name) => name === chosenSandbox)
    ? chosenSandbox
    : (sandboxNames[0] ?? '')

  const refreshLists = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['environment', 'secrets'] })
  }
  const tracked = useSandboxOperation(operation, refreshLists)

  const setServiceMutation = useMutation({
    mutationFn: (variables: { request: ServiceSecretInput; value?: string }) =>
      api.setServiceSecret(variables.request, variables.value),
    onSuccess: (next, variables) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setActionKind('service')
      setSubmittedService(variables.request.service)
      setActionError(null)
      setSourceState(INITIAL_SOURCE_STATE)
      setForce(false)
      setAttempted(false)
      // Значение отправлено — сбрасываем мутацию, чтобы оно не жило в кеше
      dropMutation(setServiceMutation)
    },
    onError: (error) => {
      setActionKind('service')
      setOperation(null)
      setActionError(toErrorBody(error))
      dropMutation(setServiceMutation)
    },
  })

  const oauthMutation = useMutation({
    mutationFn: (target: { service: string }) => api.startServiceOauth(target),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setActionKind('oauth')
      // Имя сервиса запомнено при нажатии: в объекте операции его может не быть
      setActionError(null)
      dropMutation(oauthMutation)
    },
    onError: (error) => {
      setActionKind('oauth')
      setOperation(null)
      setActionError(toErrorBody(error))
      dropMutation(oauthMutation)
    },
  })

  if (services.isPending) {
    return (
      <section aria-label={t('keys.service.title')}>
        <h2 className="m-0 text-md font-medium">{t('keys.service.title')}</h2>
        <LoadingState label={t('keys.service.servicesLoading')} />
      </section>
    )
  }
  if (services.isError) {
    // Без sbx блок не нужен: главный список уже объясняет окружение
    if (
      services.error instanceof ApiError &&
      services.error.status === 503 &&
      services.error.body.code === 'system.no_sbx'
    ) {
      return null
    }
    return (
      <section aria-label={t('keys.service.title')}>
        <h2 className="m-0 text-md font-medium">{t('keys.service.title')}</h2>
        <div className="flex flex-col items-start gap-2">
          <ErrorCard
            error={
              services.error instanceof ApiError
                ? services.error.body
                : toErrorBody(services.error)
            }
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void services.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      </section>
    )
  }

  const sourceMissing = sourceMissingField(sourceState)
  const sandboxMissing =
    scope === 'sandbox' && selectedSandbox === '' ? true : false
  const formValid =
    selectedService !== '' && !sandboxMissing && sourceMissing === null

  const submit = (): void => {
    if (!formValid) {
      setAttempted(true)
      return
    }
    setAttempted(false)
    if (setServiceMutation.isPending) return
    const request: ServiceSecretInput = {
      service: selectedService,
      ...(scope === 'sandbox' ? { sandbox: selectedSandbox } : {}),
      ...sourceRequestFields(sourceState),
      force,
    }
    setServiceMutation.mutate({
      request,
      value: sourceState.kind === 'value' ? sourceState.value : undefined,
    })
    setSourceState(INITIAL_SOURCE_STATE)
  }

  const currentOperation = tracked.current ?? operation
  const successText =
    currentOperation?.status === 'succeeded'
      ? actionKind === 'oauth'
        ? t('keys.service.oauthSubmitted', { service: submittedService })
        : t('keys.service.submitted', { service: submittedService })
      : undefined

  // Ссылка на страницу входа — из detail.url шага start операции OAuth
  const oauthUrl = (() => {
    if (currentOperation?.type !== 'secret.oauth') return null
    const step = currentOperation.steps?.find((item) => item.id === 'start')
    const url = step?.detail?.url
    return typeof url === 'string' && url !== '' ? url : null
  })()

  return (
    <section
      aria-label={t('keys.service.title')}
      className="flex max-w-2xl flex-col gap-3 rounded-sm border border-border p-3"
    >
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-md font-medium">{t('keys.service.title')}</h2>
        <p className="sbx-muted m-0 text-sm">{t('keys.service.intro')}</p>
      </div>

      {demo ? (
        <div className="flex flex-col gap-1">
          <Field
            label={t('keys.service.serviceLabel')}
            hint={t('keys.service.serviceHint')}
            className="max-w-sm"
          >
            <Select
              value={selectedService}
              disabled
              onChange={(event) => setService(event.target.value)}
            >
              {list.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0 text-sm">
            {list.map((item) => (
              <li key={item.name} className="sbx-mono">
                {item.name}
                {item.oauth ? ` · ${t('keys.service.badgeOauth')}` : ''}
                {item.stored ? ` · ${t('keys.service.badgeStored')}` : ''}
              </li>
            ))}
          </ul>
          <p role="status" className="sbx-muted m-0 text-sm">
            {t('keys.demo')}
          </p>
        </div>
      ) : (
        <form
          aria-label={t('keys.service.title')}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <Field
            label={t('keys.service.serviceLabel')}
            hint={t('keys.service.serviceHint')}
            className="max-w-sm"
          >
            <Select
              value={selectedService}
              onChange={(event) => setService(event.target.value)}
            >
              {list.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                  {item.oauth
                    ? ` · ${t('keys.service.badgeOauth')}`
                    : item.stored
                      ? ` · ${t('keys.service.badgeStored')}`
                      : item.checkable
                        ? ` · ${t('keys.service.badgeCheckable')}`
                        : ''}
                </option>
              ))}
            </Select>
          </Field>
          {spec ? (
            <p role="status" className="sbx-muted m-0 text-sm">
              {spec.stored
                ? t('keys.service.badgeStored')
                : spec.checkable
                  ? t('keys.service.badgeCheckable')
                  : t('keys.service.badgeNoKey')}
              {spec.oauth ? ` · ${t('keys.service.badgeOauth')}` : ''}
            </p>
          ) : null}

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">
              {t('keys.service.scopeLabel')}
            </legend>
            <Radio
              label={t('keys.service.scopeGlobal')}
              name="service-scope"
              inputProps={{
                value: 'global',
                checked: scope === 'global',
                onChange: () => setScope('global'),
              }}
            />
            <Radio
              label={t('keys.service.scopeSandbox')}
              name="service-scope"
              inputProps={{
                value: 'sandbox',
                checked: scope === 'sandbox',
                onChange: () => setScope('sandbox'),
              }}
            />
            {scope === 'sandbox' ? (
              sandboxNames.length === 0 ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('keys.service.noSandboxes')}
                </p>
              ) : (
                <Field
                  label={t('keys.service.sandboxLabel')}
                  hint={t('keys.service.sandboxHint')}
                  error={
                    attempted && sandboxMissing
                      ? t('keys.service.sandboxRequired')
                      : undefined
                  }
                  className="max-w-xs"
                >
                  <Select
                    value={selectedSandbox}
                    onChange={(event) => setChosenSandbox(event.target.value)}
                  >
                    {sandboxNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )
            ) : null}
          </fieldset>

          <SecretSourcePicker
            state={sourceState}
            onChange={setSourceState}
            candidates={[]}
            attempted={attempted}
            namePrefix="service"
          />

          <Checkbox
            label={t('keys.service.forceLabel')}
            inputProps={{
              checked: force,
              onChange: (event) => setForce(event.target.checked),
            }}
          />
          <p className="sbx-muted m-0 text-sm">{t('keys.service.forceHint')}</p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              loading={setServiceMutation.isPending}
            >
              {t('keys.service.submit')}
            </Button>
            {spec?.oauth ? (
              <Button
                type="button"
                variant="secondary"
                loading={oauthMutation.isPending}
                onClick={() => {
                  if (selectedService === '') return
                  setSubmittedService(selectedService)
                  oauthMutation.mutate({ service: selectedService })
                }}
              >
                {t('keys.service.oauthButton')}
              </Button>
            ) : null}
          </div>
        </form>
      )}

      {actionError ? (
        <ApiErrorCard
          title={
            actionKind === 'oauth'
              ? t('keys.service.oauthFailed')
              : t('keys.service.submitFailed')
          }
          error={actionError}
          namespaces={['environment', 'common']}
        />
      ) : null}

      {currentOperation ? (
        <OperationSummary
          operation={currentOperation}
          successText={successText}
        />
      ) : null}

      {oauthUrl !== null ? (
        <div className="flex flex-col gap-1 rounded-sm border border-border p-3">
          <p className="m-0 text-sm font-medium">
            {t('keys.service.oauthTitle')}
          </p>
          <a
            href={oauthUrl}
            target="_blank"
            rel="noreferrer"
            className="text-sm underline underline-offset-2"
          >
            {t('keys.service.oauthLinkLabel', { service: submittedService })}
          </a>
          <p className="sbx-muted m-0 text-sm">{t('keys.service.oauthHint')}</p>
          <p className="sbx-muted m-0 text-sm">
            {t('keys.service.oauthManual')}
          </p>
        </div>
      ) : null}
    </section>
  )
}
