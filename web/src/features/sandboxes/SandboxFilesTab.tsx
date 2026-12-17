// Вкладка «Файлы» карточки песочницы (FR-SBX-06): просмотр папок внутри
// песочницы; выгрузка и загрузка — версия 0.2 (FR-SBX-09).

import type { SandboxInfo } from '@/shared/api/domains/sandboxes'

export interface SandboxFilesTabProps {
  /** Имя песочницы */
  name: string
  /** Карточка песочницы: состояние и рабочий каталог */
  info: SandboxInfo
}

export function SandboxFilesTab() {
  return null
}
