// Переводы кода испорченного файла записей хранилища (СИСТ-6):
// store.storage_corrupt и подсказка должны быть в обоих словарях.

import { describe, expect, it } from 'vitest'

import enCommon from './en/common.json'
import ruCommon from './ru/common.json'

describe('store.storage_corrupt (СИСТ-6)', () => {
  it('ru и en: сообщение с file и kind и подсказка', () => {
    expect(ruCommon['store.storage_corrupt']).toBe(
      'Файл записей {{kind}} повреждён: {{file}} — копия сохранена рядом',
    )
    expect(ruCommon['store.hint.storage_corrupt']).toContain('{{file}}')
    expect(enCommon['store.storage_corrupt']).toContain('{{kind}}')
    expect(enCommon['store.storage_corrupt']).toContain('{{file}}')
    expect(enCommon['store.hint.storage_corrupt']).toContain('{{file}}')
  })
})
