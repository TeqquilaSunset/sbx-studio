// Сборка образа из редактора (T-3.12.18/19, FR-IMG-08): активная сборка
// образа, подача сборки, предпроверка и признак скрытой функции сборки.
// Диалог предпроверки и отказ подачи рендерятся один раз — в редакторе.

import {
  createElement,
  Fragment,
  useCallback,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { BuildRequest, ErrorBody } from '@/shared/api/contracts'
import { PreflightDialog } from '@/features/image-build/PreflightDialog'
import {
  useActiveBuild,
  useSubmitBuild,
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

export function useImageBuild(
  imageId: string,
  { onOpenBuild }: ImageBuildOptions = {},
): ImageBuild {
  const { t } = useTranslation('build')
  const { hiddenFeatures } = useVerifiedVersion()
  const hidden = hiddenFeatures.some((feature) => feature.id === 'kit-build-v3')
  const activeBuild = useActiveBuild(imageId)
  const submitBuild = useSubmitBuild()
  const [preflightOpen, setPreflightOpen] = useState(false)
  const [buildError, setBuildError] = useState<ErrorBody | null>(null)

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
            setBuildError(
              error instanceof ApiError
                ? error.body
                : {
                    code: 'api.unknown',
                    technical: String(error),
                    details: [],
                    hints: [],
                    output: '',
                  },
            )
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
