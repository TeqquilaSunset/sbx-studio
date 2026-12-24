// Обход экранов для UX-аудита: маршруты, вкладки, раскрытые блоки, каркас,
// шаги онбординга, диалоги, карточки. Только навигация и просмотр.
//   AUDIT_MODE=demo|mock node crawl.mjs [all|routes|tabs|details|shell|onboarding|dialogs|views]
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  SET,
  VIEW,
  chromium,
  sleep,
  slug,
  session,
  open,
  capture,
  captureTabs,
  captureExpanded,
  report,
} from './_lib.mjs'

const START = [
  '/',
  '/runs',
  '/runs/new',
  '/sandboxes',
  '/library',
  '/images',
  '/network',
  '/environment/variables',
  '/environment/keys',
  '/environment/providers',
  '/environment/providers/new',
  '/environment/certificates',
  '/environment/skills',
  '/environment/volumes',
  '/distribution/tars',
  '/distribution/builds',
  '/distribution/stores',
  '/integrations/mcp',
  '/diagnostics',
  '/diagnostics/logs',
  '/operations',
  '/settings',
  '/settings/sbx',
  '/onboarding',
  '/login',
]

/** Стартовые маршруты и внутренние ссылки с них (одна карточка операции — тоже) */
async function routes(page) {
  const out = []
  const queue = [...START]
  const seen = new Set()
  let operationsOpened = 0
  while (queue.length > 0) {
    const url = queue.shift()
    const key = slug(url)
    if (seen.has(key)) continue
    seen.add(key)
    try {
      await open(page, url)
      out.push(await capture(page, key))
      const outline = JSON.parse(readFileSync(join(SET, 'outline', `${key}.json`), 'utf8'))
      for (const link of outline.links) {
        const href = link.href
        if (!href?.startsWith('/') || href.startsWith('//') || href.startsWith('/gallery')) continue
        if (/^\/operations\/[^/]+$/.test(href)) {
          operationsOpened += 1
          if (operationsOpened > 1) continue
        }
        if (seen.has(slug(href)) || queue.some((item) => slug(item) === slug(href))) continue
        queue.push(href)
      }
    } catch (error) {
      out.push({ key, error: String(error).slice(0, 300) })
    }
  }
  return out
}

/** Вкладки первой песочницы и первых двух образов списка */
async function tabs(page) {
  const out = []
  const targets = []
  await open(page, '/sandboxes')
  const sandbox = await page.evaluate(
    () => [...document.querySelectorAll('main a[href^="/sandboxes/"]')].map((a) => a.getAttribute('href'))[0],
  )
  if (sandbox) targets.push([sandbox, 'sandbox'])
  await open(page, '/images')
  const images = await page.evaluate(() =>
    [...new Set([...document.querySelectorAll('main a[href^="/images?image="]')].map((a) => a.getAttribute('href')))].slice(0, 2),
  )
  images.forEach((href, index) => targets.push([href, index === 0 ? 'image' : 'image2']))
  for (const [url, prefix] of targets) out.push(...(await captureTabs(page, url, prefix)))
  return out
}

async function details(page) {
  const out = []
  out.push(await captureExpanded(page, '/', 'root__expanded'))
  out.push(await captureExpanded(page, '/diagnostics', 'diagnostics__expanded'))
  out.push(await captureExpanded(page, '/settings/sbx', 'settings_sbx__expanded'))
  return out
}

/** Палитра команд и панель операций */
async function shell(page) {
  const out = []
  await open(page, '/')
  await page.keyboard.press('Control+K')
  await sleep(900)
  out.push(await capture(page, 'shell__palette'))
  await page.keyboard.press('Escape')
  await sleep(600)
  await page.getByTestId('operations-toggle').click({ timeout: 4000 })
  await sleep(1200)
  out.push(await capture(page, 'shell__ops_panel'))
  await page.keyboard.press('Escape')
  return out
}

/** Шаги мастера первого запуска — переход кликом по пункту списка */
async function onboarding(page) {
  const out = []
  await open(page, '/onboarding')
  const steps = await page.locator('main button').evaluateAll((buttons) =>
    buttons
      .map((button, index) => [index, (button.innerText || '').replace(/\s+/g, ' ').trim()])
      .filter(([, text]) => /^\d+\s/.test(text)),
  )
  for (const [index, text] of steps) {
    const key = `onboarding__step_${slug(text)}`
    try {
      await page.locator('main button').nth(index).click({ timeout: 4000 })
      await sleep(1200)
      out.push(await capture(page, key))
    } catch (error) {
      out.push({ key, error: String(error).slice(0, 160) })
    }
  }
  return out
}

const DIALOGS = [
  ['/integrations/mcp', 'Подробнее', 'mcp__details'],
  ['/environment/certificates', 'Просмотреть', 'cert__view'],
  ['/environment/certificates', 'Импортировать', 'cert__import'],
  ['/environment/skills', 'Добавить из репозитория…', 'skills__add_repo'],
  ['/environment/skills', 'Импортировать с компьютера…', 'skills__import'],
  ['/images', 'Создать образ', 'images__create'],
  ['/images', 'Переименовать', 'images__rename'],
]

/** Диалоги: открываются и закрываются Escape, их кнопки не нажимаются */
async function dialogs(page) {
  const out = []
  for (const [url, button, key] of DIALOGS) {
    try {
      await open(page, url)
      const trigger = page.getByRole('button', { name: button, exact: true }).first()
      if ((await trigger.count()) === 0) continue
      await trigger.click({ timeout: 5000 })
      await sleep(1200)
      out.push(await capture(page, `dialog__${key}`))
      await page.keyboard.press('Escape')
      await sleep(500)
    } catch (error) {
      out.push({ key: `dialog__${key}`, error: String(error).slice(0, 200) })
    }
  }
  return out
}

/** Карточки: группа на «Сети», запись сборки, том — по первой кнопке «Открыть»; операция — по ссылке */
async function views(page) {
  const out = []
  for (const [url, key] of [
    ['/network', 'network__group_open'],
    ['/distribution/builds', 'builds__open'],
    ['/environment/volumes', 'volumes__open'],
  ]) {
    try {
      await open(page, url)
      const trigger = page.getByRole('button', { name: 'Открыть', exact: true }).first()
      if ((await trigger.count()) === 0) continue
      await trigger.click({ timeout: 5000 })
      await sleep(1500)
      out.push(await capture(page, key))
    } catch (error) {
      out.push({ key, error: String(error).slice(0, 200) })
    }
  }
  try {
    await open(page, '/operations')
    const link = page.locator('main a[href^="/operations/"]').first()
    if ((await link.count()) > 0) {
      await link.click({ timeout: 5000 })
      await sleep(1800)
      out.push(await capture(page, 'operation__open'))
    }
  } catch (error) {
    out.push({ key: 'operation__open', error: String(error).slice(0, 200) })
  }
  return out
}

const STEPS = { routes, tabs, details, shell, onboarding, dialogs, views }
const wanted = process.argv[2] ?? 'all'

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: VIEW, locale: 'ru-RU', colorScheme: 'light' })
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(`pageerror ${page.url()}: ${error.message}`))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console ${page.url()}: ${message.text().slice(0, 300)}`)
})
await session(page)

const results = []
for (const [name, step] of Object.entries(STEPS)) {
  if (wanted !== 'all' && wanted !== name) continue
  try {
    results.push(...(await step(page)))
  } catch (error) {
    results.push({ key: name, error: String(error).slice(0, 300) })
  }
}
report(results, wanted)
if (errors.length > 0) console.log(`ошибки страницы: ${errors.length}`)
await browser.close()
