// Свёрнутое меню и упрощённый режим интерфейса — только на режиме-заглушке:
// её состояние живёт в памяти страницы, поэтому переходы без перезагрузки.
//   AUDIT_MODE=mock node simple-mode.mjs
import { MODE, WEB, VIEW, chromium, sleep, open, capture } from './_lib.mjs'

if (MODE !== 'mock') {
  console.log('только для AUDIT_MODE=mock')
  process.exit(0)
}

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: VIEW, locale: 'ru-RU' })
const page = await context.newPage()

// Свёрнутое меню: значок группы открывает список её пунктов
await open(page, '/')
await page.getByRole('button', { name: 'Свернуть меню' }).click()
await sleep(900)
await capture(page, 'shell__collapsed_nav')
const group = page.locator('nav button[aria-label="Окружение"]').first()
if ((await group.count()) > 0) {
  await group.click()
  await sleep(900)
  await capture(page, 'shell__collapsed_flyout')
}
await page.getByRole('button', { name: 'Развернуть меню' }).first().click()
await sleep(600)

// Упрощённый режим: переключатель в настройках, дальше — внутренние переходы
await open(page, '/settings')
const toggle = () => page.getByRole('switch', { name: /Упрощённый режим/ }).first()
console.log('упрощённый режим до:', await toggle().getAttribute('aria-checked'))
await toggle().click()
await sleep(1500)
await capture(page, 'settings__simple_on')
await page.locator('nav a[href="/"]').first().click()
await sleep(1500)
await capture(page, 'root__simple')
const go = async (path) => {
  await page.evaluate(
    (next) => {
      history.pushState({}, '', next)
      window.dispatchEvent(new PopStateEvent('popstate'))
    },
    path,
  )
  await sleep(1500)
}
await go('/images')
await capture(page, 'images__simple_hidden')
console.log('скрытый раздел:', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 200))
console.log(
  'меню в упрощённом режиме:',
  (await page.locator('nav a').evaluateAll((els) => els.map((el) => el.innerText.trim()))).join(' | '),
)
await browser.close()
