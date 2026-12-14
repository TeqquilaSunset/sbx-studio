/*
   Формы множественного числа (NFR-L10N-04): категории — Intl.PluralRules,
   «1 файл, 2 файла, 5 файлов»; между числом и словом — неразрывный пробел.
   Число — без групп разрядов (счётчик).
*/
import { formatNumber } from '@/shared/lib/format/number'

export interface PluralForms {
  one: string
  few?: string
  many?: string
  other?: string
  zero?: string
}

type PluralCategory = keyof PluralForms

const rules = new Map<string, Intl.PluralRules>()

function getRules(lang: string): Intl.PluralRules {
  let rule = rules.get(lang)
  if (!rule) {
    rule = new Intl.PluralRules(lang)
    rules.set(lang, rule)
  }
  return rule
}

export function formatPlural(
  count: number,
  forms: PluralForms,
  options: { lang?: string } = {},
): string {
  const { lang = 'ru' } = options
  if (!Number.isFinite(count)) {
    return ''
  }
  const category = getRules(lang).select(count) as PluralCategory
  const word = forms[category] ?? forms.other ?? forms.one
  return `${formatNumber(count, { lang, grouping: false })}\u00A0${word}`
}
