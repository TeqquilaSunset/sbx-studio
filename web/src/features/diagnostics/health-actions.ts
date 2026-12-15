// Таблица «код действия → маршрут или обработчик» (SC-18): куда ведёт кнопка
// действия строки проверки. Маршруты, которых ещё нет (онбординг, песочницы,
// хранилища…), ведут на ближайший готовый раздел; список — в отчёте задачи
// T-2.1.10. «Проверить снова» — обновление вместо перехода.

export type HealthActionTarget =
  | { kind: 'refresh' }
  | { kind: 'navigate'; to: string }

const TARGETS: Record<string, HealthActionTarget> = {
  'health.action.recheck': { kind: 'refresh' },
  'health.action.open_onboarding': { kind: 'navigate', to: '/settings' },
  'health.action.start_daemon': { kind: 'navigate', to: '/settings' },
  'health.action.login': { kind: 'navigate', to: '/' },
  'health.action.enable_virtualization': { kind: 'navigate', to: '/settings' },
  'health.action.set_policy': { kind: 'navigate', to: '/network' },
  'health.action.disable_telemetry': { kind: 'navigate', to: '/settings' },
  'health.action.setup_ssh': { kind: 'navigate', to: '/settings' },
  'health.action.bootstrap_builder': { kind: 'navigate', to: '/images' },
  'health.action.open_sbx_settings': { kind: 'navigate', to: '/settings' },
  'health.action.open_library': { kind: 'navigate', to: '/settings' },
  'health.action.open_image': { kind: 'navigate', to: '/images' },
  'health.action.free_space': { kind: 'navigate', to: '/' },
  'health.action.open_sandboxes': { kind: 'navigate', to: '/' },
  'health.action.open_approvals': { kind: 'navigate', to: '/network' },
  'health.action.open_certificates': { kind: 'navigate', to: '/settings' },
  'health.action.open_stores': { kind: 'navigate', to: '/settings' },
}

/** Куда ведёт действие; неизвестный код — обновление проверки */
export function healthActionTarget(code: string): HealthActionTarget {
  return TARGETS[code] ?? { kind: 'refresh' }
}
