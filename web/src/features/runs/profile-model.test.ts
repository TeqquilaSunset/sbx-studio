// Тесты логики формы профиля запуска: проверка идентификатора, разбор строк
// окружения и портов, сборка ProfileRequest и обратное чтение профиля.

import { describe, expect, it } from 'vitest'

import type { Profile } from '@/shared/api/contracts'
import {
  buildProfileRequest,
  collectEnvRows,
  collectPortRows,
  emptyProfileForm,
  memoryError,
  parseEnvFileText,
  profileToForm,
  validateProfileId,
} from './model'

const PROFILE: Profile = {
  schema: 1,
  id: 'my-profile',
  title: 'My profile',
  library: 'lib-1',
  image: 'opencode',
  imageVersion: '1.2.3',
  sandbox: {
    name: 'my-sbx',
    mode: 'server',
    workspaces: {
      primary: 'C:/work/proj',
      additional: [
        { path: 'C:/work/lib', target: '/home/agent/lib', readOnly: true },
      ],
    },
    resources: { cpus: 2, memory: '2g' },
    env: { KEY: 'value' },
    ports: [{ sandbox: 4096, host: 4097 }],
    skills: null,
    clone: false,
    ephemeral: false,
  },
  network: { extraAllow: ['api.example.com:443'] },
  provider: 'demo-cloud',
  launch: {
    buildIfMissing: false,
    openClient: 'none',
    desktopApp: null,
    workspaceLink: false,
  },
  server: { port: 4098 },
  autostart: true,
  createdAt: '2026-12-16T10:00:00.000Z',
  updatedAt: '2026-12-16T10:00:00.000Z',
}

describe('profile-model', () => {
  it('проверяет идентификатор профиля по формату ядра', () => {
    expect(validateProfileId('')).toBe('required')
    expect(validateProfileId('a')).toBe('invalid')
    expect(validateProfileId('Bad_ID')).toBe('invalid')
    expect(validateProfileId('-bad')).toBe('invalid')
    expect(validateProfileId('ab')).toBeNull()
    expect(validateProfileId('my-profile-1')).toBeNull()
  })

  it('разбирает переменные окружения: пустой ключ и дубликат', () => {
    const result = collectEnvRows([
      { id: 1, key: 'A', value: '1' },
      { id: 2, key: 'A', value: '2' },
      { id: 3, key: '', value: 'orphan' },
      { id: 4, key: '', value: '' },
    ])
    expect(result.env).toEqual({ A: '1' })
    expect(result.issues.get(1)).toBeUndefined()
    expect(result.issues.get(2)).toEqual({ kind: 'duplicate', key: 'A' })
    expect(result.issues.get(3)).toEqual({ kind: 'required' })
    expect(result.issues.has(4)).toBe(false)
  })

  it('разбирает файл переменных: KEY=VALUE, export, комментарии и пустые строки', () => {
    expect(
      parseEnvFileText(
        [
          '# комментарий',
          '',
          'PLAIN=value',
          'CONNECTION=host=db;port=5432',
          'export EXPORTED=ok',
          'BROKEN',
          '  SPACED = value with spaces  ',
        ].join('\n'),
      ),
    ).toEqual([
      { key: 'PLAIN', value: 'value' },
      { key: 'CONNECTION', value: 'host=db;port=5432' },
      { key: 'EXPORTED', value: 'ok' },
      { key: 'SPACED', value: ' value with spaces  ' },
    ])
    expect(parseEnvFileText('')).toEqual([])
  })

  it('разбирает порты: пустой порт хоста равен порту песочницы', () => {
    const result = collectPortRows([
      { id: 1, sandboxPort: '4096', hostPort: '' },
      { id: 2, sandboxPort: '5000', hostPort: '5050' },
      { id: 3, sandboxPort: '', hostPort: '' },
      { id: 4, sandboxPort: '', hostPort: '6000' },
      { id: 5, sandboxPort: '70000', hostPort: '' },
      { id: 6, sandboxPort: '8000', hostPort: 'bad' },
    ])
    expect(result.ports).toEqual([
      { sandbox: 4096, host: 4096 },
      { sandbox: 5000, host: 5050 },
    ])
    expect(result.issues.get(4)).toEqual({ sandbox: 'required' })
    expect(result.issues.get(5)).toEqual({ sandbox: 'invalid' })
    expect(result.issues.get(6)).toEqual({ host: 'invalid' })
  })

  it('проверяет память: формат и минимум', () => {
    expect(memoryError('')).toBeNull()
    expect(memoryError('2g')).toBeNull()
    expect(memoryError('256m')).toBe('minimum')
    expect(memoryError('много')).toBe('invalid')
  })

  it('собирает ProfileRequest из всех полей формы', () => {
    const form = profileToForm(PROFILE)
    const request = buildProfileRequest(form)
    expect(request).toEqual({
      schema: 1,
      id: 'my-profile',
      title: 'My profile',
      library: 'lib-1',
      image: 'opencode',
      imageVersion: '1.2.3',
      sandbox: {
        name: 'my-sbx',
        mode: 'server',
        workspaces: {
          primary: 'C:/work/proj',
          additional: [
            {
              path: 'C:/work/lib',
              target: '/home/agent/lib',
              readOnly: true,
            },
          ],
        },
        resources: { cpus: 2, memory: '2g' },
        env: { KEY: 'value' },
        ports: [{ sandbox: 4096, host: 4097 }],
        skills: null,
        clone: false,
        ephemeral: false,
      },
      network: { extraAllow: ['api.example.com:443'] },
      provider: 'demo-cloud',
      launch: {
        buildIfMissing: false,
        openClient: 'none',
        desktopApp: null,
        workspaceLink: false,
      },
      server: { port: 4098 },
      autostart: true,
    })
  })

  it('пустые значения формы дают значения по умолчанию', () => {
    const form = emptyProfileForm('lib-1', 'opencode')
    form.title = ''
    form.primaryPath = '   '
    form.cpus = ''
    form.memory = ''
    form.serverPort = ''
    form.envRows = [
      { id: 1, key: ' A ', value: ' v ' },
      { id: 2, key: '', value: '' },
    ]
    form.additional = [
      { id: 1, path: 'C:/a', target: '', readOnly: false },
      { id: 2, path: '  ', target: '', readOnly: false },
    ]
    const request = buildProfileRequest(form)
    expect(request.title).toBe('')
    expect(request.library).toBe('lib-1')
    expect(request.imageVersion).toBeNull()
    expect(request.provider).toBeNull()
    expect(request.sandbox).toMatchObject({
      name: 'opencode',
      mode: 'server',
      workspaces: {
        primary: null,
        additional: [{ path: 'C:/a', target: null, readOnly: false }],
      },
      resources: { cpus: null, memory: null },
      env: { A: ' v ' },
      ports: [],
    })
    expect(request.server).toEqual({ port: null })
  })
})
