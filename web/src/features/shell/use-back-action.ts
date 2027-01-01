// Подпись и действие возврата для кнопок состояний «не найдено» (T-3.14.25):
// если из истории известна страница, откуда пришли, — «Назад: <страница>» и
// переход по истории; иначе — прежняя подпись родителя и обычный переход.

import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { titleFor, useNavigationHistory } from './history-trail'

export function useBackAction(fallback: {
  to: string
  search?: Record<string, unknown>
  label: string
}): { label: string; go: () => void } {
  const { t } = useTranslation('shell')
  const router = useRouter()
  const nav = useNavigationHistory()
  const previous = nav.previousDifferent
  if (previous !== null) {
    const title = titleFor(previous.pathname, previous.search)
    return {
      label: t('navigation.backTo', { title }),
      go: () => {
        router.history.go(previous.index - nav.currentIndex)
      },
    }
  }
  return {
    label: fallback.label,
    go: () => {
      void router.navigate({
        to: fallback.to,
        ...(fallback.search !== undefined ? { search: fallback.search } : {}),
      } as never)
    },
  }
}
