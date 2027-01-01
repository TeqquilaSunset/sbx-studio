// Сквозные сценарии против настоящего ядра в демо-режиме (T-1.9.5).
//
// Скрипт: собирает интерфейс (`pnpm build`), зеркалит его в пакет ядра
// (`python tools/sync_webui.py`), запускает ядро
// (`uv run sbx-studio serve --demo --data-dir <временный> --port <порт>` —
// строка готовности `{"event":"ready", …, "port": …}`; фиксированный порт
// принимает только serve, пусковая команда `--no-browser` выбирает свободный
// сама), пишет адрес в файл и передаёт окружение в Playwright
// (`playwright test --config playwright.real.config.ts`), в конце останавливает
// ядро (`uv run sbx-studio stop`) и проверяет, что процессов не осталось.
//
// Проходы: E2E_LANG=ru и E2E_LANG=en (два ядра во временных каталогах —
// настройки одного прохода не влияют на другой). Переменные:
//   SBX_E2E_REAL_PORT   — порт ядра (по умолчанию 5190);
//   E2E_LANG            — один проход вместо обоих (ru | en);
//   SBX_E2E_SKIP_BUILD  — 1: не пересобирать интерфейс (уже собран);
//   SBX_E2E_REAL_GREP   — выполнить только сценарии по фильтру (playwright
//                         --grep), на время правки; конвейер идёт без него.
//
// Запуск из web/: `pnpm e2e:real`.

import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = join(webDir, '..')
const coreDir = join(repoRoot, 'core')
const isWin = process.platform === 'win32'

const port = Number(process.env.SBX_E2E_REAL_PORT ?? 5190)
const languages = ['ru', 'en'].includes(process.env.E2E_LANG)
  ? [process.env.E2E_LANG]
  : ['ru', 'en']
const tempBase = join(tmpdir(), 'sbxlab-int', 'checks-entry', 'e2e-real')

const CORE_START_TIMEOUT_MS = 180_000
const STOP_TIMEOUT_MS = 30_000
const LEFTOVER_TIMEOUT_MS = 15_000
// Строк вывода ядра в сообщении о неудачном запуске
const CORE_TAIL_LINES = 60

function log(message) {
  console.log(`[e2e-real] ${message}`)
}

function fail(message) {
  console.error(`[e2e-real] ${message}`)
  process.exitCode = 1
}

/** Команда без оболочки; на Windows pnpm.cmd и npx.cmd идут через cmd /c */
function run(command, args, options = {}) {
  const argv =
    isWin && /^(pnpm|npx)$/.test(command)
      ? ['cmd', '/c', command, ...args]
      : [command, ...args]
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    timeout: options.timeoutMs,
    encoding: 'utf8',
    windowsHide: true,
  })
  return result
}

function commandExit(command, args, options, label) {
  const result = run(command, args, options)
  if (result.error !== undefined || result.status !== 0) {
    const detail =
      result.error !== undefined ? String(result.error) : `код ${result.status}`
    if (options.capture) {
      console.error(result.stdout?.slice(-2000))
      console.error(result.stderr?.slice(-2000))
    }
    fail(`${label}: не удалось (${detail})`)
    return false
  }
  return true
}

function checkPortFree(portToCheck) {
  const result = run(
    'uv',
    [
      'run',
      '--no-project',
      '--python',
      '3.12',
      'python',
      '-c',
      `
import socket, sys
probe = socket.socket()
probe.settimeout(0.3)
sys.exit(0 if probe.connect_ex(("127.0.0.1", ${portToCheck})) != 0 else 1)
`,
    ],
    { cwd: coreDir, capture: true, timeoutMs: 60_000 },
  )
  if (result.status !== 0) {
    fail(
      `порт ${portToCheck} занят — освободите его или задайте SBX_E2E_REAL_PORT`,
    )
    return false
  }
  return true
}

/** Ждёт строку готовности serve: {"event":"ready", …, "port": …} (10.3.2) */
function waitForReady(child, onLine) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    // Хвост вывода ядра: причина тихого выхода иначе видна только при
    // SBX_E2E_VERBOSE, а в конвейере stderr проглатывается
    const tail = []
    const feed = (chunk, isStdout) => {
      const text = chunk.toString()
      onLine?.(text)
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue
        tail.push(line)
        if (tail.length > CORE_TAIL_LINES) tail.shift()
      }
      if (!isStdout) return
      buffer += text
      let index = buffer.indexOf('\n')
      while (index !== -1) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line.startsWith('{') && line.includes('"ready"')) {
          clearTimeout(timer)
          try {
            const payload = JSON.parse(line)
            if (payload.event === 'ready' && typeof payload.port === 'number') {
              resolve(payload)
            } else {
              reject(new Error('строка готовности без порта'))
            }
          } catch (error) {
            reject(new Error(`строка готовности не разобралась: ${error}`))
          }
          return
        }
        index = buffer.indexOf('\n')
      }
    }
    const timer = setTimeout(() => {
      reject(new Error('строка готовности не пришла за отведённое время'))
    }, CORE_START_TIMEOUT_MS)
    child.stdout?.on('data', (chunk) => feed(chunk, true))
    child.stderr?.on('data', (chunk) => feed(chunk, false))
    child.on('exit', (code) => {
      clearTimeout(timer)
      const output = tail.length > 0 ? `\n${tail.join('\n')}` : ''
      reject(new Error(`пусковая команда завершилась с кодом ${code}${output}`))
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function readBootstrap(dataDir) {
  const tokenPath = join(dataDir, 'run', 'bootstrap.token')
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(tokenPath)) {
      const token = readFileSync(tokenPath, 'utf8').trim()
      if (token.length > 0) return token
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }
  throw new Error(`пропуск запуска не появился: ${tokenPath}`)
}

/** Остались ли процессы с каталогом данных в командной строке */
function leftoverProcesses(dataDir) {
  if (isWin) {
    // Сам запрос исключается по PID: его командная строка содержит dataDir
    const script = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -ne $null -and $_.CommandLine -match [regex]::Escape('${dataDir.replaceAll("'", "''")}') } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`
    const result = spawnSync('powershell', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: LEFTOVER_TIMEOUT_MS,
    })
    if (result.error !== undefined)
      return [`powershell failed: ${result.error}`]
    return result.stdout
      .trim()
      .split('\n')
      .filter((line) => line.trim() !== '')
  }
  const result = spawnSync('pgrep', ['-f', dataDir], {
    encoding: 'utf8',
    timeout: LEFTOVER_TIMEOUT_MS,
  })
  if (result.status === 0) {
    return result.stdout
      .trim()
      .split('\n')
      .filter((line) => line.trim() !== '')
  }
  return []
}

function killTree(pid) {
  if (isWin) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
    })
  } else {
    spawnSync('kill', ['-9', pid])
  }
}

async function runPass(language, mode) {
  const modeLabel = mode === 'employee' ? 'режим сотрудника' : 'полный режим'
  log(`=== проход ${language}, ${modeLabel} ===`)
  mkdirSync(tempBase, { recursive: true })
  const runDir = mkdtempSync(join(tempBase, `${language}-${mode}-`))
  const dataDir = join(runDir, 'data')
  const libDir = join(runDir, 'lib')
  mkdirSync(libDir, { recursive: true })
  mkdirSync(dataDir, { recursive: true })
  // Полный проход — существующая установка: режим сотрудника выключен в
  // settings.json. Проход режима сотрудника — чистый каталог без settings.json:
  // ядро включает режим сотрудника само (T-3.14.1).
  if (mode === 'full') {
    writeFileSync(
      join(dataDir, 'settings.json'),
      `${JSON.stringify({ version: 1, simpleInterface: false }, null, 2)}
`,
    )
  }
  const addressFile = join(runDir, 'address.json')
  let ok = true

  // Ядро: `serve` работает на переднем плане и печатает строку готовности
  // {"event":"ready", …, "port": …, "ticket": …} (10.3.2); пропуск запуска
  // ядро создаёт и пишет в run/bootstrap.token (10.3.3). Фиксированный порт —
  // только у serve: пусковая команда `sbx-studio --no-browser` порт не принимает.
  const child = spawn(
    'uv',
    [
      'run',
      'sbx-studio',
      'serve',
      '--demo',
      '--data-dir',
      dataDir,
      '--port',
      String(port),
    ],
    { cwd: coreDir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  )
  let ready
  try {
    ready = await waitForReady(child, (line) => {
      if (process.env.SBX_E2E_VERBOSE) process.stdout.write(`[core] ${line}`)
    })
  } catch (error) {
    fail(`ядро не запустилось: ${error.message}`)
    if (child.pid !== undefined) killTree(child.pid)
    return false
  }
  const baseUrl = `http://127.0.0.1:${ready.port}`
  log(`ядро готово: порт ${ready.port}, адрес в ${addressFile}`)
  writeFileSync(
    addressFile,
    JSON.stringify({ url: baseUrl, port: ready.port, dataDir }, null, 2),
  )

  const bootstrap = readBootstrap(dataDir)
  const testEnv = {
    ...process.env,
    E2E_LANG: language,
    SBX_E2E_BASE_URL: baseUrl,
    SBX_E2E_BOOTSTRAP: bootstrap,
    SBX_E2E_DATA_DIR: dataDir,
    SBX_E2E_LIB_DIR: libDir,
    SBX_E2E_STORAGE_STATE: join(runDir, 'storage.json'),
    SBX_E2E_ADDRESS_FILE: addressFile,
    SBX_E2E_MODE: mode,
  }

  try {
    // Фильтр сценариев — только на время правки полного прохода
    const grep = mode === 'full' ? process.env.SBX_E2E_REAL_GREP : undefined
    if (grep) {
      console.warn(
        `[e2e-real] ВНИМАНИЕ: задан SBX_E2E_REAL_GREP — пройдут только подходящие сценарии, это не полный прогон: ${grep}`,
      )
    }
    const config =
      mode === 'employee'
        ? 'playwright.employee.config.ts'
        : 'playwright.real.config.ts'
    const playwright = run(
      'pnpm',
      [
        'exec',
        'playwright',
        'test',
        '--config',
        config,
        ...(grep ? ['--grep', grep] : []),
      ],
      { cwd: webDir, env: testEnv },
    )
    if (playwright.status !== 0 || playwright.error !== undefined) {
      fail(`playwright (${language}, ${mode}): код ${playwright.status}`)
      ok = false
    } else {
      log(`playwright (${language}, ${mode}): зелёный`)
    }
  } finally {
    // Остановка ядра и проверка, что процессов не осталось (10.3.4)
    const started = Date.now()
    const stop = run(
      'uv',
      ['run', 'sbx-studio', 'stop', '--data-dir', dataDir],
      { cwd: coreDir, capture: true, timeoutMs: STOP_TIMEOUT_MS },
    )
    const stopSeconds = (Date.now() - started) / 1000
    const stopped =
      stop.status === 0 && (stop.stdout ?? '').includes('"stopped":true')
    log(`stop: ${stopSeconds.toFixed(1)} с, stopped=${stopped}`)

    // Процесс serve (uv) завершается вместе с ядром; иначе — дерево принудительно
    if (child.pid !== undefined) {
      const exited = await new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve(true)
          return
        }
        const timer = setTimeout(() => resolve(false), 10_000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve(true)
        })
      })
      if (!exited) {
        fail(`процесс serve (pid ${child.pid}) не завершился после stop`)
        killTree(child.pid)
        ok = false
      }
    }

    let leftovers = []
    for (let attempt = 0; attempt < 10; attempt += 1) {
      leftovers = leftoverProcesses(dataDir)
      if (leftovers.length === 0) break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
    }
    if (leftovers.length > 0) {
      fail(`остались процессы с ${dataDir}: ${leftovers.join('; ')}`)
      for (const line of leftovers) killTree(Number.parseInt(line, 10))
      ok = false
    } else {
      log('процессов не осталось')
    }
  }

  if (process.env.SBX_E2E_KEEP) {
    log(`каталог прохода сохранён: ${runDir}`)
  } else {
    rmSync(runDir, { recursive: true, force: true })
  }
  return ok
}

// --- основной ход ------------------------------------------------------------

if (!checkPortFree(port)) {
  process.exit(process.exitCode ?? 1)
}

if (process.env.SBX_E2E_SKIP_BUILD !== '1') {
  log('сборка интерфейса (pnpm build)…')
  if (
    !commandExit(
      'pnpm',
      ['build'],
      { cwd: webDir, timeoutMs: 600_000 },
      'pnpm build',
    )
  ) {
    process.exit(process.exitCode ?? 1)
  }
  log('зеркало интерфейса в пакете ядра (tools/sync_webui.py)…')
  if (
    !commandExit(
      'uv',
      [
        'run',
        '--no-project',
        '--python',
        '3.12',
        'python',
        'tools/sync_webui.py',
      ],
      { cwd: repoRoot, timeoutMs: 120_000 },
      'sync_webui',
    )
  ) {
    process.exit(process.exitCode ?? 1)
  }
} else {
  log('сборка пропущена (SBX_E2E_SKIP_BUILD=1)')
}

let allOk = true
for (const language of languages) {
  for (const mode of ['full', 'employee']) {
    const passOk = await runPass(language, mode)
    allOk = allOk && passOk
  }
}

log(allOk ? 'итог: все проходы зелёные' : 'итог: есть падения')
process.exit(allOk ? 0 : 1)
