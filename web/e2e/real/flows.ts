import { expect, type Page } from '@playwright/test'

import { baseUrl, dataDir } from './helpers'

// Общие предусловия сценариев F-01…F-05 для мышиного и клавиатурного проходов.
// Демо-библиотека не содержит образа dotnet10 из сценария F-01, а шаблон
// docker.io/library/dotnet10:1.0.0 есть в записи template-ls.json: создаём
// образ-предусловие и профиль через API, чтобы проверка профиля прошла, а
// запуск дошёл до шага песочницы, недоступного в демо-режиме.

/** Создаёт образ dotnet10:1.0.0 (если его нет) и профиль F-01 с уникальным id */
export async function seedDotnetProfile(
  page: Page,
  profileId: string,
): Promise<void> {
  const imageResponse = await page.request.get(
    `${baseUrl()}/api/v1/images/dotnet10`,
  )
  if (!imageResponse.ok()) {
    const created = await page.request.put(
      `${baseUrl()}/api/v1/images/dotnet10`,
      {
        headers: { 'X-Sbx-Studio': '1' },
        data: {
          document: {
            schema: 1,
            title: 'dotnet10',
            version: '1.0.0',
            agent: { kind: 'opencode', release: null },
            tools: [],
            network: {
              groups: ['opencode'],
              allow: [],
              deny: [],
              hostServices: [],
            },
            env: {},
            certificates: [],
            provider: null,
            server: { autostart: true, port: 4096 },
          },
        },
      },
    )
    expect(created.ok(), 'образ dotnet10 создан').toBeTruthy()
  }

  const existingProfile = await page.request.get(
    `${baseUrl()}/api/v1/profiles/${profileId}`,
  )
  if (existingProfile.ok()) return
  const profileResponse = await page.request.post(
    `${baseUrl()}/api/v1/profiles`,
    {
      headers: { 'X-Sbx-Studio': '1' },
      data: {
        schema: 1,
        id: profileId,
        title: `F-01 ${profileId}`,
        library: null,
        image: 'dotnet10',
        imageVersion: null,
        sandbox: {
          name: 'dotnet10',
          mode: 'server',
          workspaces: { primary: dataDir(), additional: [] },
          resources: { cpus: null, memory: null },
          env: {},
          ports: [],
          skills: null,
          clone: false,
          ephemeral: false,
        },
        provider: null,
        launch: {
          buildIfMissing: true,
          openClient: 'browser',
          desktopApp: null,
          workspaceLink: true,
        },
        // Порт далёк от занятого на машине разработки 4096 — проверка его не задевает
        server: { port: 46913, credentialRef: 'keyring' },
        autostart: false,
      },
    },
  )
  expect(profileResponse.ok(), 'профиль F-01 создан').toBeTruthy()
}

/** Создаёт провайдера-предусловие F-03/F-04 с доменом и переменной ключа */
export async function ensureProvider(
  page: Page,
  name: string,
  host: string,
  env: string,
): Promise<void> {
  const existing = await page.request.get(
    `${baseUrl()}/api/v1/providers/${name}`,
  )
  if (existing.ok()) return
  const created = await page.request.put(
    `${baseUrl()}/api/v1/providers/${name}`,
    {
      headers: { 'X-Sbx-Studio': '1' },
      data: {
        document: {
          schema: 1,
          title: `Провайдер ${name}`,
          endpoint: `https://${host}/v1`,
          local: false,
          auth: { secret: { host, env }, header: null },
          network: { groups: [], hostServices: [] },
          certificates: [],
          models: [
            {
              id: `${name}-model`,
              title: `${name} model`,
              context: 8192,
              output: 2048,
            },
          ],
          defaultModel: `${name}-model`,
          agent: null,
        },
      },
    },
  )
  expect(created.ok(), `провайдер ${name} создан`).toBeTruthy()
}
