// Соответствие экранных форм и пунктов меню (T-3.12.20): точка у пункта
// меню показывает, что у формы этого пункта есть несохранённые изменения.

/** Пункт меню, рядом с которым стоит точка несохранённых изменений формы */
export const FORM_NAV: Readonly<Record<string, string>> = {
  'image-new': 'images',
  'image-edit': 'images',
  profile: 'runs',
  provider: 'env-providers',
  'network-group': 'network',
  // Форма ключа на «Ключах» (28.12.2026): черновик без значения ключа
  secret: 'env-keys',
}

/** true — у пункта меню есть форма с несохранёнными изменениями */
export function navHasDirtyForms(
  navId: string,
  states: ReadonlyMap<string, { dirty: boolean }>,
): boolean {
  for (const [formKey, state] of states) {
    if (state.dirty && FORM_NAV[formKey] === navId) return true
  }
  return false
}
