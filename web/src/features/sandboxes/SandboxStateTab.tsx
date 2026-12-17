// Вкладка «Состояние» карточки песочницы (FR-SBX-06): все сведения песочницы
// из `sbx inspect` — идентификатор, версии, ресурсы, папки, сеть, MCP.

import type { SandboxInfo } from '@/shared/api/domains/sandboxes'

export interface SandboxStateTabProps {
  /** Карточка песочницы — источник всех сведений вкладки */
  info: SandboxInfo
}

export function SandboxStateTab() {
  return null
}
