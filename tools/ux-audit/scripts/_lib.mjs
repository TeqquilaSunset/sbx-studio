// Общее для скриптов UX-аудита: пути внутри проекта, режим, вход, снятие экрана.
// Скрипты только ходят по ссылкам и открывают вкладки и диалоги; кнопки,
// меняющие состояние, не нажимают.
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Корень репозитория — три уровня вверх: tmp/ux-audit/scripts/
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
export const OUT = join(ROOT, 'tmp', 'ux-audit')
// Режим: demo — настоящее ядро в демо-режиме (вход по билету); mock — режим-заглушка
export const MODE = process.env.AUDIT_MODE ?? 'demo'
export const SET = join(OUT, MODE)
export const DATA = join(OUT, 'data')
export const STATE = join(OUT, 'demo', 'storage.json')
export const CORE = process.env.AUDIT_CORE ?? 'http://127.0.0.1:5398'
export const WEB =
  process.env.AUDIT_WEB ??
  (MODE === 'mock' ? 'http://127.0.0.1:5399' : 'http://127.0.0.1:5397')
// Окно приложения по умолчанию (desktop/src/main.ts: 1280×800)
export const VIEW = {
  width: Number(process.env.AUDIT_WIDTH ?? 1280),
  height: Number(process.env.AUDIT_HEIGHT ?? 800),
}

const require = createRequire(join(ROOT, 'web', 'package.json'))
export const { chromium } = require('@playwright/test')

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const slug = (path) =>
  path.replace(/^\//, '').replace(/[^\p{L}\p{N}]+/gu, '_') || 'root'

/** Вход: в режиме-заглушке не нужен; в демо-режиме — билет ядра один раз, дальше cookie из файла */
export async function session(page) {
  if (MODE === 'mock') {
    await page.goto(`${WEB}/`, { waitUntil: 'load' })
    await sleep(2500)
    return
  }
  if (existsSync(STATE)) {
    await page.context().addCookies(JSON.parse(readFileSync(STATE, 'utf8')).cookies)
    return
  }
  const token = readFileSync(join(DATA, 'run', 'bootstrap.token'), 'utf8').trim()
  const response = await fetch(`${CORE}/api/v1/auth/tickets`, {
    method: 'POST',
    headers: { 'X-Sbx-Studio-Bootstrap': token },
    body: '{}',
  })
  if (!response.ok) throw new Error(`билет не выдан: ${response.status}`)
  const { ticket } = await response.json()
  await page.goto(`${WEB}/#t=${ticket}`, { waitUntil: 'load' })
  await sleep(2500)
  await page.context().storageState({ path: STATE })
}

export async function settle(page) {
  await page.waitForLoadState('load')
  try {
    await page.waitForSelector('main', { timeout: 15000 })
  } catch {
    // страницы без main (ошибка входа) снимаются как есть
  }
  for (let i = 0; i < 20; i += 1) {
    const busy = await page.evaluate(
      () =>
        document.querySelectorAll('[aria-busy="true"]').length +
        document.querySelectorAll('[data-state="loading"], .animate-spin, .animate-pulse')
          .length,
    )
    if (busy === 0) break
    await sleep(300)
  }
  await sleep(1500)
}

export async function open(page, url) {
  await page.goto(WEB + url, { waitUntil: 'load' })
  await settle(page)
}

/** Область содержания прокручивается сама (каркас закреплён по высоте окна) */
const findScroller = () => {
  let el = document.querySelector('main')
  while (el && el !== document.body) {
    const s = getComputedStyle(el)
    if ((s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 2) break
    el = el.parentElement
  }
  return el && el !== document.body ? el : document.scrollingElement
}
const scrollerMeta = new Function(`const el = (${findScroller})();
  const isDoc = el === document.scrollingElement
  const r = isDoc ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : el.getBoundingClientRect()
  return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }`)
const scrollTo = new Function(
  'y',
  `const el = (${findScroller})(); el.scrollTop = y; return el.scrollTop`,
)

// Предел кадров длинной страницы — защита от бесконечной прокрутки
const MAX_TILES = 12

/** Кадры области содержания: первый — окно целиком, дальше по высоте видимой части.
 *  Перед каждым следующим кадром содержимое прокручивается на высоту кадра;
 *  на низе (положение прокрутки не растёт) съёмка прекращается. */
async function tiles(page, dir) {
  mkdirSync(dir, { recursive: true })
  const m = await page.evaluate(scrollerMeta)
  let index = 0
  let previous = -1
  while (index < MAX_TILES) {
    const actual = await page.evaluate(scrollTo, index === 0 ? 0 : previous + m.clientHeight)
    if (index > 0 && actual <= previous) break
    await sleep(350)
    const clip =
      index === 0
        ? { x: 0, y: 0, width: VIEW.width, height: VIEW.height }
        : { x: m.left, y: m.top, width: m.width, height: m.height }
    await page.screenshot({ path: join(dir, `${String(index).padStart(2, '0')}.png`), clip })
    index += 1
    previous = actual
    if (actual + m.clientHeight >= m.scrollHeight) break
  }
  await page.evaluate(scrollTo, 0)
  return { height: m.scrollHeight, tiles: index }
}

const OUTLINE = `(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
  }
  const text = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()
  const name = (el) => text(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '(icon)'
  const all = (sel) => [...document.querySelectorAll(sel)].filter(vis)
  const main = document.querySelector('main')
  const header = document.querySelector('header')
  const nav = document.querySelector('nav')
  return {
    path: location.pathname + location.search,
    headings: all('h1,h2,h3,h4,h5,h6,[role=heading]').map((h) => ({
      level: h.tagName.toLowerCase() + (h.getAttribute('aria-level') ? '[' + h.getAttribute('aria-level') + ']' : ''),
      text: text(h),
    })),
    buttons: all('button,[role=button]').map(name),
    tabs: all('[role=tab]').map((t) => ({ text: name(t), selected: t.getAttribute('aria-selected') })),
    links: all('a[href]').map((a) => ({ text: name(a), href: a.getAttribute('href') })),
    labels: all('label').map(text),
    ths: all('th').map(text),
    details: [...document.querySelectorAll('details')].map((d) => ({
      open: d.open,
      summary: text(d.querySelector('summary') || d).slice(0, 120),
    })),
    dialogs: all('[role=dialog]').map((d) => text(d).slice(0, 6000)),
    headerText: header ? text(header) : '',
    navText: nav ? text(nav) : '',
    mainText: main ? main.innerText : '',
    text: document.body.innerText,
  }
})()`

/** Снимки, структура и текст одного экрана */
export async function capture(page, key) {
  const info = await tiles(page, join(SET, 'shots', key))
  const outline = await page.evaluate(OUTLINE)
  mkdirSync(join(SET, 'outline'), { recursive: true })
  mkdirSync(join(SET, 'text'), { recursive: true })
  writeFileSync(join(SET, 'outline', `${key}.json`), JSON.stringify(outline, null, 1))
  const dialog = outline.dialogs.length > 0 ? `\n--- dialog ---\n${outline.dialogs.join('\n')}\n` : ''
  writeFileSync(
    join(SET, 'text', `${key}.txt`),
    `[${outline.path}] height=${info.height} tiles=${info.tiles}\n--- header ---\n${outline.headerText}\n--- nav ---\n${outline.navText}\n--- main ---\n${outline.mainText}\n${dialog}`,
  )
  const main = outline.mainText
  return {
    key,
    ...info,
    buttons: outline.buttons.length,
    rows: outline.ths.length > 0 ? main.split('\n').length - 1 : 0,
    chars: main.length,
  }
}

/** Последовательно нажимает каждую вкладку и снимает результат */
export async function captureTabs(page, url, prefix) {
  const out = []
  await open(page, url)
  const names = await page.evaluate(() =>
    [...document.querySelectorAll('[role=tab]')]
      .filter((tab) => tab.getBoundingClientRect().width > 0)
      .map((tab) => (tab.innerText || tab.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()),
  )
  for (const name of names) {
    const key = `${prefix}__tab_${slug(name)}`
    try {
      await page.getByRole('tab', { name, exact: true }).first().click({ timeout: 5000 })
      await sleep(1500)
      out.push(await capture(page, key))
    } catch (error) {
      out.push({ key, error: String(error).slice(0, 160) })
    }
  }
  return out
}

/** Раскрывает все закрытые details на экране и снимает результат */
export async function captureExpanded(page, url, key) {
  await open(page, url)
  for (let i = 0; i < 12; i += 1) {
    const closed = page.locator('details:not([open]) > summary').first()
    if ((await closed.count()) === 0) break
    try {
      await closed.click({ timeout: 3000 })
      await sleep(700)
    } catch {
      break
    }
  }
  await sleep(1200)
  return capture(page, key)
}

export function report(results, name) {
  mkdirSync(SET, { recursive: true })
  writeFileSync(join(SET, `results-${name}.json`), JSON.stringify(results, null, 1))
  for (const line of results) {
    if (line.error) console.log(`ERR ${line.key}: ${line.error}`)
    else console.log(`${line.key.padEnd(52)} ${String(line.height).padStart(5)} px ${line.tiles} tiles`)
  }
}
