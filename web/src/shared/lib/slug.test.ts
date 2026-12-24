// Тесты слуга из названия и свободного идентификатора (T-3.12.16, T-3.12.18)

import { describe, expect, it } from 'vitest'

import { slugFromTitle, uniqueSlug } from './slug'

describe('slugFromTitle', () => {
  it('складывает идентификатор из русского названия', () => {
    expect(slugFromTitle('Мой профиль')).toBe('moi-profil')
    expect(slugFromTitle('Корпоративный реестр')).toBe('korporativnyi-reestr')
  })

  it('оставляет латиницу и цифры, схлопывает дефисы', () => {
    expect(slugFromTitle('  My  Profile #1  ')).toBe('my-profile-1')
  })

  it('короткое или пустое название даёт запасное слово', () => {
    expect(slugFromTitle('')).toBe('store')
    expect(slugFromTitle('!!')).toBe('store')
    expect(slugFromTitle('я')).toBe('ia')
  })

  it('обрезает длинный слуг до 41 символа', () => {
    expect(slugFromTitle('a'.repeat(60))).toHaveLength(41)
  })
})

describe('uniqueSlug', () => {
  it('свободный идентификатор не меняет', () => {
    expect(uniqueSlug('moi-profil', ['demo-opencode'])).toBe('moi-profil')
  })

  it('занятый идентификатор получает суффикс -2, затем -3', () => {
    expect(uniqueSlug('moi-profil', ['moi-profil'])).toBe('moi-profil-2')
    expect(uniqueSlug('moi-profil', ['moi-profil', 'moi-profil-2'])).toBe(
      'moi-profil-3',
    )
  })
})
