// Страница мастера создания образа (T-3.12.18/19/20/21): свой маршрут
// /images/new — возврат браузером попадает прямо в мастер, введённое
// хранится черновиком до конца сеанса вкладки.

import { useTranslation } from 'react-i18next'

import { ImageWizard } from '@/features/images/ImageWizard'

export function ImageNewPage() {
  const { t } = useTranslation('images')
  return (
    <section
      className="flex min-h-full flex-col gap-4"
      aria-label={t('wizard.title')}
    >
      <ImageWizard />
    </section>
  )
}
