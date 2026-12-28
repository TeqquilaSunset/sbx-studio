#!/usr/bin/env bash
# Прогон UX-аудита на текущем исходнике: демо-режим (настоящее ядро, записи sbx)
# и режим-заглушка (поддельное ядро). В репозитории ничего не меняет: всё
# пишется в tmp/ux-audit/. В конце останавливает ядро и dev-сервер.
#   bash tools/ux-audit/run.sh                 # оба режима, около 10 минут
#   bash tools/ux-audit/run.sh --skip-demo     # только режим-заглушка
#   bash tools/ux-audit/run.sh --measure-only  # только замеры, оба режима, около 4 минут
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$ROOT/tmp/ux-audit"
S="$ROOT/tools/ux-audit/scripts"
OUTW="$(cygpath -m "$OUT")"
MODE_ARG="${1:-}"
CORE_PORT=5398
DEMO_PORT=5397
MOCK_PORT=5399

log() { echo "[$(date +%H:%M:%S)] $*"; }
port_pid() { netstat -ano | grep LISTENING | grep ":$1 " | awk '{print $NF}' | head -1; }
# Живой dev-сервер этого дерева по замку Vite (web/node_modules/.vite/lock):
# печатает «PID, адрес», если запись замка указывает на работающий процесс
vite_lock() {
  ( cd "$ROOT/web" && node -e '
    const fs = require("fs"), path = require("path");
    const dir = path.join("node_modules", ".vite", "lock");
    let files = [];
    try { files = fs.readdirSync(dir); } catch { process.exit(0); }
    const root = fs.realpathSync(process.cwd()).toLowerCase();
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
        if (record.command !== "dev" || typeof record.pid !== "number") continue;
        if (fs.realpathSync(record.root).toLowerCase() !== root) continue;
        try { process.kill(record.pid, 0); } catch { continue; }
        const url = record.urls?.local?.[0] ?? record.urls?.network?.[0] ?? "";
        console.log(`${record.pid}${url ? `, ${url}` : ""}`);
        process.exit(0);
      } catch {}
    }
  ' )
}
# Останавливает только то, что запустил этот сценарий, — по порту
kill_port() {
  local pid
  pid="$(port_pid "$1")"
  if [ -n "$pid" ]; then taskkill //PID "$pid" //T //F >/dev/null 2>&1; sleep 2; fi
}
run() { log "$*"; "$@" || log "шаг завершился с кодом $?"; }

for port in $CORE_PORT $DEMO_PORT $MOCK_PORT; do
  if [ -n "$(port_pid "$port")" ]; then
    log "порт $port занят — в этом дереве уже запущен dev-сервер или порт занят другим процессом"
    exit 1
  fi
done
holder="$(vite_lock)"
if [ -n "$holder" ]; then
  log "в этом дереве уже запущен dev-сервер (PID $holder) — остановите его перед прогоном"
  exit 1
fi
mkdir -p "$OUT/demo" "$OUT/mock" "$OUT/data"
rm -f "$OUT/demo/storage.json" "$OUT/core.log"

start_vite() {
  local name="$1" port="$2" logfile="$3"; shift 3
  local holder pid
  holder="$(port_pid "$port")"
  if [ -n "$holder" ]; then
    log "порт $port занят (PID $holder) — в этом дереве уже запущен dev-сервер или порт занят другим процессом"
    exit 1
  fi
  holder="$(vite_lock)"
  if [ -n "$holder" ]; then
    log "в этом дереве уже запущен dev-сервер (PID $holder) — остановите его перед прогоном"
    exit 1
  fi
  ( cd "$ROOT/web" && exec env "$@" pnpm dev ) > "$logfile" 2>&1 &
  pid=$!
  # Ждём порт не дольше 20 с; замок Vite или занятый порт в выводе — остановка сразу
  for _ in $(seq 1 40); do
    if [ -n "$(port_pid "$port")" ]; then sleep 3; return 0; fi
    if grep -qiE "Found another Vite|is already in use|EADDRINUSE" "$logfile" 2>/dev/null; then
      log "dev-сервер не запустился: в этом дереве уже запущен dev-сервер или порт $port занят (см. $logfile)"
      tail -4 "$logfile" | sed 's/^/    /'
      kill_port "$port"
      exit 1
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      log "dev-сервер не запустился (см. $logfile):"
      tail -4 "$logfile" | sed 's/^/    /'
      exit 1
    fi
    sleep 0.5
  done
  log "dev-сервер не открыл порт $port за 20 с (см. $logfile):"
  tail -4 "$logfile" | sed 's/^/    /'
  kill_port "$port"
  exit 1
}
start_demo_vite() {
  start_vite demo "$DEMO_PORT" "$OUT/vite-demo.log" SBX_WEB_DEV_PORT="$DEMO_PORT" SBX_STUDIO_CORE_URL="http://127.0.0.1:$CORE_PORT"
}
start_mock_vite() {
  start_vite mock "$MOCK_PORT" "$OUT/vite-mock.log" SBX_WEB_DEV_PORT="$MOCK_PORT" VITE_API_MODE=mock
}

if [ "$MODE_ARG" != "--skip-demo" ]; then
  ( cd "$ROOT/core" && exec uv run sbx-studio serve --demo --data-dir "$OUTW/data" --port $CORE_PORT --dev-origin "http://127.0.0.1:$DEMO_PORT" ) > "$OUT/core.log" 2>&1 &
  for _ in $(seq 1 120); do grep -q '"event":"ready"' "$OUT/core.log" 2>/dev/null && break; sleep 1; done
  if ! grep -q '"event":"ready"' "$OUT/core.log"; then log "ядро не запустилось:"; tail -5 "$OUT/core.log"; exit 1; fi
  export AUDIT_MODE=demo
  start_demo_vite
  if [ "$MODE_ARG" != "--measure-only" ]; then
    run node "$S/crawl.mjs" all
    node "$S/repeats.mjs" screens > "$OUT/demo/repeats-screens.txt" 2>&1
    node "$S/repeats.mjs" exact > "$OUT/demo/repeats-exact.txt" 2>&1
    node "$S/repeats.mjs" inside > "$OUT/demo/repeats-inside.txt" 2>&1
  fi
  log "замеры, демо-режим"
  node "$S/measure.mjs" 1280x800,1536x864 > "$OUT/demo/measure.txt" 2>&1 || log "замеры (демо) не удались"
  kill_port "$DEMO_PORT"
fi

export AUDIT_MODE=mock
start_mock_vite
if [ "$MODE_ARG" != "--measure-only" ]; then
  run node "$S/crawl.mjs" all
  run node "$S/simple-mode.mjs"
  node "$S/repeats.mjs" screens > "$OUT/mock/repeats-screens.txt" 2>&1
  node "$S/repeats.mjs" inside > "$OUT/mock/repeats-inside.txt" 2>&1
fi
log "замеры, режим-заглушка"
node "$S/measure.mjs" 1280x800 > "$OUT/mock/measure.txt" 2>&1 || log "замеры (заглушка) не удались"
kill_port "$MOCK_PORT"

if [ "$MODE_ARG" != "--skip-demo" ]; then
  ( cd "$ROOT/core" && uv run sbx-studio stop --data-dir "$OUTW/data" ) > "$OUT/stop.log" 2>&1
  log "ядро: $(tail -1 "$OUT/stop.log")"
fi
log "готово: $OUT"
