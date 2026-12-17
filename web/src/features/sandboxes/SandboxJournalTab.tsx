// Вкладка «Журнал» карточки песочницы (FR-SBX-06): хвост журнала сервера
// агента OpenCode внутри песочницы.

import type { SandboxInfo } from '@/shared/api/domains/sandboxes'

export interface SandboxJournalTabProps {
  /** Имя песочницы */
  name: string
  /** Карточка песочницы: агент и состояние */
  info: SandboxInfo
}

export function SandboxJournalTab() {
  return null
}
