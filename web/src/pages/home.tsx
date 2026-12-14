import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

export function HomePage() {
  const { t } = useTranslation()
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6">
      <h1 className="text-3xl font-semibold">{t('home.title')}</h1>
      <p className="text-muted-foreground">{t('home.subtitle')}</p>
      <div className="flex items-center gap-2">
        <Input className="w-64" placeholder={t('home.searchPlaceholder')} />
        <Button>{t('home.action')}</Button>
      </div>
    </main>
  )
}
