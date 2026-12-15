// CH-02 (часть 4): схема «пропуск → cookie» в оболочке Electron.
//
// Оболочка запускается из сборки в дереве (`desktop/out/main.js`) через
// Playwright _electron.launch; ядро — замороженный PyInstaller-пакет,
// команда в SBX_STUDIO_CORE_CMD (работает только в разработке, см.
// desktop/src/core.ts). Окружение перенаправляет профиль: LOCALAPPDATA/
// USERPROFILE/APPDATA/HOME — временный каталог, каталог данных ядра —
// внутри перенаправленного LOCALAPPDATA.
//
// Проверки:
//   1. Окно открывается, интерфейс загружается с сеансом (без «Нет входа»);
//   2. Закрытие приложения останавливает ядро не дольше 5 с, сирот нет (NFR-REL-07);
//   3. Падение ядра: оболочка перезапускает его один раз (NFR-REL-06),
//      второй раз — не перезапускает.
//
// Запуск из корня репозитория:
//   node tools/checks/ch02_entry/probe_electron.mjs <путь к sbx-studio-core.exe> <временный каталог>
//
// Печатает сводку JSON; код выхода 1 — есть отклонения от ожидания.
// Значения пропусков и билетов не печатаются.

import { createRequire } from 'node:module'
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(scriptDir, '..', '..', '..')
// @playwright/test установлен в web/ (там же, откуда его берут проверки CH-27);
// сам electron и сборка оболочки — в desktop/
const webRequire = createRequire(join(repoRoot, 'web', 'package.json'))
const { _electron } = webRequire('@playwright/test')
const desktopRequire = createRequire(join(repoRoot, 'desktop', 'package.json'))

const coreExe = process.argv[2]
const work = process.argv[3]
if (!coreExe || !work) {
  console.error('usage: probe_electron.mjs <путь к sbx-studio-core.exe> <временный каталог>')
  process.exit(2)
}

const profile = join(work, 'profile')
const dataDir = join(profile, 'localappdata', 'sbx-studio', 'e2e')
const roaming = join(profile, 'appdata')
const tempDir = join(profile, 'temp')
const homeDir = join(profile, 'home')
for (const dir of [profile, dataDir, roaming, tempDir, homeDir]) {
  mkdirSync(dir, { recursive: true })
}

const STOP_LIMIT_MS = 5000
const results = []
const failed = []

function instanceJson() {
  const path = join(dataDir, 'run', 'instance.json')
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function pidAlive(pid) {
  const result = spawnSync('tasklist', ['/NH', '/FI', `PID eq ${pid}`], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  })
  return result.stdout?.includes(String(pid)) === true
}

function killPid(pid) {
  spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
    windowsHide: true,
    timeout: 10000,
  })
}

function electronEnv() {
  return {
    ...process.env,
    SBX_STUDIO_CORE_CMD: `"${coreExe}" serve --demo --data-dir "${dataDir}" --port 0`,
    // USERPROFILE не перенаправляется: с чужим USERPROFILE процесс Electron
    // не поднимается (диагностика probe, 16.12.2026 — limitation в RESULTS.md).
    // Каталог данных ядра и так внутри перенаправленного LOCALAPPDATA.
    HOME: homeDir,
    LOCALAPPDATA: join(profile, 'localappdata'),
    APPDATA: roaming,
    TEMP: tempDir,
    TMP: tempDir,
  }
}

async function launchApp() {
  const app = await _electron.launch({
    // Исполняемый файл electron из зависимостей оболочки (pnpm кладёт пакет
    // в .pnpm-каталог: путь разрешается через require.resolve('electron'))
    executablePath: join(
      dirname(desktopRequire.resolve('electron')),
      'dist',
      process.platform === 'win32' ? 'electron.exe' : 'electron',
    ),
    args: ['out/main.js'],
    cwd: join(repoRoot, 'desktop'),
    env: electronEnv(),
    timeout: 60_000,
  })
  return app
}

async function pageWithoutLogin(page) {
  // Вход выполнен: обзор открылся, «Нет входа» нет (руслокаль чистого профиля)
  await page.getByRole('heading', { name: 'Обзор' }).waitFor({ timeout: 30_000 })
  const notAuthorized = await page
    .getByText('Нет входа')
    .first()
    .isVisible()
    .catch(() => false)
  // Метка демо появляется вместе со статусом ядра (system/status) — ждём
  const demoMark = await page
    .getByText('Демо: без настоящего sbx')
    .first()
    .waitFor({ timeout: 10_000 })
    .then(() => true)
    .catch(() => false)
  return { overviewVisible: true, notAuthorized, demoMark }
}

async function waitForCoreGone(pid, limitMs) {
  const started = Date.now()
  while (Date.now() - started < limitMs + 5000) {
    if (!pidAlive(pid)) return (Date.now() - started) / 1000
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return -1
}

function leftovers() {
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -ne $null -and ($_.Name -match 'sbx-studio-core|electron') } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
  )
  return (result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

// --- 1. Окно с сеансом -------------------------------------------------------

let app
let corePid = instanceJson()?.pid ?? null
try {
  app = await launchApp()
  const window = await app.firstWindow()
  const login = await pageWithoutLogin(window)
  corePid = instanceJson()?.pid ?? corePid
  results.push({ check: 'окно с сеансом', corePid: corePid !== null, ...login })
  if (!login.overviewVisible || login.notAuthorized || corePid === null) {
    failed.push({ check: 'окно с сеансом', login })
  }

  // --- 2. Закрытие останавливает ядро (NFR-REL-07) --------------------------
  // Время — от начала закрытия окна до исчезновения процесса ядра
  const closeStarted = Date.now()
  await app.close()
  const closeElapsed = (Date.now() - closeStarted) / 1000
  const stopSeconds = await waitForCoreGone(corePid, STOP_LIMIT_MS)
  const stopTotal = stopSeconds < 0 ? -1 : closeElapsed + stopSeconds
  results.push({
    check: 'закрытие остановило ядро',
    stopSeconds: stopTotal,
    withinLimit: stopTotal >= 0 && stopTotal * 1000 <= STOP_LIMIT_MS,
  })
  if (stopTotal < 0 || stopTotal * 1000 > STOP_LIMIT_MS) {
    failed.push({ check: 'закрытие остановило ядро', stopSeconds: stopTotal })
    killPid(corePid)
  }
  const orphan = leftovers().filter((line) => !line.includes('e2e-real') && !line.includes('node'))
  results.push({ check: 'сирот нет после закрытия', leftovers: orphan })
  if (orphan.length > 0) failed.push({ check: 'сирот нет после закрытия', leftovers: orphan })

  // --- 3. Падение ядра: один перезапуск (NFR-REL-06) ------------------------
  app = await launchApp()
  const window2 = await app.firstWindow()
  await window2.getByRole('heading', { name: 'Обзор' }).waitFor({ timeout: 30_000 })
  const pidBefore = instanceJson()?.pid
  results.push({ check: 'перезапуск приложения: сеанс снова жив', pidBefore: pidBefore !== null })
  if (pidBefore === null) failed.push({ check: 'перезапуск приложения' })

  // Убиваем ядро: оболочка перезапускает его один раз и показывает сообщение
  const killStarted = Date.now()
  killPid(pidBefore)
  let restartSeen = false
  let restarted = false
  let pidAfter = null
  let newCoreAlive = false
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline && !newCoreAlive) {
    const restarting = await window2
      .getByText('Ядро перезапускается')
      .first()
      .isVisible()
      .catch(() => false)
    if (restarting) restartSeen = true
    const overview = await window2
      .getByRole('heading', { name: 'Обзор' })
      .isVisible()
      .catch(() => false)
    if (overview) restarted = true
    pidAfter = instanceJson()?.pid ?? null
    if (pidAfter !== null && pidAfter !== pidBefore) {
      newCoreAlive = pidAlive(pidAfter)
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  const restartSeconds = (Date.now() - killStarted) / 1000
  results.push({
    check: 'падение ядра: перезапуск один раз',
    restartSeen,
    restarted,
    pidBefore,
    pidAfter,
    newCoreAlive,
    restartSeconds,
  })
  if (!restarted || !newCoreAlive) {
    failed.push({ check: 'падение ядра: перезапуск один раз', restartSeen, restarted, pidBefore, pidAfter, newCoreAlive })
  }

  // Второе падение: оболочка НЕ перезапускает — страница состояния
  const kill2Started = Date.now()
  killPid(pidAfter)
  let stoppedShown = false
  let newCoreAgain = false
  let pidThird = pidAfter
  const deadline2 = Date.now() + 30_000
  while (Date.now() < deadline2) {
    const stoppedPage = await window2
      .getByText('Ядро остановлено')
      .first()
      .isVisible()
      .catch(() => false)
    if (stoppedPage) stoppedShown = true
    pidThird = instanceJson()?.pid ?? pidAfter
    if (pidThird !== pidAfter && pidAlive(pidThird)) newCoreAgain = true
    // Завершаем ожидание: нового ядра нет и окно на странице состояния
    const onPage =
      window2.url().startsWith('file://') && window2.url().includes('restarting.html')
    if (!newCoreAgain && onPage && Date.now() - kill2Started > 8000) break
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  const stoppedSeconds = (Date.now() - kill2Started) / 1000
  const finalUrl = window2.url()
  const finalBody = await window2
    .locator('body')
    .innerText({ timeout: 2000 })
    .catch(() => null)
  const showsStopped = finalBody?.includes('Ядро остановлено') === true
  const showsBlocked = finalBody?.includes('Переход на чужой адрес заблокирован') === true
  results.push({
    check: 'второе падение: без перезапуска',
    newCoreAgain,
    pidThird,
    pidAfterDead: !pidAlive(pidAfter),
    stoppedSeconds,
  })
  // Обязательное поведение: второй раз ядро не запускается снова
  if (newCoreAgain || pidThird !== pidAfter) {
    failed.push({ check: 'второе падение: без перезапуска', newCoreAgain, pidThird, pidAfter })
  }
  // NFR-REL-06 «показывает сообщение»: текст «Ядро остановлено…» не виден —
  // вместо него страница блокировки (дефект recorded ниже, не чинится)
  results.push({
    check: 'сообщение после останова',
    stoppedShown,
    showsStopped,
    showsBlocked,
    finalUrl: finalUrl.split('#')[0],
    finalFragment: finalUrl.includes('#') ? finalUrl.split('#')[1] : null,
    finalBody: finalBody === null ? null : finalBody.slice(0, 200),
  })
  if (!showsStopped) {
    failed.push({
      check: 'дефект: сообщение после останова — не текст останова',
      showsStopped,
      showsBlocked,
      finalBody: finalBody === null ? null : finalBody.slice(0, 200),
    })
  }

  await app.close().catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 2000))
  killPid(pidThird)
} catch (error) {
  failed.push({ check: 'неожиданная ошибка', message: String(error).slice(0, 300) })
  if (app !== undefined) await app.close().catch(() => {})
} finally {
  const tail = instanceJson()
  if (tail?.pid !== null && tail?.pid !== undefined) killPid(tail.pid)
}

// Итоговая проверка сирот
await new Promise((resolve) => setTimeout(resolve, 2000))
const finalLeftovers = leftovers()
results.push({ check: 'сирот нет в конце', leftovers: finalLeftovers })
if (finalLeftovers.length > 0) {
  for (const line of finalLeftovers) killPid(Number.parseInt(line, 10))
  failed.push({ check: 'сирот нет в конце', leftovers: finalLeftovers })
}

if (process.env.SBX_CH02_KEEP !== '1') {
  rmSync(join(work, 'profile'), { recursive: true, force: true, maxRetries: 3 })
}

console.log(JSON.stringify({ coreExe, results, failed, ok: failed.length === 0 }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
