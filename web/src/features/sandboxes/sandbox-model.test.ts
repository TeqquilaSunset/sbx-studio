// Тесты логики песочниц без компонентов: правила имени совпадают с ядром,
// предупреждения FR-SBX-04, разбор памяти/портов/CPU, сборка спецификаций
// папок и портов, сопоставление шаблонов и тела запроса создания.

import { describe, expect, it } from 'vitest'

import type { TemplateView } from '@/shared/api/contracts'

import {
  buildSandboxCreateRequest,
  buildWorkspaceSpec,
  folderWarnings,
  matchSandboxTemplate,
  parseCpus,
  parseMemory,
  parsePort,
  portPublishSpec,
  validateSandboxName,
} from './model'

function template(
  reference: string,
  images: string[] = [],
  sandboxes: string[] = [],
): TemplateView {
  const [repository, tag] = reference.split(':')
  return {
    reference,
    repository: repository ?? reference,
    tag: tag ?? '',
    digest: `sha256:${reference}`,
    size: 100,
    flavor: null,
    createdAt: '2026-12-16T10:00:00Z',
    images,
    sandboxes,
  }
}

describe('validateSandboxName', () => {
  it('принимает допустимые имена', () => {
    for (const name of ['dotnet10', 'my-sandbox.1', 'a1', 'A.B-c']) {
      expect(validateSandboxName(name), name).toBeNull()
    }
  })

  it('возвращает те же причины, что ядро: length, characters, part, reserved', () => {
    expect(validateSandboxName('a')).toBe('length')
    expect(validateSandboxName('a'.repeat(64))).toBe('length')
    expect(validateSandboxName('bad name')).toBe('characters')
    expect(validateSandboxName('имя')).toBe('characters')
    expect(validateSandboxName('-abc')).toBe('part')
    expect(validateSandboxName('abc.')).toBe('part')
    expect(validateSandboxName('a..b')).toBe('part')
    expect(validateSandboxName('default')).toBe('reserved')
    expect(validateSandboxName('Default')).toBe('reserved')
    expect(validateSandboxName('con')).toBe('reserved')
    expect(validateSandboxName('com1.extra')).toBe('reserved')
    expect(validateSandboxName('lpt9')).toBe('reserved')
  })
})

describe('folderWarnings', () => {
  it('отмечает UNC и облачные папки', () => {
    expect(folderWarnings('\\\\server\\share')).toEqual(['network'])
    expect(folderWarnings('//server/share')).toEqual(['network'])
    expect(folderWarnings('C:/Users/me/OneDrive/proj')).toEqual(['cloud'])
    expect(folderWarnings('C:/Users/me/Dropbox/proj')).toEqual(['cloud'])
    expect(folderWarnings('C:/Users/me/Google Drive/proj')).toEqual(['cloud'])
    expect(folderWarnings('C:/Users/me/YandexDisk/proj')).toEqual(['cloud'])
    expect(folderWarnings('C:/Users/me/Яндекс Диск/proj')).toEqual(['cloud'])
    expect(folderWarnings('C:/work/proj')).toEqual([])
  })
})

describe('ресурсы и порты', () => {
  it('память: двоичные единицы, минимум 512 МиБ', () => {
    expect(parseMemory('')).toEqual({ ok: true, mib: null })
    expect(parseMemory('512m')).toEqual({ ok: true, mib: 512 })
    expect(parseMemory('1g')).toEqual({ ok: true, mib: 1024 })
    expect(parseMemory('8G')).toEqual({ ok: true, mib: 8192 })
    expect(parseMemory('511m')).toMatchObject({
      ok: false,
      problem: 'minimum',
    })
    expect(parseMemory('abc')).toMatchObject({ ok: false, problem: 'format' })
    expect(parseMemory('512')).toMatchObject({ ok: false, problem: 'format' })
  })

  it('порт и CPU — целые в допустимых границах', () => {
    expect(parsePort('4096')).toBe(4096)
    expect(parsePort('0')).toBeNull()
    expect(parsePort('65536')).toBeNull()
    expect(parsePort('abc')).toBeNull()
    expect(parsePort('')).toBeNull()
    expect(parseCpus('2')).toBe(2)
    expect(parseCpus('0')).toBeNull()
    expect(parseCpus('1.5')).toBeNull()
    expect(parseCpus('')).toBeNull()
  })

  it('собирает спецификации дополнительных папок и публикации портов', () => {
    expect(buildWorkspaceSpec('C:/libs', '/home/agent/libs', false)).toBe(
      'C:/libs:/home/agent/libs',
    )
    expect(buildWorkspaceSpec('C:/libs', '/home/agent/libs', true)).toBe(
      'C:/libs:/home/agent/libs:ro',
    )
    expect(buildWorkspaceSpec('C:/libs', '', false)).toBe('C:/libs')
    expect(portPublishSpec(4096)).toBe('127.0.0.1:4096:4096')
    expect(portPublishSpec(4096, 14096)).toBe('127.0.0.1:14096:4096')
  })
})

describe('matchSandboxTemplate', () => {
  const withImage = template(
    'docker.io/library/dotnet10:1.0.0',
    ['dotnet10'],
    ['dotnet10'],
  )
  const withoutImage = template('docker.io/library/other:1.0.0', [], ['other'])

  it('находит шаблон по списку песочниц и предпочитает с образами', () => {
    expect(
      matchSandboxTemplate([withoutImage, withImage], { name: 'dotnet10' }),
    ).toBe(withImage)
    expect(
      matchSandboxTemplate([withoutImage], { name: 'other' })?.reference,
    ).toBe('docker.io/library/other:1.0.0')
  })

  it('запасное сопоставление — по ссылке образа; иначе null', () => {
    expect(
      matchSandboxTemplate([withImage], {
        name: 'ghost',
        image: 'docker.io/library/dotnet10:1.0.0',
      }),
    ).toBe(withImage)
    expect(matchSandboxTemplate([withImage], { name: 'ghost' })).toBeNull()
  })
})

describe('buildSandboxCreateRequest', () => {
  it('собирает тело без лишних полей и не добавляет NO_PROXY', () => {
    const body = buildSandboxCreateRequest({
      name: 'demo',
      template: 'docker.io/library/dotnet10:1.0.0',
      agent: 'shell',
      workspaces: ['C:/work/proj'],
      env: { FOO: 'bar' },
      cpus: 2,
      memory: '1g',
      publish: ['127.0.0.1:4096:4096'],
      skills: 'readwrite',
    })
    expect(body).toEqual({
      name: 'demo',
      template: 'docker.io/library/dotnet10:1.0.0',
      agent: 'shell',
      workspaces: ['C:/work/proj'],
      env: { FOO: 'bar' },
      cpus: 2,
      memory: '1g',
      publish: ['127.0.0.1:4096:4096'],
      skills: 'readwrite',
    })
    expect(body.env).not.toHaveProperty('NO_PROXY')
    expect(
      buildSandboxCreateRequest({
        name: 'plain',
        template: null,
        agent: 'opencode',
        workspaces: [],
        env: {},
        cpus: null,
        memory: null,
        publish: [],
        skills: null,
      }),
    ).toEqual({
      name: 'plain',
      agent: 'opencode',
      workspaces: [],
      env: {},
      publish: [],
      skills: null,
    })
  })
})
