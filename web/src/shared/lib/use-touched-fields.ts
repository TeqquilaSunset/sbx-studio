import { useCallback, useState } from 'react'

/*
   Поля, которых касался пользователь (T-3.12.34, T-3.12.35): ошибка поля
   показывается после ввода в него или после попытки отправки, а не на только
   что открытой форме. Форма сама решает, какие ошибки считать: `showError`
   — только разрешение на показ.
*/
export function useTouchedFields() {
  const [touched, setTouched] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  )
  const [submitted, setSubmitted] = useState(false)

  /** Пользователь изменил или покинул поле */
  const touch = useCallback((name: string) => {
    setTouched((previous) => {
      if (previous.has(name)) return previous
      const next = new Set(previous)
      next.add(name)
      return next
    })
  }, [])

  /** Попытка отправить форму: ошибки показываются у всех полей */
  const markSubmitted = useCallback(() => setSubmitted(true), [])

  const reset = useCallback(() => {
    setTouched(new Set<string>())
    setSubmitted(false)
  }, [])

  /** true — ошибку поля можно показать */
  const showError = useCallback(
    (name: string): boolean => submitted || touched.has(name),
    [submitted, touched],
  )

  const hasInteracted = submitted || touched.size > 0

  return { touch, markSubmitted, reset, showError, hasInteracted }
}
