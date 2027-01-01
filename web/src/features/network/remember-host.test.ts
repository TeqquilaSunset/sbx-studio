// «Разрешить и запомнить» (FR-PRF-15): поиск профиля песочницы, запомненные
// хосты и тело PUT профиля без потери полей — чистые помощники remember-host.

import { describe, expect, it } from 'vitest'

import type { Profile, ProfileList, ProfileView } from '@/shared/api/contracts'
import {
  findProfileForSandbox,
  profileRequestOf,
  profileSandboxName,
  rememberedHosts,
} from './remember-host'

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    schema: 1,
    id: 'demo',
    title: 'Demo',
    library: null,
    image: 'opencode',
    imageVersion: null,
    sandbox: {
      name: 'demo-sbx',
      mode: 'server',
      workspaces: {
        primary: 'C:/work/demo',
        additional: [
          { path: 'C:/work/lib', target: '/home/agent/lib', readOnly: true },
        ],
      },
      resources: { cpus: 2, memory: '4g' },
      env: { KEY: 'value' },
      ports: [{ sandbox: 4096, host: 4097 }],
      skills: 'readwrite',
      clone: false,
      ephemeral: false,
    },
    network: { extraAllow: ['api.example.com:443'] },
    provider: 'corp',
    launch: {
      buildIfMissing: false,
      openClient: 'desktopApp',
      desktopApp: { exe: 'code.exe', args: ['--x'], env: { A: '1' } },
      workspaceLink: false,
    },
    server: { port: 4098 },
    autostart: true,
    ...overrides,
  }
}

function view(overrides: Partial<ProfileView> = {}): ProfileView {
  return { profile: profile(), sandbox: null, address: null, ...overrides }
}

function list(profiles: ProfileView[]): ProfileList {
  return { profiles, unreadableFiles: [] }
}

describe('remember-host', () => {
  it('ищет профиль по имени песочницы, образу и живому имени', () => {
    const normal = view()
    const byImage = view({
      profile: profile({
        id: 'image-only',
        image: 'opencode',
        sandbox: { name: null, mode: 'server', clone: false, ephemeral: false },
      }),
    })
    const live = view({
      profile: profile({
        id: 'live',
        sandbox: {
          name: 'other',
          mode: 'server',
          clone: false,
          ephemeral: false,
        },
      }),
      sandbox: { name: 'live-sbx', state: 'running', agent: 'opencode' },
    })

    expect(profileSandboxName(byImage.profile)).toBe('opencode')
    expect(
      findProfileForSandbox(list([normal, byImage, live]), 'demo-sbx')?.id,
    ).toBe('demo')
    expect(
      findProfileForSandbox(list([normal, byImage, live]), 'opencode')?.id,
    ).toBe('image-only')
    expect(
      findProfileForSandbox(list([normal, byImage, live]), 'live-sbx')?.id,
    ).toBe('live')
    expect(findProfileForSandbox(list([normal]), 'unknown')).toBeUndefined()
    expect(findProfileForSandbox(undefined, 'demo-sbx')).toBeUndefined()
    expect(findProfileForSandbox(list([normal]), '')).toBeUndefined()
  })

  it('старый профиль без network читается как пустой список', () => {
    const legacy = profile()
    delete legacy.network
    expect(rememberedHosts(legacy)).toEqual([])
    expect(rememberedHosts(profile())).toEqual(['api.example.com:443'])
  })

  it('собирает тело PUT профиля со всеми полями и network.extraAllow', () => {
    const request = profileRequestOf(profile())

    expect(request).toEqual({
      schema: 1,
      id: 'demo',
      title: 'Demo',
      library: null,
      image: 'opencode',
      imageVersion: null,
      sandbox: {
        name: 'demo-sbx',
        mode: 'server',
        workspaces: {
          primary: 'C:/work/demo',
          additional: [
            { path: 'C:/work/lib', target: '/home/agent/lib', readOnly: true },
          ],
        },
        resources: { cpus: 2, memory: '4g' },
        env: { KEY: 'value' },
        ports: [{ sandbox: 4096, host: 4097 }],
        skills: 'readwrite',
        clone: false,
        ephemeral: false,
      },
      network: { extraAllow: ['api.example.com:443'] },
      provider: 'corp',
      launch: {
        buildIfMissing: false,
        openClient: 'desktopApp',
        desktopApp: { exe: 'code.exe', args: ['--x'], env: { A: '1' } },
        workspaceLink: false,
      },
      server: { port: 4098 },
      autostart: true,
    })
  })
})
