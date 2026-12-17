// Вкладка «Терминал» карточки песочницы (FR-SBX-06, FR-SBX-08, FR-CLI-05):
// внешнее окно терминала с сеансом песочницы — агент, OpenCode или оболочка.

import type { SandboxInfo } from '@/shared/api/domains/sandboxes'

export interface SandboxTerminalTabProps {
  /** Имя песочницы */
  name: string
  /** Карточка песочницы: агент и состояние */
  info: SandboxInfo
}

export function SandboxTerminalTab() {
  return null
}
