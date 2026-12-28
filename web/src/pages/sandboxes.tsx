// Экран «Песочницы» (SC-05, T-2.5.2, FR-SBX-01): список песочниц с фильтрами
// и действиями; создание — через профиль запуска (мастер удалён, D-31).
// Маршрут /sandboxes.

import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { SandboxesList } from '@/features/sandboxes/SandboxesList'

export function SandboxesPage() {
  const { t } = useTranslation('sandboxes')
  const navigate = useNavigate()
  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <Button
          variant="primary"
          onClick={() => {
            // Число, а не строка: маршрутизатор кодирует строку как «"1"» в адресе
            void navigate({ to: '/runs/new', search: { launch: 1 } })
          }}
        >
          {t('list.create')}
        </Button>
      </div>
      <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>
      <SandboxesList />
    </section>
  )
}
