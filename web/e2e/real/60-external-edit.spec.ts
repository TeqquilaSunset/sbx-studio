import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

// Внешняя правка файла на диске отражается в списке без перезагрузки
// страницы (10.7.5): в файл демо-группы pypi добавляется хост; список
// сетевых групп обновляется по событию library.changed.

import {
  dataDir,
  markNoReload,
  noReloadKept,
  t,
  skipWithoutCore,
} from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

test('внешняя правка группы видна в списке без перезагрузки', async ({
  page,
}) => {
  await page.goto('/network')
  await expect(page.getByRole('heading', { name: t('network') })).toBeVisible()
  await markNoReload(page)

  // Строка группы PyPI: у демо-версии два хоста
  const row = page.getByRole('row', { name: /PyPI/ })
  await expect(row).toBeVisible()
  const hostsCell = row.getByRole('cell').nth(1)
  await expect(hostsCell).toHaveText(/2/)

  // Внешняя правка файла группы — как в редакторе пользователя (одна запись)
  const groupPath = join(dataDir(), 'demo-library', 'groups', 'pypi.yaml')
  const before = readFileSync(groupPath, 'utf8')
  writeFileSync(
    groupPath,
    `${before.trimEnd()}\n  - external-check.demo:443\n`,
    'utf8',
  )

  // Событие library.changed доходит по WebSocket: число хостов меняется,
  // страница не перезагружалась
  await expect(hostsCell).toHaveText(/3/, { timeout: 20_000 })
  await expect(await noReloadKept(page)).toBe(true)
})
