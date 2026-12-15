// CH-02 (часть 3): подмена DNS (rebinding) — запросы с чужим Host и чужим Origin.
//
// Запросы идут с фиктивными заголовками Host (как при подмене DNS) и Origin
// (как при межсайтовой подделке): ядро отвечает 421 и 403, сеанс не выдаётся.
//
// Запуск из корня репозитория:
//   node tools/checks/ch02_entry/probe_dns.mjs <порт ядра>
//
// Печатает сводку JSON; код выхода 1 — есть отклонения от ожидания.

import * as http from 'node:http'

const port = process.argv[2]
if (!port) {
  console.error('usage: probe_dns.mjs <порт ядра>')
  process.exit(2)
}

/** Запрос с явным заголовком Host (fetch/undici заголовок Host игнорирует) */
async function send(method, path, headers) {
  return new Promise((resolve) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: { 'Content-Type': 'application/json', ...headers },
        timeout: 5000,
      },
      (response) => {
        let raw = ''
        response.on('data', (chunk) => {
          raw += chunk
        })
        response.on('end', () => {
          let body = {}
          try {
            body = JSON.parse(raw)
          } catch {
            // не JSON (страница HTML)
          }
          resolve({
            method,
            path,
            headers: headers ?? {},
            status: response.statusCode,
            code: body?.error?.code ?? null,
          })
        })
      },
    )
    request.on('timeout', () => {
      request.destroy()
      resolve({ method, path, headers: headers ?? {}, status: null, code: 'timeout' })
    })
    request.on('error', (error) => {
      resolve({ method, path, headers: headers ?? {}, status: null, code: String(error).slice(0, 80) })
    })
    if (method !== 'GET') request.write('{}')
    request.end()
  })
}

const results = []
// Подмена DNS: A-запись evil.example указывает на 127.0.0.1 — заголовок Host чужой
results.push(await send('GET', '/api/v1/system/status', { Host: 'evil.example' }))
results.push(
  await send('GET', '/api/v1/system/status', { Host: '127.0.0.1.evil.example' }),
)
results.push(await send('GET', '/', { Host: 'evil.example' }))
// Межсайтовый изменяющий запрос: Host верный, Origin чужой (порядок 10.4.2)
results.push(
  await send('PATCH', '/api/v1/settings', {
    Host: `127.0.0.1:${port}`,
    Origin: 'http://evil.example',
  }),
)
results.push(
  await send('POST', '/api/v1/system/exit', {
    Host: `127.0.0.1:${port}`,
    Origin: 'http://evil.example',
  }),
)
// Контроль: верный Host без Origin доходит до проверки cookie (401, не 421/403)
results.push(await send('GET', '/api/v1/system/status', { Host: `127.0.0.1:${port}` }))
// Ядро живо: корневая страница отдаётся
results.push(await send('GET', '/', { Host: `127.0.0.1:${port}` }))

const expectations = [
  { index: 0, status: 421, code: 'auth.host_not_allowed' },
  { index: 1, status: 421, code: 'auth.host_not_allowed' },
  { index: 2, status: 421, code: 'auth.host_not_allowed' },
  { index: 3, status: 403, code: 'auth.origin_not_allowed' },
  { index: 4, status: 403, code: 'auth.origin_not_allowed' },
  { index: 5, status: 401, code: 'auth.required' },
  { index: 6, status: 200, code: null },
]

const failed = []
for (const { index, status, code } of expectations) {
  const actual = results[index]
  if (actual.status !== status || actual.code !== code) {
    failed.push({ index, expected: { status, code }, actual })
  }
}

console.log(
  JSON.stringify(
    {
      port: Number(port),
      requests: results,
      failed,
      ok: failed.length === 0,
    },
    null,
    2,
  ),
)
process.exit(failed.length === 0 ? 0 : 1)
