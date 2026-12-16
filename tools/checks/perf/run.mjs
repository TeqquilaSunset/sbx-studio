// Стенд замера переходов между разделами и списка песочниц (T-2.8.6,
// NFR-PERF-04). Собирает интерфейс, зеркалит его в пакет ядра, поднимает
// ядро в демо-режиме и меряет время внутри страницы в Chromium из
// web/node_modules.
//
// Запуск из корня дерева:
//   node tools/checks/perf/run.mjs
//
// Результат: таблицы в стандартный вывод (UTF-8) и tools/checks/perf/results.json.

import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os, { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '../../..')
const webDir = join(repoRoot, 'web')
const coreDir = join(repoRoot, 'core')
const resultsJsonPath = join(scriptDir, 'results.json')

const isWin = process.platform === 'win32'
const CORE_START_TIMEOUT_MS = 180_000
const SECTION_RUNS = 5
const LIST_RUNS = 3
const BUDGET_MS = 200

// Разделы для замера переходов. В текущем интерфейсе у «Шаблонов» и
// «Операций» нет отдельных ссылок боковой навигации: «Шаблоны» — часть
// экрана «Раздача» (ссылка «Тары», /distribution/tars), «Операции» —
// выдвижная панель по кнопке верхней строки. Меряем ближайшие элементы
// навигации и отмечаем это в отчёте.
const SECTIONS = [
  { name: 'Обзор', kind: 'link', href: '/', heading: 'Обзор' },
  {
    name: 'Песочницы',
    kind: 'link',
    href: '/sandboxes',
    heading: 'Песочницы',
  },
  { name: 'Образы', kind: 'link', href: '/images', heading: 'Образы' },
  {
    name: 'Шаблоны',
    kind: 'link',
    href: '/distribution/tars',
    heading: 'Раздача',
    note: 'ссылка «Тары» — экран «Раздача», раздел шаблонов',
  },
  { name: 'Сеть', kind: 'link', href: '/network', heading: 'Сеть' },
  { name: 'Операции', kind: 'panel', heading: 'Операции', note: 'панель операций из верхней строки' },
  {
    name: 'Настройки',
    kind: 'link',
    href: '/settings',
    heading: 'Настройки приложения',
  },
]

function log(message) {
  console.log(`[perf] ${message}`)
}

function round2(value) {
  return Math.round(value * 100) / 100
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle]
}

function stats(samples) {
  return {
    samples: samples.map(round2),
    medianMs: round2(median(samples)),
    maxMs: round2(Math.max(...samples)),
  }
}

function formatTable(headers, rows) {
  const widths = headers.map((header) => header.length)
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index], String(cell).length)
    })
  }
  const line = (cells) =>
    cells.map((cell, index) => String(cell).padEnd(widths[index])).join(' | ')
  return [
    line(headers),
    widths.map((width) => '-'.repeat(width)).join('-+-'),
    ...rows.map(line),
  ].join('\n')
}

function runStep(command, args, { cwd, timeoutMs = 600_000 } = {}) {
  const argv =
    isWin && /^(pnpm|npx)$/.test(command)
      ? ['cmd', '/c', command, ...args]
      : [command, ...args]
  return spawnSync(argv[0], argv.slice(1), {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    env: process.env,
  })
}

function requireStep(command, args, options, label) {
  log(`${label}…`)
  const result = runStep(command, args, options)
  if (result.error !== undefined || result.status !== 0) {
    const detail =
      result.error !== undefined ? String(result.error) : `код ${result.status}`
    process.stderr.write((result.stdout ?? '').slice(-4000))
    process.stderr.write((result.stderr ?? '').slice(-4000))
    throw new Error(`${label}: не удалось (${detail})`)
  }
}

function killTree(pid) {
  if (pid === undefined) return
  if (isWin) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // процесс уже завершился
    }
  }
}

function waitForReady(child) {
  return new Promise((resolveReady, rejectReady) => {
    let buffer = ''
    let stderrTail = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(
      () => finish(rejectReady, new Error('строка готовности не пришла')),
      CORE_START_TIMEOUT_MS,
    )
    const onLine = (line) => {
      if (!line.startsWith('{') || !line.includes('"ready"')) return
      try {
        const payload = JSON.parse(line)
        if (
          payload.event === 'ready' &&
          typeof payload.port === 'number' &&
          typeof payload.ticket === 'string'
        ) {
          finish(resolveReady, payload)
        }
      } catch {
        // не JSON — не строка готовности
      }
    }
    child.stdout?.on('data', (chunk) => {
      buffer += chunk.toString()
      let index = buffer.indexOf('\n')
      while (index !== -1) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line !== '') onLine(line)
        index = buffer.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000)
    })
    child.on('exit', (code) => {
      finish(
        rejectReady,
        new Error(`ядро завершилось с кодом ${code}: ${stderrTail}`),
      )
    })
    child.on('error', (error) => finish(rejectReady, error))
  })
}

async function waitForExit(child, timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return true
  return new Promise((resolveExit) => {
    const timer = setTimeout(() => resolveExit(false), timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveExit(true)
    })
  })
}

/** Вход по билету: страница сама обменивает #t= на cookie сеанса */
async function openWithTicket(browser, baseUrl, ticket) {
  const context = await browser.newContext({
    locale: 'ru-RU',
    viewport: { width: 1280, height: 900 },
  })
  const page = await context.newPage()
  page.setDefaultTimeout(60_000)
  await page.goto(`${baseUrl}/#t=${encodeURIComponent(ticket)}`, {
    waitUntil: 'load',
  })
  await page
    .getByRole('heading', { name: 'Обзор', level: 1 })
    .waitFor({ state: 'visible' })
  await page.locator('nav a[href="/sandboxes"]').waitFor({ state: 'visible' })
  return { context, page }
}

/** Один переход по ссылке боковой навигации; время — от клика до смены заголовка + 2 rAF */
async function measureLinkTransition(page, section) {
  const selector = `nav a[href="${section.href}"]`
  await page.evaluate(
    ({ selector: linkSelector, heading, href }) => {
      window.__perfTransition = new Promise((resolve, reject) => {
        const link = document.querySelector(linkSelector)
        if (!link) {
          reject(new Error(`нет ссылки ${linkSelector}`))
          return
        }
        link.addEventListener(
          'click',
          () => {
            const start = performance.now()
            const poll = () => {
              const h1 = document.querySelector('h1')
              if (
                location.pathname === href &&
                h1?.textContent?.trim() === heading
              ) {
                requestAnimationFrame(() =>
                  requestAnimationFrame(() =>
                    resolve(performance.now() - start),
                  ),
                )
              } else {
                requestAnimationFrame(poll)
              }
            }
            requestAnimationFrame(poll)
          },
          { once: true, capture: true },
        )
      })
    },
    { selector, heading: section.heading, href: section.href },
  )
  await page.locator(selector).click()
  return page.evaluate(() => window.__perfTransition)
}

/** Переход к панели операций (кнопка верхней строки); после замера закрываем */
async function measurePanelTransition(page) {
  await page.evaluate(() => {
    window.__perfTransition = new Promise((resolve, reject) => {
      const button = document.querySelector('[data-testid="operations-toggle"]')
      if (!button) {
        reject(new Error('нет кнопки операций'))
        return
      }
      button.addEventListener(
        'click',
        () => {
          const start = performance.now()
          const poll = () => {
            const panel = document.querySelector('aside.sbx-panel')
            const heading = panel?.querySelector('h2')
            if (
              panel?.getAttribute('data-open') === 'true' &&
              heading?.textContent?.trim() === 'Операции'
            ) {
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  resolve(performance.now() - start),
                ),
              )
            } else {
              requestAnimationFrame(poll)
            }
          }
          requestAnimationFrame(poll)
        },
        { once: true, capture: true },
      )
    })
  })
  await page.locator('[data-testid="operations-toggle"]').click()
  const duration = await page.evaluate(() => window.__perfTransition)
  await page.keyboard.press('Escape')
  await page.waitForFunction(
    () =>
      document.querySelector('aside.sbx-panel')?.getAttribute('data-open') ===
      'false',
  )
  return duration
}

async function transitionOnce(page, section) {
  return section.kind === 'panel'
    ? measurePanelTransition(page)
    : measureLinkTransition(page, section)
}

async function measureSections(page) {
  log('прогрев переходов…')
  for (const section of SECTIONS) {
    await transitionOnce(page, section)
  }
  const samples = new Map(SECTIONS.map((section) => [section.name, []]))
  for (let round = 0; round < SECTION_RUNS; round += 1) {
    for (const section of SECTIONS) {
      const duration = await transitionOnce(page, section)
      samples.get(section.name).push(duration)
    }
  }
  return SECTIONS.map((section) => {
    const measured = stats(samples.get(section.name))
    return {
      section: section.name,
      note: section.note ?? null,
      ...measured,
      withinBudget: measured.medianMs <= BUDGET_MS,
    }
  })
}

/** Размножает настоящий ответ ядра с разными именами песочниц */
function cloneSandboxes(realRows, count) {
  if (!Array.isArray(realRows) || realRows.length === 0) {
    throw new Error('пустой ответ /api/v1/sandboxes — нечего размножать')
  }
  return Array.from({ length: count }, (_, index) => {
    const source = realRows[index % realRows.length]
    const serial = String(index + 1).padStart(4, '0')
    return {
      ...source,
      name: `perf-sbx-${serial}`,
      id: `perf-sandbox-${serial}`,
    }
  })
}

async function openSettingsFresh(page, baseUrl) {
  // Полная загрузка приложения сбрасывает кеш запросов React Query
  await page.goto(`${baseUrl}/settings`, { waitUntil: 'load' })
  await page
    .getByRole('heading', { name: 'Настройки приложения', level: 1 })
    .waitFor({ state: 'visible' })
}

/** Клик по «Песочницы» из другого раздела до готовности списка; возвращает время и число строк */
async function measureListOpen(page, { count, virtualize }) {
  await page.evaluate(
    ({ expectedRows, showVirtual }) => {
      window.__perfListOpen = new Promise((resolve, reject) => {
        const link = document.querySelector('nav a[href="/sandboxes"]')
        if (!link) {
          reject(new Error('нет ссылки на песочницы'))
          return
        }
        link.addEventListener(
          'click',
          () => {
            const start = performance.now()
            const poll = () => {
              const rows = document.querySelectorAll('[data-sandbox-name]')
              const virtualContainer = document.querySelector(
                '[data-testid="sandboxes-list-virtual"]',
              )
              const ready = showVirtual
                ? virtualContainer !== null && rows.length > 0
                : rows.length === expectedRows
              if (ready) {
                resolve({
                  ms: performance.now() - start,
                  rowCount: rows.length,
                })
              } else {
                requestAnimationFrame(poll)
              }
            }
            requestAnimationFrame(poll)
          },
          { once: true, capture: true },
        )
      })
    },
    { expectedRows: count, showVirtual: virtualize },
  )
  await page.locator('nav a[href="/sandboxes"]').click()
  return page.evaluate(() => window.__perfListOpen)
}

/** Символ, который сужает список и оставляет его в том же режиме (таблица / виртуализация) */
function pickSearchChar(rows, virtualize) {
  for (const char of '0123456789') {
    const matched = rows.filter((row) =>
      row.name.toLowerCase().includes(char),
    ).length
    if (
      virtualize
        ? matched > 1000 && matched < rows.length
        : matched > 0 && matched < rows.length
    ) {
      return { char, matched }
    }
  }
  throw new Error('нет подходящего символа для замера поиска')
}

/** Ввод одного символа в пустой поиск; время от нажатия до обновлённого списка */
async function measureSearchReaction(page, { char, expectedRows, virtualize }) {
  await page.evaluate(
    ({ searchChar, rowsAfterFilter, showVirtual }) => {
      window.__perfSearch = new Promise((resolve, reject) => {
        const input = document.querySelector('input[type="search"]')
        if (!input) {
          reject(new Error('нет поля поиска'))
          return
        }
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
        let start = 0
        window.addEventListener(
          'keydown',
          () => {
            start = performance.now()
          },
          { capture: true, once: true },
        )
        const poll = () => {
          const rows = document.querySelectorAll('[data-sandbox-name]')
          const virtualContainer = document.querySelector(
            '[data-testid="sandboxes-list-virtual"]',
          )
          const ready =
            start > 0 &&
            (showVirtual
              ? virtualContainer?.getAttribute('aria-rowcount') ===
                String(rowsAfterFilter + 1)
              : rows.length === rowsAfterFilter)
          if (ready) {
            resolve(performance.now() - start)
          } else {
            requestAnimationFrame(poll)
          }
        }
        requestAnimationFrame(poll)
      })
    },
    {
      searchChar: char,
      rowsAfterFilter: expectedRows,
      showVirtual: virtualize,
    },
  )
  await page.keyboard.press(char)
  return page.evaluate(() => window.__perfSearch)
}

async function measureListScenario(page, baseUrl, rows, { count, virtualize }) {
  log(`замер списка ${count} строк (${virtualize ? 'виртуализация' : 'таблица'})…`)
  const openSamples = []
  const searchSamples = []
  let rowCount = 0
  const searchPlan = pickSearchChar(rows, virtualize)
  for (let sample = 0; sample < LIST_RUNS; sample += 1) {
    await openSettingsFresh(page, baseUrl)
    const opened = await measureListOpen(page, { count, virtualize })
    rowCount = opened.rowCount
    openSamples.push(opened.ms)
    // Даём фоновым запросам портов улечься перед замером поиска
    await page.waitForTimeout(1000)
    searchSamples.push(
      await measureSearchReaction(page, {
        char: searchPlan.char,
        expectedRows: searchPlan.matched,
        virtualize,
      }),
    )
  }
  return {
    requested: count,
    mode: virtualize ? 'virtualized' : 'table',
    rowCountInDom: rowCount,
    searchScenario: {
      char: searchPlan.char,
      matchedRows: searchPlan.matched,
    },
    clickToList: stats(openSamples),
    searchReaction: stats(searchSamples),
  }
}

function writeResults(results) {
  writeFileSync(resultsJsonPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8')
}

async function main() {
  requireStep('pnpm', ['build'], { cwd: webDir }, 'сборка интерфейса (pnpm build)')
  requireStep(
    'uv',
    ['run', '--no-project', '--python', '3.12', 'python', 'tools/sync_webui.py'],
    { cwd: repoRoot, timeoutMs: 120_000 },
    'зеркало интерфейса в пакете ядра (tools/sync_webui.py)',
  )

  const tempRoot = mkdtempSync(join(tmpdir(), 'sbx-perf-'))
  const dataDir = join(tempRoot, 'data')
  let coreChild = null
  let browser = null
  let ok = false
  try {
    log('запуск ядра в демо-режиме…')
    coreChild = spawn(
      'uv',
      [
        'run',
        'sbx-studio',
        'serve',
        '--demo',
        '--host',
        '127.0.0.1',
        '--port',
        '0',
        '--data-dir',
        dataDir,
      ],
      {
        cwd: coreDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )
    const ready = await waitForReady(coreChild)
    const baseUrl = `http://127.0.0.1:${ready.port}`
    log(`ядро готово: ${baseUrl}`)

    const playwrightUrl = pathToFileURL(
      join(webDir, 'node_modules', '@playwright', 'test', 'index.mjs'),
    ).href
    const { chromium } = await import(playwrightUrl)
    browser = await chromium.launch({ headless: true })
    const { page } = await openWithTicket(browser, baseUrl, ready.ticket)

    const machine = {
      platform: process.platform,
      os: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      node: process.version,
      browser: await browser.version(),
    }

    const sectionRows = await measureSections(page)
    const sectionPass = sectionRows.every((row) => row.withinBudget)
    log(
      `переходы: ${sectionPass ? 'все разделы в бюджете' : 'есть разделы дольше бюджета'}`,
    )

    // Один настоящий ответ ядра — основа для размножения записей
    const realRows = await page.evaluate(async () => {
      const response = await fetch('/api/v1/sandboxes', {
        credentials: 'same-origin',
      })
      if (!response.ok) {
        throw new Error(`GET /api/v1/sandboxes: ${response.status}`)
      }
      return response.json()
    })
    const rows1000 = cloneSandboxes(realRows, 1000)
    const rows1500 = cloneSandboxes(realRows, 1500)

    // Перехват списка песочниц: отвечаем подготовленными записями
    let interceptedRows = rows1000
    await page.route(/\/api\/v1\/sandboxes$/, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(interceptedRows),
      })
    })

    const list1000 = await measureListScenario(page, baseUrl, rows1000, {
      count: 1000,
      virtualize: false,
    })
    // Следующий замер начинается с полной загрузки /settings и сброса кеша
    interceptedRows = rows1500
    const list1500 = await measureListScenario(page, baseUrl, rows1500, {
      count: 1500,
      virtualize: true,
    })

    const results = {
      generatedAt: new Date().toISOString(),
      machine,
      budget: { transitionMs: BUDGET_MS, sectionRuns: SECTION_RUNS, listRuns: LIST_RUNS },
      sections: sectionRows,
      lists: { '1000': list1000, '1500': list1500 },
    }
    writeResults(results)

    console.log('\nПереходы между разделами (медиана и максимум по 5 замерам, мс):')
    console.log(
      formatTable(
        ['Раздел', 'Медиана', 'Максимум', 'Бюджет 200 мс'],
        sectionRows.map((row) => [
          row.note ? `${row.section} (${row.note})` : row.section,
          row.medianMs.toFixed(2),
          row.maxMs.toFixed(2),
          row.withinBudget ? 'да' : 'нет',
        ]),
      ),
    )
    console.log('\nСписок песочниц (медиана и максимум, мс):')
    console.log(
      formatTable(
        ['Записей', 'Режим', 'Строк в DOM', 'Клик→список', 'Реакция на поиск'],
        [
          [
            '1000',
            'таблица',
            String(list1000.rowCountInDom),
            `${list1000.clickToList.medianMs.toFixed(2)} / ${list1000.clickToList.maxMs.toFixed(2)}`,
            `${list1000.searchReaction.medianMs.toFixed(2)} / ${list1000.searchReaction.maxMs.toFixed(2)}`,
          ],
          [
            '1500',
            'виртуализация',
            String(list1500.rowCountInDom),
            `${list1500.clickToList.medianMs.toFixed(2)} / ${list1500.clickToList.maxMs.toFixed(2)}`,
            `${list1500.searchReaction.medianMs.toFixed(2)} / ${list1500.searchReaction.maxMs.toFixed(2)}`,
          ],
        ],
      ),
    )
    console.log(`\nРезультаты записаны: ${resultsJsonPath}`)
    ok = true
  } finally {
    if (browser) {
      await browser.close().catch(() => {})
    }
    if (coreChild?.pid !== undefined) {
      killTree(coreChild.pid)
      const exited = await waitForExit(coreChild)
      if (!exited) killTree(coreChild.pid)
    }
    rmSync(tempRoot, { recursive: true, force: true })
  }
  return ok
}

main()
  .then((ok) => {
    process.exit(ok ? 0 : 1)
  })
  .catch((error) => {
    log(`ошибка: ${error instanceof Error ? error.stack ?? error.message : error}`)
    process.exit(1)
  })
