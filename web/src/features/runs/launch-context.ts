// Контекст панели запуска профиля: общий для списка запусков и обзора.
// Провайдер живёт в корне приложения и держит операцию одной панели.

import { createContext, useContext } from 'react'

import type { Operation, Profile } from '@/shared/api/contracts'

export interface LaunchController {
  /** Текущая операция панели (из ответа и событий op.updated) */
  current: Operation | null
  /** Профиль открытой панели */
  profile: Profile | null
  /** Операция выполняется или отменяется */
  active: boolean
  /** Идентификатор профиля, для которого сейчас подаётся операция */
  busyId: string | null
  /** Подать операцию запуска и открыть панель */
  launch: (profile: Profile) => Promise<void>
  /**
   * Подать запуск заново и обновить панель (панель «Нужен ключ» после записи
   * ключа); отказ подачи — исключением, без общего уведомления.
   */
  relaunch: (profile: Profile) => Promise<Operation>
  /** Повторить запуск того же профиля */
  retry: () => Promise<void>
  /** Отменить текущую операцию */
  cancel: () => Promise<void>
  /** Закрыть панель (когда операция завершена) */
  close: () => void
}

export const LaunchContext = createContext<LaunchController | null>(null)

export function useLaunch(): LaunchController {
  const controller = useContext(LaunchContext)
  if (!controller) {
    throw new Error(
      'useLaunch: нет LaunchProvider — панель запуска не подключена',
    )
  }
  return controller
}
