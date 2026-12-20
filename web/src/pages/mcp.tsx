// Экран «MCP-серверы» (SC-27, T-3.7.8, FR-MCP-01…06): маршрут
// /integrations/mcp. Содержимое — McpSection.

import { useTranslation } from 'react-i18next'

import { McpSection } from '@/features/mcp/McpSection'

export function McpPage() {
  const { t } = useTranslation('mcp')
  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <McpSection />
    </section>
  )
}
