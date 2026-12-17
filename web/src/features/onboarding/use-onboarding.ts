// Хуки мастера первого запуска (SC-23): состояние шагов, живые факты,
// стартовая библиотека и операции политики, телеметрии и SSH-доступа. Кеш
// серверного состояния — TanStack Query; после изменений инвалидируются
// связанные запросы «Доктора», библиотеки и операций.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'

import { api, applyOperation, queryKeys } from '@/shared/api'
import type {
  LibraryRef,
  OnboardingStepStatus,
  OnboardingView,
  Operation,
  ValidateOut,
} from '@/shared/api/contracts'

/** Операция мастера: следит за статусом, опрашивая активную операцию */
export function useOnboardingOperation(id: string | null) {
  const queryKey = queryKeys.operation(id ?? '')
  return useQuery({
    queryKey,
    queryFn: () => api.getOperation(id as string),
    enabled: id !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' ||
        status === 'running' ||
        status === 'cancelling'
        ? 500
        : false
    },
  })
}

export const onboardingKey = ['onboarding'] as const

/** Состояние мастера и живые факты шагов из кеша «Доктора» */
export function useOnboarding(enabled = true): UseQueryResult<OnboardingView> {
  return useQuery({
    queryKey: onboardingKey,
    queryFn: () => api.getOnboarding(),
    staleTime: 10_000,
    enabled,
  })
}

/** Перепроверка окружения: полная проверка «Доктора» и чтение мастера заново */
export function useRefreshOnboardingEnvironment() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.refreshHealth()
      return api.getOnboarding()
    },
    onSuccess: (view) => {
      queryClient.setQueryData(onboardingKey, view)
      void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
    },
  })
}

/** Сохранение статуса шага */
export function useSetOnboardingStep() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vars: { stepId: string; status: OnboardingStepStatus }) =>
      api.setOnboardingStep(vars.stepId, vars.status),
    onSuccess: (view) => {
      queryClient.setQueryData(onboardingKey, view)
    },
  })
}

/** Завершение мастера */
export function useFinishOnboarding() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (skipped: boolean) => api.finishOnboarding(skipped),
    onSuccess: (view) => {
      queryClient.setQueryData(onboardingKey, view)
    },
  })
}

function invalidateLibraryQueries(
  queryClient: ReturnType<typeof useQueryClient>,
) {
  void queryClient.invalidateQueries({ queryKey: onboardingKey })
  void queryClient.invalidateQueries({ queryKey: ['libraries', 'list'] })
  void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
  void queryClient.invalidateQueries({ queryKey: ['library'] })
  void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
}

/** Создание стартовой библиотеки в пустой папке */
export function useCreateOnboardingLibrary() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (path: string) => api.createOnboardingLibrary(path),
    onSuccess: () => {
      invalidateLibraryQueries(queryClient)
    },
  })
}

export interface OpenExistingResult {
  library: LibraryRef
  validation: ValidateOut
}

/** Подключение существующей библиотеки и проверка её файлов */
export function useOpenExistingLibrary() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (path: string): Promise<OpenExistingResult> => {
      const attached = await api.createOrAttachLibrary({
        path,
        create: false,
      })
      const validation = await api.validateLibrary()
      return {
        library: {
          id: attached.id,
          name: attached.name,
          path: attached.path,
        },
        validation,
      }
    },
    onSuccess: () => {
      invalidateLibraryQueries(queryClient)
    },
  })
}

function rememberOperation(
  queryClient: ReturnType<typeof useQueryClient>,
  operation: Operation,
) {
  applyOperation(queryClient, operation)
  void queryClient.invalidateQueries({ queryKey: queryKeys.operations })
}

/** Операция `policy.apply`: запретить всё, что не разрешено явно */
export function useApplyOnboardingPolicy() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.applyOnboardingPolicy(),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Операция `settings.apply`: отключить телеметрию sbx */
export function useDisableOnboardingTelemetry() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.disableOnboardingTelemetry(),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Операция `system.ssh_setup`: настроить SSH-доступ к песочницам */
export function useSetupOnboardingSsh() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.setupOnboardingSsh(),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}

/** Операция `system.ssh_remove`: отменить настройку SSH-доступа */
export function useRemoveOnboardingSsh() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.removeOnboardingSsh(),
    onSuccess: (operation) => rememberOperation(queryClient, operation),
  })
}
