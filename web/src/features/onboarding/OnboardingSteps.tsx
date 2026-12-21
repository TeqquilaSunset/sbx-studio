// Содержание шагов мастера первого запуска (SC-23, T-2.1.3…T-2.1.9):
// проверка sbx, инструкция установки и гипервизор, вход в Docker, политика
// deny-all, телеметрия, стартовая библиотека, первый образ.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, CircleAlert, XCircle } from 'lucide-react'

import { ApiError, api } from '@/shared/api'
import type {
  ErrorBody,
  Issue,
  LoginStatus,
  OnboardingStepView,
} from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'
import { issueText } from '@/features/network/issue-text'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { LoginTerminal } from '@/features/login/LoginTerminal'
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
  readSbxData,
  readTelemetryData,
  readVirtualizationData,
} from './model'
import {
  useApplyOnboardingPolicy,
  useCreateOnboardingLibrary,
  useDisableOnboardingTelemetry,
  useOnboardingOperation,
  useOpenExistingLibrary,
  useRefreshOnboardingEnvironment,
} from './use-onboarding'

export interface StepProps {
  step: OnboardingStepView
  isDemo: boolean
  onDone: (stepId: OnboardingStepId) => void
}

function errorBodyOf(error: unknown): ErrorBody | null {
  return error instanceof ApiError ? error.body : null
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
  const refreshError = errorBodyOf(refresh.error)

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
        <ApiErrorCard
          title={t('loadError')}
          error={refreshError}
          namespaces={['onboarding', 'operations', 'common']}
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
  const refresh = useRefreshOnboardingEnvironment()

  const onStatusChange = useCallback(
    (status: LoginStatus | null) => {
      if (status !== 'authenticated') return
      void refresh
        .mutateAsync()
        .catch(() => undefined)
        .then(() => onDone('login'))
    },
    [onDone, refresh],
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
  const submitError = errorBodyOf(submit.error)
  const operation = runner.operation
  const operationError = operation?.status === 'failed' ? operation.error : null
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
        <ApiErrorCard
          title={t('policy.failed')}
          error={submitError}
          namespaces={['onboarding', 'operations', 'common']}
        />
      ) : null}
      {operationError ? (
        <ApiErrorCard
          title={t('policy.failed')}
          error={operationError}
          namespaces={['onboarding', 'operations', 'common']}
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

export function TelemetryStep({ step, isDemo, onDone }: StepProps) {
  const { t } = useTranslation('onboarding')
  const { disabled } = readTelemetryData(step.data)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const submit = useDisableOnboardingTelemetry()
  const runner = useStepOperation('telemetry', onDone)
  const submitError = errorBodyOf(submit.error)
  const operation = runner.operation
  const operationError = operation?.status === 'failed' ? operation.error : null
  const running = submit.isPending || runner.running

  const start = () => {
    setConfirmOpen(false)
    submit.mutate(undefined, { onSuccess: (op) => runner.track(op.id) })
  }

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
              <Button
                variant="primary"
                disabled={running}
                loading={running}
                onClick={() => setConfirmOpen(true)}
              >
                {t('actions.disableTelemetry')}
              </Button>
            </div>
          )}
        </>
      )}
      {isDemo && disabled === true ? (
        <p className="sbx-muted m-0 text-sm">{t('demoNote')}</p>
      ) : null}
      {running ? (
        <p className="m-0 text-sm text-fg-muted" role="status">
          {t('telemetry.running')}
        </p>
      ) : null}
      {runner.restartRequired ? (
        <div className="flex flex-col gap-2" role="status">
          <p className="m-0 text-sm">{t('telemetry.restartAfter')}</p>
          <CopyableRow
            value="sbx daemon restart"
            label={t('telemetry.restartCommandLabel')}
          />
        </div>
      ) : null}
      {submitError ? (
        <ApiErrorCard
          title={t('telemetry.failed')}
          error={submitError}
          namespaces={['onboarding', 'operations', 'common']}
        />
      ) : null}
      {operationError ? (
        <ApiErrorCard
          title={t('telemetry.failed')}
          error={operationError}
          namespaces={['onboarding', 'operations', 'common']}
        />
      ) : null}
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={start}
        title={t('telemetry.confirmTitle')}
        description={t('telemetry.confirmText')}
        consequences={[t('telemetry.warning')]}
        confirmLabel={t('telemetry.confirm')}
        cancelLabel={t('actions.cancel')}
      />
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

  const createError = errorBodyOf(create.error)
  const openError = errorBodyOf(openExisting.error)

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
            <ApiErrorCard
              title={t('library.createError')}
              error={createError}
              namespaces={['settings', 'onboarding', 'common']}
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
            <ApiErrorCard
              title={t('library.openError')}
              error={openError}
              namespaces={['settings', 'onboarding', 'common']}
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
  onDefer,
  onOpenBuild,
  onOpenTarImport,
}: {
  step: OnboardingStepView
  onDefer: () => void
  /** Перейти на экран сборки первого образа библиотеки */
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
  const firstImageId = images.data?.[0]?.id ?? null
  const canBuild = data.count > 0 && firstImageId !== null
  const hint =
    data.count > 0 ? t('image.buildHint') : t('image.buildUnavailable')
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 max-w-2xl text-md">{t('image.intro')}</p>
      <p className="sbx-muted m-0 text-sm">
        {t('library.imagesCount', { count: data.count })}
      </p>
      <p className="m-0 rounded-sm border border-border bg-surface-2 px-3 py-2 text-sm">
        {hint}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          title={t('image.tarImportHint')}
          onClick={onOpenTarImport}
        >
          {t('image.tarImport')}
        </Button>
        <Button
          variant="secondary"
          disabled={!canBuild}
          title={hint}
          onClick={() => {
            if (firstImageId !== null) onOpenBuild(firstImageId)
          }}
        >
          {t('image.build')}
        </Button>
        <Button variant="primary" onClick={onDefer}>
          {t('actions.defer')}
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
        hint={noImages ? t('profile.noImages') : t('profile.imagesHint')}
        className="max-w-xl"
      >
        <Select
          value={selected}
          disabled={noImages || images.isPending}
          onChange={(event) => setSelectedId(event.target.value)}
        >
          {options.length === 0 ? (
            <option value="">{t('profile.noImages')}</option>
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
