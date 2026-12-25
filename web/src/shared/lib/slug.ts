// Слуги идентификаторов из названия (T-3.12.16, T-3.12.18): транслитерация
// кириллицы, только строчные латинские буквы, цифры и дефис; суффикс для
// занятого идентификатора и запасное слово для короткого названия.

const CYRILLIC: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'iu',
  я: 'ia',
}

/** Слуг из названия: латиница и цифры, транслитерация кириллицы, остальное — дефис */
export function slugFromTitle(title: string): string {
  let result = ''
  for (const char of title.toLowerCase()) {
    const mapped = CYRILLIC[char]
    if (mapped !== undefined) {
      result += mapped
    } else if ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')) {
      result += char
    } else {
      result += '-'
    }
  }
  // Обрезка по длине не должна оставлять дефис на конце
  const slug = result
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 41)
    .replace(/-+$/, '')
  return slug.length >= 2 ? slug : 'store'
}

/** Свободный идентификатор: к слугу добавляется -2, -3, … при совпадении */
export function uniqueSlug(base: string, taken: readonly string[]): string {
  const used = new Set(taken)
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1
  }
  return `${base}-${suffix}`
}
