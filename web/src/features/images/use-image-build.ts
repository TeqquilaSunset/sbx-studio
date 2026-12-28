// Сборка образа из редактора (T-3.12.18/19, T-3.13.72, FR-IMG-08): активная
// сборка образа, подача сборки, предпроверка с запуском рендера и признак
// скрытой функции сборки. Диалог предпроверки и отказ подачи рендерятся один
// раз — в редакторе.

import {
  createElement,
  Fragment,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import type { BuildRequest, ErrorBody, Operation } from '@/shared/api/contracts'
import { PreflightDialog } from '@/features/image-build/PreflightDialog'
import {
  isTerminalOperation,
  useActiveBuild,
  useSubmitBuild,
  useTrackedOperation,
} from '@/features/image-build/use-build'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { useVerifiedVersion } from '@/features/shell/version-features'

export interface ImageBuildOptions {
  /** Открыть экран сборки с поданной (или активной) операцией */
  onOpenBuild?: (imageId: string, operationId: string) => void
}

export interface ImageBuild {
  /** Функция сборки скрыта: версия sbx вне проверенного диапазона */
  hidden: boolean
  /** Открыть диалог «Проверка перед сборкой» */
  openPreflight: () => void
  /** Подать сборку (из диалога предпроверки) или открыть активную сборку */
  startBuild: (options?: BuildRequest) => void
  /** Сборка подаётся */
  submitting: boolean
  /** Диалог предпроверки и карточка отказа подачи — один раз на редактор */
  preflight: ReactNode
}

function errorBodyOf(error: unknown): ErrorBody {
  return error instanceof ApiError
    ? error.body
    : {
        code: 'api.unknown',
        technical: String(error),
        details: [],
        hints: [],
        output: '',
      }
}

export function useImageBuild(
  imageId: string,
  { onOpenBuild }: ImageBuildOptions = {},
): ImageBuild {
  const { t } = useTranslation('build')
  const queryClient = useQueryClient()
  const { hiddenFeatures } = useVerifiedVersion()
  const hidden = hiddenFeatures.some((feature) => feature.id === 'kit-build-v3')
  const activeBuild = useActiveBuild(imageId)
  const submitBuild = useSubmitBuild()
  const [preflightOpen, setPreflightOpen] = useState(false)
  const [buildError, setBuildError] = useState<ErrorBody | null>(null)
  const [renderOpId, setRenderOpId] = useState<string | null>(null)
  const [renderSubmitError, setRenderSubmitError] = useState<ErrorBody | null>(
    null,
  )
  const renderOp = useTrackedOperation(renderOpId)
  const renderSubmit = useMutation({
    mutationFn: () => api.submitImageRender(imageId),
    onSuccess: (operation) => {
      setRenderSubmitError(null)
      setRenderOpId(operation.id)
    },
    onError: (error) => {
      setRenderSubmitError(errorBodyOf(error))
    },
  })

  const renderRunning =
    renderSubmit.isPending ||
    (renderOpId !== null &&
      (renderOp.isPending ||
        (renderOp.data !== undefined &&
          !isTerminalOperation(renderOp.data.status))))
  const renderStatus: Operation['status'] | null = renderSubmit.isPending
    ? 'running'
    : (renderOp.data?.status ??
      (renderOpId !== null && renderOp.isPending
        ? 'running'
        : renderSubmitError !== null
          ? 'failed'
          : null))
  const renderError =
    renderSubmitError ??
    (renderOp.data?.status === 'failed'
      ? (renderOp.data.error ?? {
          code: 'api.unknown',
          technical: 'render operation failed',
          details: [],
          hints: [],
          output: '',
        })
      : null)

  useEffect(() => {
    if (renderOp.data?.status !== 'succeeded') return
    void queryClient.invalidateQueries({
      queryKey: ['library', 'images', imageId, 'render'],
    })
  }, [renderOp.data?.status, imageId, queryClient])

  const startRender = useCallback(() => {
    if (hidden || renderRunning) return
    setRenderSubmitError(null)
    renderSubmit.mutate()
  }, [hidden, renderRunning, renderSubmit])

  const openPreflight = useCallback(() => {
    if (hidden) return
    setBuildError(null)
    setPreflightOpen(true)
  }, [hidden])

  const startBuild = useCallback(
    (options?: BuildRequest) => {
      setBuildError(null)
      if (activeBuild) {
        onOpenBuild?.(imageId, activeBuild.id)
        return
      }
      submitBuild.mutate(
        { imageId, ...(options === undefined ? {} : { body: options }) },
        {
          onSuccess: (operation) => {
            onOpenBuild?.(imageId, operation.id)
          },
          onError: (error) => {
            setBuildError(errorBodyOf(error))
          },
        },
      )
    },
    [activeBuild, imageId, onOpenBuild, submitBuild],
  )

  const errorCard = buildError
    ? createElement(ApiErrorCard, {
        title: t('actions.buildFailed'),
        error: buildError,
        namespaces: ['images', 'network'],
      })
    : null

  const preflight =
    hidden || !preflightOpen
      ? errorCard
      : createElement(
          Fragment,
          null,
          errorCard,
          createElement(PreflightDialog, {
            open: true,
            onClose: () => setPreflightOpen(false),
            imageId,
            onBuild: startBuild,
            onRender: startRender,
            renderRunning,
            renderStatus,
            renderError,
          }),
        )

  return {
    hidden,
    openPreflight,
    startBuild,
    submitting: submitBuild.isPending,
    preflight,
  }
}
