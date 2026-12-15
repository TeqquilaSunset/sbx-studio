// Инструкция по установке sbx для текущей ОС (FR-ONB-03, T-2.1.3, T-2.1.4).
// Команды установки взяты из официальной документации Docker Sandboxes:
// https://docs.docker.com/ai/sandboxes/install/
// (Windows: WinGet Docker.sbx; macOS: Homebrew tap docker/tap;
// Linux: официальный установщик get.docker.com с SBX=1).
// Команды включения платформы гипервизора Windows — оттуда же.
// Отдельной документированной команды обновления на странице установки нет:
// ниже — штатное обновление тем же менеджером пакетов, которым идёт установка.

export type OnboardingOs = 'windows' | 'macos' | 'linux'

export const INSTALL_DOCS_URL = 'https://docs.docker.com/ai/sandboxes/install/'

/** Команды установки для текущей ОС (копируются по одной) */
export const INSTALL_COMMANDS: Record<OnboardingOs, readonly string[]> = {
  windows: ['winget install -h Docker.sbx'],
  macos: ['brew trust docker/tap', 'brew install docker/tap/sbx'],
  linux: ['curl -fsSL https://get.docker.com | sudo SBX=1 sh'],
}

/** Команда обновления, когда версия sbx вне проверенного диапазона */
export const UPDATE_COMMANDS: Record<OnboardingOs, string> = {
  windows: 'winget upgrade Docker.sbx',
  macos: 'brew upgrade docker/tap/sbx',
  linux: 'sudo apt update && sudo apt install --only-upgrade docker-sbx',
}

/** Включение платформы гипервизора Windows (PowerShell от администратора) */
export const WINDOWS_HYPERVISOR_COMMAND =
  'Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All'

/** Текущая ОС по строке браузера */
export function detectOs(
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
): OnboardingOs {
  const ua = userAgent.toLowerCase()
  if (ua.includes('windows')) return 'windows'
  if (ua.includes('mac')) return 'macos'
  return 'linux'
}

export function installCommands(os: OnboardingOs): readonly string[] {
  return INSTALL_COMMANDS[os]
}

export function updateCommand(os: OnboardingOs): string {
  return UPDATE_COMMANDS[os]
}
