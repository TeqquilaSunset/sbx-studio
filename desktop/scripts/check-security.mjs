// Проверка контрольного списка NFR-SEC-06, пункты 1–6 (04-architecture.md, 4.7).
// СТАТИЧЕСКИЙ МИНИМУМ по маркерам в исходниках и сборке desktop/out/ — это не
// доказательство поведения: политика безопасности содержимого рабочего
// интерфейса приходит от ядра заголовком и проверяется ядром (check:csp,
// тесты ядра 10.4.4). Поведенческие проверки оболочки — прогонами с подделкой
// ядра и ручной матрицей.
// Запуск: pnpm check:security (после pnpm build).
import { readFileSync, readdirSync } from 'node:fs';
import * as path from 'node:path';

const srcDir = 'src';
const outDir = 'out';

const results = [];
function check(item, name, ok, detail) {
  results.push({ item, name, ok, detail });
  const label = typeof item === 'number' ? `NFR-SEC-06 п.${item}` : String(item);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  ${name}${ok ? '' : `: ${detail}`}`);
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
function allOutJs() {
  return readdirSync(outDir).filter((name) => name.endsWith('.js'));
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

// 3. Открытие ссылок наружу перехватывается и уходит в системный браузер;
//    редиректы на чужой адрес перехватываются: loadURL молча следует
//    редиректам и наследует фрагмент #t=<билет>, will-navigate на редирект
//    не срабатывает. Маркеры во ВСЕХ файлах сборки, не только main.js.
{
  const source = read('main.ts');
  const built = allOutJs().map((name) => readOut(name)).join('\n');
  const okSource =
    /setWindowOpenHandler/.test(source) &&
    /shell\.openExternal/.test(source) &&
    /action:\s*'deny'/.test(source) &&
    /will-navigate/.test(source) &&
    /will-redirect/.test(source) &&
    /did-navigate/.test(source) &&
    /event\.preventDefault\(\)/.test(source);
  const okBuilt =
    /windowOpenHandler|setWindowOpenHandler/.test(built) &&
    /openExternal/.test(built) &&
    /will-redirect/.test(built) &&
    /did-navigate/.test(built);
  check(
    3,
    'windowOpen → deny + openExternal; will-navigate/will-redirect/did-navigate перехвачены',
    okSource && okBuilt,
    !okSource ? 'нет в src/main.ts' : 'нет в out/*.js',
  );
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

// 5. Предзагрузка не отдаёт объекты с произвольными вызовами: строковые поля
//    и ровно один типизированный метод — системный диалог папки (10.61).
//    Один канал: единственный ipcRenderer.invoke в preload и единственный
//    ipcMain.handle в main, с проверкой отправителя.
{
  const preload = read('preload.ts');
  const types = read('types.ts');
  const main = read('main.ts');
  const apiBlock = types.match(/export interface SbxDesktopApi \{([\s\S]*?)\n\}/)?.[1] ?? '';
  // Поле или метод: имя, необязательность, тип
  const members = [...apiBlock.matchAll(/^\s*(\w+)(\??)\s*(\([^)]*\))?:\s*([^;]+);/gm)].map(
    (m) => ({ name: m[1], optional: m[2] === '?', args: m[3] ?? '', type: m[4].trim() }),
  );
  const isSelectDirectory = (member) =>
    member.name === 'selectDirectory' &&
      !member.optional &&
      member.type === 'Promise<string | null>';
  const onlyAllowed =
    members.length === 4 &&
    members.every((member) => member.type === 'string' || isSelectDirectory(member));
  const singleMethod = members.filter((member) => member.args !== '').length === 1;
  const oneInvoke = countMatches(preload, /ipcRenderer\.invoke\(/g) === 1;
  // Сборка: вызов мог приехать из модуля, который импортирует preload, —
  // считаем по собранным файлам, как в пунктах 3 и 6
  const builtPreload = readOut('preload.js');
  const builtMain = readOut('main.js');
  const oneInvokeBuilt =
    countMatches(builtPreload, /\.invoke\(/g) === 1 &&
    countMatches(builtPreload, /ipcRenderer\./g) === 1 &&
    countMatches(builtPreload, /\.(send|sendSync|postMessage|exposeInMainWorld)\(/g) === 1;
  const oneHandlerBuilt =
    countMatches(builtMain, /ipcMain\.(handle|on|once|handleOnce)\(/g) === 1 &&
    countMatches(builtMain, /ipcMain\.handle\(/g) === 1;
  const oneChannel =
    countMatches(preload, /SELECT_DIRECTORY_CHANNEL/g) === 2 &&
    countMatches(read('dialog-channel.ts'), /'dialog:select-directory'/g) === 1;
  const dangerous = /ipcMain|remote|eval\(|new Function|WebContents|BrowserWindow|ipcRenderer\.(send|on|sendSync)/.test(
    preload,
  );
  const exposesOnce = countMatches(preload, /exposeInMainWorld/g) === 1;
  const oneHandler =
    countMatches(main, /ipcMain\.handle\(/g) === 1 &&
    /ipcMain\.handle\(\s*SELECT_DIRECTORY_CHANNEL/.test(main) &&
    /isDialogSenderAllowed\(/.test(main) &&
    /properties:\s*\[\s*'openDirectory'\s*,\s*'createDirectory'\s*\]/.test(main);
  const ok =
    onlyAllowed &&
    singleMethod &&
    oneInvoke &&
    oneInvokeBuilt &&
    oneChannel &&
    !dangerous &&
    exposesOnce &&
    oneHandler &&
    oneHandlerBuilt;
  check(
    5,
    'мост exposeInMainWorld: строковые поля и один метод selectDirectory; один канал invoke/handle (исходники и сборка), отправитель проверяется',
    ok,
    `члены: ${members.map((m) => `${m.name}${m.args ? '()' : ''}: ${m.type}`).join(', ') || 'не найдены'}; invoke=${oneInvoke}; invoke в сборке=${oneInvokeBuilt}; канал=${oneChannel}; обработчик=${oneHandler}; обработчик в сборке=${oneHandlerBuilt}${dangerous ? '; опасные ссылки в preload' : ''}`,
  );
}

// 6. Веб-безопасность включена; окно грузит только локальные источники
//    (петлевой интерфейс ядра и file:// каталога сборки оболочки); меню
//    приложения в собранном виде убрано (DevTools/Reload); ошибка запуска
//    ядра обрабатывается (child.on('error')) — без неё падает main.
{
  const source = read('main.ts');
  const navigation = read('navigation.ts');
  const built = allOutJs().map((name) => readOut(name)).join('\n');
  const webSecurity = /webSecurity:\s*true/.test(source);
  const urlLiterals = `${source}\n${navigation}`.match(/['"`]https?:\/\/[^'"`]*['"`]/g) ?? [];
  const loopbackOnly =
    urlLiterals.length > 0 &&
    urlLiterals.every(
      (literal) =>
        literal.includes('http://127.0.0.1') || /^['"`]https?:\/\/['"`]$/.test(literal),
    );
  const loadArgs = [...source.matchAll(/(?:loadURL|loadFile)\(([^)]*)\)/g)].map((m) => m[1]);
  const noExternalArgs =
    loadArgs.length > 0 && loadArgs.every((arg) => !/['"`]https?:\/\//.test(arg));
  // file:// разрешён только внутри каталога сборки: проверка вложенности пути
  // (path.relative) и тот же каталог сборки (__dirname) в правиле навигации main.ts
  const fileOnlyInsideBuild =
    /path\.relative\(path\.resolve\(shellDir\), path\.resolve\(page\)\)/.test(navigation) &&
    /isShellPageUrl\(url, __dirname\)/.test(source);
  const menuRemoved =
    /Menu\.setApplicationMenu\(null\)/.test(source) && /setApplicationMenu/.test(built);
  const spawnErrorHandled = /\.on\(['"]error['"]/.test(built);
  const ok = webSecurity && loopbackOnly && noExternalArgs && fileOnlyInsideBuild && menuRemoved && spawnErrorHandled;
  check(
    6,
    'webSecurity=true; адреса только 127.0.0.1 и file:// сборки; меню убрано; ошибка спавна обработана',
    ok,
    `url: ${urlLiterals.join(' | ') || 'нет'}; menu=${menuRemoved}; spawnError=${spawnErrorHandled}`,
  );
}

// Сборка выпуска: electron-builder не ослабляет настройки окна и упаковывает asar.
{
  const yml = readFileSync('electron-builder.yml', 'utf8');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const asarDisabled = /^\s*asar:\s*false\b/m.test(yml);
  const unsafeWindow =
    /(?:nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false)/.test(
      yml,
    );
  const filesBlock = yml.match(/^files:\s*\n((?:[ \t]+-.*\n)+)/m)?.[1] ?? '';
  const files = [...filesBlock.matchAll(/^[ \t]+-\s+(.+?)\s*$/gm)].map((m) => m[1]);
  const onlyOutAndPackage =
    files.length === 2 && files.includes('out/**') && files.includes('package.json');
  const noProdDeps =
    pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0;
  const extraCore =
    /extraResources:[\s\S]*?from:\s*\.\.\/dist\/core\/sbx-studio-core\b[\s\S]*?to:\s*core\b/.test(
      yml,
    );
  const perUser =
    /perMachine:\s*false\b/.test(yml) &&
    /oneClick:\s*false\b/.test(yml) &&
    /allowElevation:\s*false\b/.test(yml);
  const ok = !asarDisabled && !unsafeWindow && onlyOutAndPackage && noProdDeps && extraCore && perUser;
  check(
    'electron-builder',
    'asar включён, окно не ослаблено, files — out/** и package.json, ядро в resources/core, установщик без прав администратора',
    ok,
    `asar=false: ${asarDisabled}; окно ослаблено: ${unsafeWindow}; files: ${files.join(', ') || 'нет'}; production-зависимости: ${noProdDeps}; extraResources: ${extraCore}; per-user: ${perUser}`,
  );
}

const failed = results.filter((r) => !r.ok);
console.log(`
Итог: ${results.length - failed.length}/${results.length} проверок пройдено`);
console.log(
  'Примечание: это статический минимум по маркерам в исходниках и сборке, а не доказательство поведения;',
  'CSP рабочего интерфейса приходит от ядра заголовком и проверяется на стороне ядра (check:csp, тесты 10.4.4),',
  'поведение оболочки проверяется прогонами с подделкой ядра и ручной матрицей.',
);
process.exit(failed.length === 0 ? 0 : 1);
