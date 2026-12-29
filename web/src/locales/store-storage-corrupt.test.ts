// Переводы кода испорченного файла записей хранилища (СИСТ-6):
// store.storage_corrupt и подсказка должны быть в обоих словарях.

import { describe, expect, it } from 'vitest'

import enCommon from './en/common.json'
import ruCommon from './ru/common.json'

describe('store.storage_corrupt (СИСТ-6)', () => {
  it('ru и en: сообщение с file и kind и подсказка', () => {
    expect(ruCommon['store.storage_corrupt']).toContain('{{kind}}')
    expect(ruCommon['store.storage_corrupt']).toContain('{{file}}')
    // Подсказка объясняет, где копия и что делать, чтобы записи читались снова
    expect(ruCommon['store.hint.storage_corrupt']).toContain('.corrupt')
    expect(enCommon['store.storage_corrupt']).toContain('{{kind}}')
    expect(enCommon['store.storage_corrupt']).toContain('{{file}}')
    expect(enCommon['store.hint.storage_corrupt']).toContain('.corrupt')
  })
})
