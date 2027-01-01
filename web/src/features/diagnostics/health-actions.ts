// Таблица «код действия → маршрут или обработчик» (SC-18): куда ведёт кнопка
// действия строки проверки. «Проверить снова» — обновление вместо перехода.
// Действие демона (T-3.6.1, FR-DIA-07) запускает операцию `system.daemon.*`
// на месте — вызывающее место показывает ход и перечитывает здоровье.
// «Применить заново» профиля компании (T-3.14.16, FR-REG-14) подаёт операцию
// `company.apply` для хранилища из params.storeId; без storeId действие
// не показывается. Остальные действия ведут на раздел, где проблема решается:
// «Занятое место» (FR-DIA-05) и входящие разрешения (FR-NET-08) — в свои
// блоки, настройки sbx держатся в одном разделе (T-3.11.11) — «Отключить
// телеметрию» и «Открыть настройки sbx» там, строка «Уровень журнала
// демона» — к её карточке якорем.

import type { DaemonAction } from '@/shared/api/domains/diagnostics'

export type HealthActionTarget =
  | {
      kind: 'navigate'
      to: string
      search?: Record<string, string>
      /** Якорь раздела на странице-приёмнике (12.9) */
      hash?: string
    }
  | { kind: 'refresh' }
  | { kind: 'daemon'; action: DaemonAction }
  /** Профиль компании: хранилище из params.storeId; пусто — действие не показано */
  | { kind: 'company'; storeId: string }

const TARGETS: Record<string, HealthActionTarget> = {
  'health.action.recheck': { kind: 'refresh' },
  'health.action.open_onboarding': { kind: 'navigate', to: '/onboarding' },
  'health.action.start_daemon': { kind: 'daemon', action: 'start' },
  'health.action.login': { kind: 'navigate', to: '/login' },
  'health.action.enable_virtualization': {
    kind: 'navigate',
    to: '/onboarding',
  },
  'health.action.set_policy': { kind: 'navigate', to: '/network' },
  // Телеметрия меняется в «Настройках sbx» (T-3.11.11), не в мастере
  'health.action.disable_telemetry': { kind: 'navigate', to: '/settings/sbx' },
  'health.action.setup_ssh': { kind: 'navigate', to: '/onboarding' },
  'health.action.bootstrap_builder': { kind: 'navigate', to: '/images' },
  'health.action.open_sbx_settings': { kind: 'navigate', to: '/settings/sbx' },
  // Версия sbx ниже проверенной: ведёт к блоку «Обслуживание sbx» с «Обновить sbx»
  'health.action.update_sbx': {
    kind: 'navigate',
    to: '/diagnostics',
    hash: 'maintenance',
  },
  'health.action.open_library': { kind: 'navigate', to: '/settings' },
  'health.action.open_image': { kind: 'navigate', to: '/images' },
  // Блок «Занятое место» на «Докторе» — в поле зрения через якорь (пакет 3.6)
  'health.action.free_space': {
    kind: 'navigate',
    to: '/diagnostics',
    hash: 'disk',
  },
  'health.action.open_sandboxes': { kind: 'navigate', to: '/sandboxes' },
  'health.action.open_approvals': {
    kind: 'navigate',
    to: '/network',
    search: { tab: 'access' },
  },
  'health.action.open_certificates': {
    kind: 'navigate',
    to: '/environment/certificates',
  },
  'health.action.open_stores': { kind: 'navigate', to: '/distribution/stores' },
  // Пароль сервера агента задаётся в форме профиля запуска (T-3.14.19)
  'health.action.set_server_password': { kind: 'navigate', to: '/runs' },
  'health.action.apply_company_profile': { kind: 'company', storeId: '' },
}

/** Куда ведёт действие; неизвестный код — обновление проверки */
export function healthActionTarget(
  code: string,
  params?: Record<string, unknown>,
  checkId?: string,
): HealthActionTarget {
  // Строка «Уровень журнала демона» открывает карточку уровня в разделе
  // настроек sbx, а не начало длинной страницы
  if (checkId === 'log_level' && code === 'health.action.open_sbx_settings') {
    return { kind: 'navigate', to: '/settings/sbx', hash: 'log-level' }
  }
  const target = TARGETS[code]
  if (target === undefined) return { kind: 'refresh' }
  // «Открыть описание» сразу открывает редактор образа из параметра действия
  if (code === 'health.action.open_image' && target.kind === 'navigate') {
    const image = params?.['image']
    if (typeof image === 'string' && image !== '') {
      return { ...target, search: { image } }
    }
  }
  // «Задать пароль» одного профиля открывает форму этого профиля, где блок
  // «Пароль сервера»; нескольких — общий список профилей
  if (code === 'health.action.set_server_password') {
    const profile = params?.['profile']
    if (typeof profile === 'string' && profile !== '') {
      return { kind: 'navigate', to: `/runs/${encodeURIComponent(profile)}` }
    }
    return { kind: 'navigate', to: '/runs' }
  }
  // Для одной песочницы — вкладка «Сертификаты» её карточки, иначе общий раздел
  if (code === 'health.action.open_certificates') {
    const sandbox = params?.['sandbox']
    if (typeof sandbox === 'string' && sandbox !== '') {
      return {
        kind: 'navigate',
        to: `/sandboxes/${encodeURIComponent(sandbox)}`,
        search: { tab: 'certificates' },
      }
    }
  }
  // «Применить заново» работает с хранилищем из параметра действия
  if (code === 'health.action.apply_company_profile') {
    const storeId = params?.['storeId']
    return {
      kind: 'company',
      storeId: typeof storeId === 'string' ? storeId : '',
    }
  }
  return target
}
