// Проверка контрольного списка NFR-SEC-06, пункты 1–6 (04-architecture.md, 4.7).
// Статически проверяет исходники и результат сборки desktop/out/.
// Запуск: pnpm check:security (после pnpm build).
import { readFileSync, readdirSync } from 'node:fs';
import * as path from 'node:path';

const srcDir = 'src';
const outDir = 'out';

const results = [];
function check(item, name, ok, detail) {
  results.push({ item, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  NFR-SEC-06 п.${item}  ${name}${ok ? '' : `: ${detail}`}`);
}

function read(file) {
  return readFileSync(path.join(srcDir, file), 'utf8');
}
function readOut(file) {
  return readFileSync(path.join(outDir, file), 'utf8');
}
function countMatches(text, pattern) {
  return (text.match(pattern) ?? []).length;
}

// 1. Изолированный контекст включён, интеграция Node выключена, песочница включена.
{
  const source = read('main.ts');
  const built = readOut('main.js');
  const okSource =
    /contextIsolation:\s*true/.test(source) &&
    /nodeIntegration:\s*false/.test(source) &&
    /sandbox:\s*true/.test(source);
  const okBuilt =
    /contextIsolation:\s*!0|contextIsolation:\s*true/.test(built) &&
    /nodeIntegration:\s*!1|nodeIntegration:\s*false/.test(built) &&
    /sandbox:\s*!0|sandbox:\s*true/.test(built);
  check(
    1,
    'contextIsolation=true, nodeIntegration=false, sandbox=true',
    okSource && okBuilt,
    !okSource ? 'нет в src/main.ts' : 'нет в out/main.js',
  );
}

// 2. Политика безопасности содержимого задана; инлайн-скрипты запрещены.
{
  const htmlFiles = readdirSync(outDir).filter((name) => name.endsWith('.html'));
  let cspOk = htmlFiles.length > 0;
  let inlineOk = true;
  let detail = '';
  for (const name of htmlFiles) {
    const text = readOut(name);
    if (!/http-equiv="Content-Security-Policy"[^>]*content="[^"]*default-src 'self'/.test(text)) {
      cspOk = false;
      detail += `${name}: нет CSP; `;
    }
    // <script> только с src, без обработчиков on* и без srcdoc.
    const bareScripts = countMatches(text, /<script(?![^>]*\bsrc=)[^>]*>/gi);
    const handlers = countMatches(text, /\son[a-z]+\s*=\s*["']/gi);
    if (bareScripts > 0 || handlers > 0) {
      inlineOk = false;
      detail += `${name}: инлайн-скрипты (${bareScripts}) или обработчики (${handlers}); `;
    }
  }
  check(2, 'CSP в HTML; без инлайн-скриптов', cspOk && inlineOk, detail || 'страницы: ' + htmlFiles.join(', '));
}

// 3. Открытие ссылок наружу перехватывается и уходит в системный браузер.
{
  const source = read('main.ts');
  const ok =
    /setWindowOpenHandler/.test(source) &&
    /shell\.openExternal/.test(source) &&
    /action:\s*'deny'/.test(source) &&
    /will-navigate/.test(source) &&
    /event\.preventDefault\(\)/.test(source);
  check(3, 'windowOpen → deny + openExternal; will-navigate перехвачен', ok, 'нет в src/main.ts');
}

// 4. Запросы разрешений отклоняются.
{
  const source = read('main.ts');
  const ok =
    /setPermissionRequestHandler\(/.test(source) &&
    /callback\(false\)/.test(source) &&
    /setPermissionCheckHandler\(/.test(source) &&
    /\(\)\s*=>\s*false/.test(source);
  check(4, 'setPermissionRequestHandler/CheckHandler отклоняют', ok, 'нет в src/main.ts');
}

// 5. Предзагрузка не отдаёт объекты с произвольными вызовами.
{
  const preload = read('preload.ts');
  const types = read('types.ts');
  const apiBlock = types.match(/export interface SbxDesktopApi \{([\s\S]*?)\}/)?.[1] ?? '';
  const fieldTypes = [...apiBlock.matchAll(/^\s*\w+:\s*([^;]+);/gm)].map((m) => m[1].trim());
  const onlyStrings = fieldTypes.length > 0 && fieldTypes.every((t) => t === 'string');
  const dangerous =
    /ipcRenderer|ipcMain|remote|eval\(|new Function|WebContents|BrowserWindow/.test(preload);
  const exposesOnce = countMatches(preload, /exposeInMainWorld/g) === 1;
  const ok = onlyStrings && !dangerous && exposesOnce;
  check(
    5,
    'мост exposeInMainWorld: только строковые поля, без ipcRenderer и вызовов',
    ok,
    `поля: ${fieldTypes.join(', ') || 'не найдены'}${dangerous ? '; опасные ссылки в preload' : ''}`,
  );
}

// 6. Веб-безопасность включена; окно грузит только локальные источники
//    (петлевой интерфейс ядра и file:// страниц оболочки).
{
  const source = read('main.ts');
  const webSecurity = /webSecurity:\s*true/.test(source);
  // Строковые адреса http(s) в main — либо петлевой интерфейс ядра, либо
  // префиксы схемы для распознавания внешних ссылок (isExternalUrl).
  const urlLiterals = source.match(/['"`]https?:\/\/[^'"`]*['"`]/g) ?? [];
  const loopbackOnly =
    urlLiterals.length > 0 &&
    urlLiterals.every(
      (literal) =>
        literal.includes('http://127.0.0.1') || /^['"`]https?:\/\/['"`]$/.test(literal),
    );
  // loadURL/loadFile не получают готовых внешних адресов — только helpers ядра и file://.
  const loadArgs = [...source.matchAll(/(?:loadURL|loadFile)\(([^)]*)\)/g)].map((m) => m[1]);
  const noExternalArgs =
    loadArgs.length > 0 && loadArgs.every((arg) => !/['"`]https?:\/\//.test(arg));
  const ok = webSecurity && loopbackOnly && noExternalArgs;
  check(
    6,
    'webSecurity=true; адреса только 127.0.0.1 и file://',
    ok,
    `url literals: ${urlLiterals.join(' | ') || 'нет'}; load args: ${loadArgs.join(' | ') || 'нет'}`,
  );
}

const failed = results.filter((r) => !r.ok);
console.log(`\nИтог: ${results.length - failed.length}/${results.length} проверок пройдено`);
process.exit(failed.length === 0 ? 0 : 1);
