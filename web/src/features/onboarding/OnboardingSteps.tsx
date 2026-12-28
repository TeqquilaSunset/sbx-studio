// Содержание шагов мастера первого запуска (SC-23, T-2.1.3…T-2.1.9):
// проверка sbx, инструкция установки и гипервизор, вход в Docker, политика
// deny-all, телеметрия, стартовая библиотека, первый образ.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, CircleAlert, XCircle } from 'lucide-react'

import { api } from '@/shared/api'
import type {
  ErrorBody,
  Issue,
  LoginStatus,
  OnboardingStepView,
} from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'
import { issueText } from '@/features/network/issue-text'
import { LoginTerminal } from '@/features/login/LoginTerminal'
import { useSimpleInterface } from '@/features/shell/interface-mode'
import {
  imageListInfoKey,
  loadImageListInfo,
} from '@/features/images/image-list-info'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { StatusBadge } from '@/shared/ui/status-badge'

import { FolderPicker } from './FolderPicker'
import {
  detectOs,
  installCommands,
  INSTALL_DOCS_URL,
  updateCommand,
  WINDOWS_HYPERVISOR_COMMAND,
  type OnboardingOs,
} from './install'
import {
  readAuthData,
  readImageData,
  readLibraryData,
  readPolicyData,
  readProfileData,
  isReadyImage,
  readSbxData,
  readTelemetryData,
  readVirtualizationData,
  toErrorBody,
} from './model'
import { StepErrorCard } from './StepErrorCard'
import {
  useApplyOnboardingPolicy,
  useCreateOnboardingLibrary,
  useOnboardingOperation,
  useOpenExistingLibrary,
  useRefreshOnboardingEnvironment,
} from './use-onboarding'

export interface StepProps {
  step: OnboardingStepView
  isDemo: boolean
  onDone: (stepId: OnboardingStepId) => void
}

function useStepOperation(
  stepId: OnboardingStepId,
  onDone: (stepId: OnboardingStepId) => void,
) {
  const [operationId, setOperationId] = useState<string | null>(null)
  const [restartRequired, setRestartRequired] = useState(false)
  const operation = useOnboardingOperation(operationId)
  const handledRef = useRef<string | null>(null)

  useEffect(() => {
    const current = operation.data
    if (!current || current.id !== operationId) return
    if (current.status !== 'succeeded') return
    if (handledRef.current === current.id) return
    handledRef.current = current.id
    setRestartRequired(
      (current.steps ?? []).some(
        (item) =>
          item.id === 'restart' || item.detail?.['requiresRestart'] === true,
      ),
    )
    onDone(stepId)
  }, [operation.data, operationId, onDone, stepId])

  const track = useCallback((id: string) => {
    setRestartRequired(false)
    setOperationId(id)
  }, [])

  const running =
    operation.data?.status === 'queued' ||
    operation.data?.status === 'running' ||
    operation.data?.status === 'cancelling'

  return {
    operation: operation.data,
    track,
    running,
    restartRequired,
    operationQueryError: operation.isError
      ? toErrorBody(operation.error)
      : null,
    refetchOperation: () => {
      void operation.refetch()
    },
  }
}

// --- шаг 1: проверка sbx ------------------------------------------------------

function InstallInstructions({
  os,
  virtualization,
}: {
  os: OnboardingOs
  virtualization: boolean | null
}) {
  const { t } = useTranslation('onboarding')
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-md">{t('install.intro')}</p>
      <div className="flex flex-col gap-2">
        <p className="sbx-muted m-0 text-sm">
          {t('install.os.' + os)} · {t('install.commandLabel')}
        </p>
        {installCommands(os).map((command) => (
          <CopyableRow
            key={command}
            value={command}
            label={t('install.commandLabel')}
          />
        ))}
        <a
          href={INSTALL_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm underline underline-offset-2 hover:text-fg-muted"
        >
          {t('install.docsLink')}
        </a>
      </div>
      {os === 'windows' ? (
        <div className="flex flex-col gap-2 rounded-sm border border-border bg-surface-2 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{t('install.hypervisor.title')}</span>
            <StatusBadge
              tone={
                virtualization === true
                  ? 'success'
                  : virtualization === false
                    ? 'danger'
                    : 'neutral'
              }
            >
              {virtualization === true
                ? t('install.hypervisor.available')
                : virtualization === false
                  ? t('install.hypervisor.unavailable')
                  : t('install.hypervisor.unknown')}
            </StatusBadge>
          </div>
          {virtualization === false ? (
            <>
              <p className="sbx-muted m-0 text-sm">
                {t('install.hypervisor.enableHint')}
              </p>
              <CopyableRow
                value={WINDOWS_HYPERVISOR_COMMAND}
                label={t('install.hypervisor.commandLabel')}
              />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function SbxStep({
  step,
  virtualization,
}: {
  step: OnboardingStepView
  virtualization: boolean | null
}) {
  const { t } = useTranslation('onboarding')
  const data = readSbxData(step.data)
  const refresh = useRefreshOnboardingEnvironment()
  const os = detectOs()
  const refreshError = refresh.error ? toErrorBody(refresh.error) : null

  const recheck = (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          variant="secondary"
          loading={refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          {t('actions.recheck')}
        </Button>
      </div>
      {refreshError ? (
        <StepErrorCard
          title={t('loadError')}
          error={refreshError}
          onRetry={() => refresh.mutate()}
        />
      ) : null}
    </div>
  )

  if (!data.found) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1" role="status">
          <p className="m-0 text-md font-medium">{t('sbx.notFound')}</p>
          <p className="sbx-muted m-0 text-sm">{t('sbx.notFoundHint')}</p>
        </div>
        <InstallInstructions os={os} virtualization={virtualization} />
        {recheck}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4" role="status">
      <p className="m-0 text-md font-medium">{t('sbx.found')}</p>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-md">
        <dt className="sbx-muted">{t('sbx.path')}</dt>
        <dd className="sbx-mono m-0 break-all">{data.path ?? '—'}</dd>
        <dt className="sbx-muted">{t('sbx.version')}</dt>
        <dd className="sbx-mono m-0">{data.clientVersion ?? '—'}</dd>
      </dl>
      {data.verified ? (
        <p className="m-0 flex items-center gap-2 text-sm text-success">
          <CheckCircle2 size={16} aria-hidden />
          {data.verifiedRange
            ? t('sbx.verified', { range: data.verifiedRange })
            : t('sbx.verifiedUnknown')}
        </p>
      ) : (
        <div
          className="flex flex-col gap-2 rounded-sm border border-warning bg-surface-2 p-3"
          role="alert"
        >
          <p className="m-0 flex items-center gap-2 text-md font-medium text-warning">
            <XCircle size={16} aria-hidden />
            {t('sbx.updateTitle')}
          </p>
          <p className="m-0 text-sm">
            {t('sbx.unverified', {
              version: data.clientVersion ?? '—',
              range: data.verifiedRange ?? '—',
            })}
          </p>
          <p className="sbx-muted m-0 text-sm">{t('sbx.updateHint')}</p>
          <CopyableRow
            value={updateCommand(os)}
            label={t('install.commandLabel')}
          />
        </div>
      )}
      {recheck}
    </div>
  )
}

// --- шаг 2: установка ---------------------------------------------------------

export function InstallStep({ step }: { step: OnboardingStepView }) {
  const virtualization = readVirtualizationData(step.data)
  return <InstallInstructions os={detectOs()} virtualization={virtualization} />
}

// --- шаг 3: вход в Docker -----------------------------------------------------

export function LoginStep({ step, onDone }: StepProps) {
  const { t } = useTranslation('onboarding')
  const auth = readAuthData(step.data)
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [refreshError, setRefreshError] = useState<ErrorBody | null>(null)
  // Стабильный mutateAsync, а не объект мутации: объект новый каждый рендер
  const { mutateAsync: refreshEnvironment } = useRefreshOnboardingEnvironment()

  const completeLogin = useCallback(() => {
    setRefreshError(null)
    void refreshEnvironment()
      .then(() => onDone('login'))
      .catch((error: unknown) => {
        setRefreshError(toErrorBody(error))
      })
  }, [onDone, refreshEnvironment])

  const onStatusChange = useCallback(
    (status: LoginStatus | null) => {
      if (status !== 'authenticated') return
      completeLogin()
    },
    [completeLogin],
  )

  if (auth === 'authenticated') {
    return (
      <div className="flex flex-col gap-3" role="status">
        <div className="flex items-center gap-2">
          <StatusBadge tone="success" variant="pill">
            {t('login.authenticated')}
          </StatusBadge>
        </div>
        <p className="m-0 text-md">{t('login.already')}</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="status">
        <span className="sbx-muted text-sm">{t('login.statusLabel')}</span>
        <StatusBadge
          tone={auth === 'not_authenticated' ? 'danger' : 'neutral'}
          variant="pill"
        >
          {auth === 'not_authenticated'
            ? t('login.notAuthenticated')
            : t('login.unknown')}
        </StatusBadge>
      </div>
      <p className="m-0 text-md">{t('login.intro')}</p>
      {!terminalOpen ? (
        <div>
          <Button variant="primary" onClick={() => setTerminalOpen(true)}>
            {t('actions.login')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <LoginTerminal onStatusChange={onStatusChange} />
        </div>
      )}
      {refreshError ? (
        <StepErrorCard
          title={t('login.refreshFailed')}
          error={refreshError}
          onRetry={completeLogin}
        />
      ) : null}
    </div>
  )
}

// --- шаг 4: сетевая политика --------------------------------------------------

export function PolicyStep({ step, isDemo, onDone }: StepProps) {
  const { t } = useTranslation('onboarding')
  const mode = readPolicyData(step.data)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const submit = useApplyOnboardingPolicy()
  const runner = useStepOperation('policy', onDone)
  const submitError = submit.error ? toErrorBody(submit.error) : null
  const operation = runner.operation
  const operationError = operation?.status === 'failed' ? operation.error : null
  const operationQueryError = runner.operationQueryError
  const running = submit.isPending || runner.running

  const start = () => {
    setConfirmOpen(false)
    submit.mutate(undefined, { onSuccess: (op) => runner.track(op.id) })
  }

  const consequences =
    mode === 'not_initialized'
      ? [t('policy.consequenceInit'), t('policy.consequenceDefault')]
      : [t('policy.consequenceReset'), t('policy.consequenceDefault')]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="sbx-muted text-sm">{t('policy.modeLabel')}</span>
        <span className="font-medium" data-testid="policy-mode">
          {t(`policy.mode.${mode}`, { defaultValue: t('policy.mode.unknown') })}
        </span>
      </div>
      {mode === 'deny-all' ? (
        <p
          className="m-0 flex items-center gap-2 text-md text-success"
          role="status"
        >
          <CheckCircle2 size={16} aria-hidden />
          {t('policy.ok')}
        </p>
      ) : (
        <>
          <p className="m-0 max-w-2xl text-md">{t('policy.why')}</p>
          {!isDemo ? (
            <div>
              <Button
                variant="primary"
                disabled={running}
                loading={running}
                onClick={() => setConfirmOpen(true)}
              >
                {t('actions.applyPolicy')}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {isDemo ? <p className="sbx-muted m-0 text-sm">{t('demoNote')}</p> : null}
      {running ? (
        <p className="m-0 text-sm text-fg-muted" role="status">
          {t('policy.running')}
        </p>
      ) : null}
      {submitError ? (
        <StepErrorCard
          title={t('policy.failed')}
          error={submitError}
          onRetry={start}
        />
      ) : null}
      {operationError ? (
        <StepErrorCard
          title={t('policy.failed')}
          error={operationError}
          onRetry={start}
        />
      ) : null}
      {operationQueryError ? (
        <StepErrorCard
          title={t('policy.failed')}
          error={operationQueryError}
          onRetry={runner.refetchOperation}
        />
      ) : null}
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={start}
        title={t('policy.confirmTitle')}
        description={t('policy.confirmText')}
        consequences={consequences}
        confirmLabel={t('policy.confirm')}
        cancelLabel={t('actions.cancel')}
      />
    </div>
  )
}

// --- шаг 5: телеметрия --------------------------------------------------------

// Шаг не подаёт операцию сам (T-3.11.11): настройка sbx меняется в одном
// разделе — «Настройках sbx» (SC-22), где у карточки телеметрии своё
// подтверждение и баннер перезапуска демона. Шаг показывает живое состояние,
// объяснение и предупреждение о перезапуске, зелёным его делает живой факт
// (stepOutcomeOf: disabled === true). В демо-режиме «Настройки sbx» только
// читаются — кнопки нет, показано замечание.

export function TelemetryStep({
  step,
  isDemo,
  onOpenSettings,
}: {
  step: OnboardingStepView
  isDemo: boolean
  /** Перейти в «Настройки sbx» — к карточке телеметрии */
  onOpenSettings: () => void
}) {
  const { t } = useTranslation('onboarding')
  const { disabled } = readTelemetryData(step.data)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="status">
        <span className="sbx-muted text-sm">{t('telemetry.stateLabel')}</span>
        <StatusBadge
          tone={
            disabled === true
              ? 'success'
              : disabled === false
                ? 'warning'
                : 'neutral'
          }
          variant="pill"
        >
          {disabled === true
            ? t('telemetry.disabled')
            : disabled === false
              ? t('telemetry.enabled')
              : t('telemetry.unknown')}
        </StatusBadge>
      </div>
      {disabled === true ? (
        <p className="m-0 flex items-center gap-2 text-md text-success">
          <CheckCircle2 size={16} aria-hidden />
          {t('telemetry.ok')}
        </p>
      ) : (
        <>
          <p className="m-0 max-w-2xl text-md">{t('telemetry.why')}</p>
          <p
            className="m-0 rounded-sm border border-warning bg-surface-2 px-3 py-2 text-sm text-warning"
            role="note"
          >
            {t('telemetry.warning')}
          </p>
          {isDemo ? (
            <p className="sbx-muted m-0 text-sm">{t('demoNote')}</p>
          ) : (
            <div>
              <Button variant="primary" onClick={onOpenSettings}>
                {t('telemetry.openSettings')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

// --- шаг 6: библиотека образов ------------------------------------------------

export function LibraryStep({ step, onDone }: StepProps) {
  const { t, i18n } = useTranslation('onboarding')
  const data = readLibraryData(step.data)
  const create = useCreateOnboardingLibrary()
  const openExisting = useOpenExistingLibrary()
  const [createPath, setCreatePath] = useState('')
  const [openPath, setOpenPath] = useState('')
  const [pickerFor, setPickerFor] = useState<'create' | 'open' | null>(null)
  const [openedIssues, setOpenedIssues] = useState<Issue[] | null>(null)
  const [openedOk, setOpenedOk] = useState(false)

  const createError = create.error ? toErrorBody(create.error) : null
  const openError = openExisting.error ? toErrorBody(openExisting.error) : null

  const submitCreate = () => {
    const path = createPath.trim()
    if (path === '') return
    create.mutate(path, {
      onSuccess: () => onDone('library'),
    })
  }

  const submitOpen = () => {
    const path = openPath.trim()
    if (path === '') return
    setOpenedIssues(null)
    setOpenedOk(false)
    openExisting.mutate(path, {
      onSuccess: (result) => {
        if (result.validation.ok) {
          setOpenedOk(true)
          onDone('library')
        } else {
          setOpenedIssues(result.validation.issues)
        }
      },
    })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="status">
        {data.connected ? (
          <>
            <StatusBadge tone="success" variant="pill">
              {t('library.connected', { name: data.name ?? '' })}
            </StatusBadge>
            <span className="sbx-muted text-sm">
              {t('library.connectedHint')}
            </span>
          </>
        ) : (
          <StatusBadge tone="neutral" variant="pill">
            {t('library.notConnected')}
          </StatusBadge>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-4">
          <h3 className="m-0 text-md font-medium">
            {t('library.createTitle')}
          </h3>
          <p className="sbx-muted m-0 text-sm">{t('library.createText')}</p>
          <Field label={t('library.pathLabel')}>
            <div className="flex gap-2">
              <Input
                mono
                value={createPath}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setCreatePath(event.target.value)}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPickerFor('create')}
              >
                {t('actions.chooseFolder')}
              </Button>
            </div>
          </Field>
          <div>
            <Button
              variant="primary"
              loading={create.isPending}
              disabled={createPath.trim() === ''}
              onClick={submitCreate}
            >
              {t('actions.create')}
            </Button>
          </div>
          {create.isSuccess ? (
            <p className="m-0 text-sm text-success" role="status">
              {t('library.created')}
            </p>
          ) : null}
          {createError ? (
            <StepErrorCard
              title={t('library.createError')}
              error={createError}
              namespaces={['settings', 'onboarding', 'common']}
              onRetry={submitCreate}
            />
          ) : null}
        </section>

        <section className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-4">
          <h3 className="m-0 text-md font-medium">{t('library.openTitle')}</h3>
          <p className="sbx-muted m-0 text-sm">{t('library.openText')}</p>
          <Field label={t('library.pathLabel')}>
            <div className="flex gap-2">
              <Input
                mono
                value={openPath}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setOpenPath(event.target.value)}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPickerFor('open')}
              >
                {t('actions.chooseFolder')}
              </Button>
            </div>
          </Field>
          <div>
            <Button
              variant="primary"
              loading={openExisting.isPending}
              disabled={openPath.trim() === ''}
              onClick={submitOpen}
            >
              {t('actions.open')}
            </Button>
          </div>
          {openedOk ? (
            <p className="m-0 text-sm text-success" role="status">
              {t('library.opened')}
            </p>
          ) : null}
          {openedIssues && openedIssues.length > 0 ? (
            <div
              role="alert"
              className="flex flex-col gap-1 text-sm text-warning"
            >
              <p className="m-0 font-medium">{t('library.validateFailed')}</p>
              <ul className="m-0 list-disc pl-5">
                {openedIssues.map((issue, index) => (
                  <li key={index}>
                    {issueText(i18n, issue, [
                      'network',
                      'images',
                      'settings',
                      'onboarding',
                    ])}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {openError ? (
            <StepErrorCard
              title={t('library.openError')}
              error={openError}
              namespaces={['settings', 'onboarding', 'common']}
              onRetry={submitOpen}
            />
          ) : null}
        </section>
      </div>

      {pickerFor ? (
        <FolderPicker
          key={pickerFor}
          open
          onClose={() => setPickerFor(null)}
          onChoose={(path) => {
            if (pickerFor === 'create') setCreatePath(path)
            else setOpenPath(path)
            setPickerFor(null)
          }}
        />
      ) : null}
    </div>
  )
}

// --- шаг 7: первый образ ------------------------------------------------------

export function ImageStep({
  step,
  selectedImageId,
  onSelectImage,
  onOpenBuild,
  onOpenTarImport,
}: {
  step: OnboardingStepView
  selectedImageId: string
  onSelectImage: (imageId: string) => void
  /** Перейти на экран сборки выбранного образа библиотеки */
  onOpenBuild: (imageId: string) => void
  /** Перейти на экран «Раздача» к импорту тара */
  onOpenTarImport: () => void
}) {
  const { t } = useTranslation('onboarding')
  const data = readImageData(step.data)
  const images = useQuery({
    queryKey: imageListInfoKey,
    queryFn: loadImageListInfo,
    enabled: data.count > 0,
  })
  const rows = images.data ?? []
  const readyImages = rows.filter(isReadyImage)
  const hasReady = readyImages.length > 0
  // Пока готовых образов нет, список даёт выбрать образ для сборки
  const options = hasReady ? readyImages : rows
  const selected = options.find((image) => image.id === selectedImageId) ?? null
  const hint =
    data.count > 0 ? t('image.buildHint') : t('image.buildUnavailable')
  const buildTitle =
    data.count === 0
      ? t('image.buildUnavailable')
      : selected === null
        ? t('image.selectRequired')
        : t('image.buildHint')
  const selectHint = images.isPending
    ? t('image.loading')
    : hasReady
      ? t('image.selectHint')
      : t('image.noReady')
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 max-w-2xl text-md">{t('image.intro')}</p>
      <p className="sbx-muted m-0 text-sm">
        {t('library.imagesCount', { count: data.count })}
      </p>
      {data.count > 0 ? (
        <Field
          label={t('image.selectLabel')}
          hint={selectHint}
          className="max-w-xl"
        >
          <Select
            value={selected?.id ?? ''}
            disabled={images.isPending || options.length === 0}
            onChange={(event) => onSelectImage(event.target.value)}
          >
            <option value="">{t('image.selectPlaceholder')}</option>
            {options.map((image) => (
              <option key={image.id} value={image.id}>
                {image.title ? `${image.title} (${image.id})` : image.id}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <p className="m-0 rounded-sm border border-border bg-surface-2 px-3 py-2 text-sm">
        {hint}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          title={t('image.tarImportHint')}
          aria-description={t('image.tarImportHint')}
          onClick={onOpenTarImport}
        >
          {t('image.tarImport')}
        </Button>
        <Button
          variant="secondary"
          disabled={selected === null}
          title={buildTitle}
          aria-description={buildTitle}
          onClick={() => {
            if (selected !== null) onOpenBuild(selected.id)
          }}
        >
          {t('image.build')}
        </Button>
      </div>
    </div>
  )
}

// --- шаг 8: первый профиль запуска --------------------------------------------

export function ProfileStep({
  step,
  onOpenForm,
  onOpenStores,
}: {
  step: OnboardingStepView
  /** Перейти к форме профиля с предвыбранным образом */
  onOpenForm: (imageId: string) => void
  /** Образов в библиотеке нет — перейти в хранилища: импорт выпуска создаёт
   *  запись образа (FR-REG-11); основной путь упрощённого режима (FR-APP-08) */
  onOpenStores: () => void
}) {
  const { t } = useTranslation('onboarding')
  const data = readProfileData(step.data)
  const [selectedId, setSelectedId] = useState('')
  const images = useQuery({
    queryKey: ['library', 'images', 'onboarding-profile'],
    queryFn: () => api.listImages(),
    enabled: data.images > 0,
  })
  const options = images.data ?? []
  const selected = selectedId || options[0]?.id || ''
  // Без образов библиотеки: в полном интерфейсе их создают в «Образах», в
  // упрощённом этот раздел скрыт (FR-APP-08) — импорт выпуска из хранилища
  const simple = useSimpleInterface()
  const noImagesText = t(simple ? 'profile.noImagesSimple' : 'profile.noImages')
  const noImages =
    data.images === 0 || (!images.isPending && options.length === 0)

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 max-w-2xl text-md">{t('profile.intro')}</p>
      {data.profiles > 0 ? (
        <div
          className="flex flex-col gap-1 rounded-sm border border-success bg-surface-2 px-3 py-2"
          role="status"
        >
          <p className="m-0 flex items-center gap-2 text-md text-success">
            <CheckCircle2 size={16} aria-hidden />
            {t('profile.already')}
          </p>
          <p className="sbx-muted m-0 text-sm">{t('profile.doneHint')}</p>
        </div>
      ) : null}
      <p className="sbx-muted m-0 text-sm">
        {t('profile.profilesCount', { count: data.profiles })}
      </p>
      <Field
        label={t('profile.imagesLabel')}
        hint={noImages ? noImagesText : t('profile.imagesHint')}
        className="max-w-xl"
      >
        <Select
          value={selected}
          disabled={noImages || images.isPending}
          onChange={(event) => setSelectedId(event.target.value)}
        >
          {options.length === 0 ? (
            <option value="">{noImagesText}</option>
          ) : null}
          {options.map((image) => (
            <option key={image.id} value={image.id}>
              {image.title ? `${image.title} (${image.id})` : image.id}
            </option>
          ))}
        </Select>
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={selected === '' || images.isPending}
          onClick={() => {
            if (selected !== '') onOpenForm(selected)
          }}
        >
          {t('profile.createProfile')}
        </Button>
        {noImages ? (
          <Button variant="secondary" onClick={onOpenStores}>
            {t('profile.openStores')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

// --- значок итога шага в перечне ---------------------------------------------

export function StepStatusIcon({
  outcome,
}: {
  outcome: 'done' | 'skipped' | 'failed'
}) {
  if (outcome === 'done') return <CheckCircle2 size={16} aria-hidden />
  // Пропущенный — серый крест, невыполненный обязательный — красное предупреждение
  if (outcome === 'skipped') return <XCircle size={16} aria-hidden />
  return <CircleAlert size={16} aria-hidden />
}
