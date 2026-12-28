// Замеры в DOM на заданной ширине окна: что не влезает по ширине, сколько
// пунктов меню ниже края, какая доля текста — мелкие серые пояснения.
//   AUDIT_MODE=demo|mock node measure.mjs 1280x800,1536x864
import { WEB, VIEW, chromium, sleep, session } from './_lib.mjs'

const ROUTES = [
  '/',
  '/sandboxes',
  '/images',
  '/library',
  '/network',
  '/environment/variables',
  '/environment/keys',
  '/environment/certificates',
  '/environment/skills',
  '/environment/volumes',
  '/distribution/tars',
  '/distribution/builds',
  '/distribution/stores',
  '/integrations/mcp',
  '/diagnostics',
  '/settings',
  '/settings/sbx',
  '/runs',
  '/operations',
  '/sandboxes/dotnet10',
]

const MEASURE = `(() => {
  const vw = window.innerWidth
  const main = document.querySelector('main') || document.body
  const text = (el) => (el.innerText || '').replace(/\\s+/g, ' ').trim()
  const tables = [...main.querySelectorAll('table')].map((table) => {
    const ths = [...table.querySelectorAll('thead th')]
    const beyond = (th) => th.getBoundingClientRect().right > vw - 2
    return {
      hiddenRight: ths.filter((th) => beyond(th) && th.getBoundingClientRect().left >= vw - 2).map(text),
      cut: ths.filter((th) => beyond(th) && th.getBoundingClientRect().left < vw - 2).map(text),
      tableWidth: Math.round(table.getBoundingClientRect().width),
    }
  })
  const scrollers = [...main.querySelectorAll('*')]
    .filter((el) => {
      const s = getComputedStyle(el)
      return (s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 4
    })
    .map((el) => ({ tag: el.tagName, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }))
  // Меню: ссылки ниже видимой части самой навигации и последняя группа
  const nav = document.querySelector('nav')
  const links = nav ? [...nav.querySelectorAll('a')] : []
  const groupButtons = nav ? [...nav.querySelectorAll('button.sbx-nav-group-toggle')] : []
  const navRect = nav ? nav.getBoundingClientRect() : null
  const navBottom = nav ? navRect.bottom - 2 : 0
  const below = links.filter((a) => a.getBoundingClientRect().bottom > navBottom).map(text)
  const lastGroup = groupButtons.length > 0 ? groupButtons[groupButtons.length - 1] : null
  const lastGroupVisible = lastGroup
    ? lastGroup.getBoundingClientRect().top >= navRect.top - 1 &&
      lastGroup.getBoundingClientRect().bottom <= navBottom
    : null
  const openGroups = groupButtons.filter((b) => b.getAttribute('aria-expanded') === 'true').map(text)
  // Пояснения: абзацы не крупнее 14 px, длиннее 40 символов, без демо-пометок
  const hints = [...main.querySelectorAll('p, div')].filter((el) => {
    if (el.children.length > 0) return false
    const value = text(el)
    return getComputedStyle(el).fontSize && parseFloat(getComputedStyle(el).fontSize) <= 14 && value.length >= 40 && !/^Демо/.test(value)
  })
  const hintChars = hints.reduce((sum, el) => sum + text(el).length, 0)
  return {
    tables,
    scrollers,
    nav: nav
      ? {
          links: links.length,
          groups: groupButtons.length,
          openGroups,
          lastGroup: lastGroup ? text(lastGroup) : null,
          lastGroupVisible,
          scrollHeight: nav.scrollHeight,
          clientHeight: nav.clientHeight,
          below,
        }
      : null,
    hintParagraphs: hints.length,
    hintChars,
    mainChars: text(main).length,
  }
})()`

const sizes = (process.argv[2] ?? '1280x800').split(',').map((size) => {
  const [width, height] = size.split('x').map(Number)
  return { width, height }
})

// Второй замер меню — с раскрытыми группами: последняя «Настройки» и самая большая «Окружение»
const OPEN_GROUPS = ['Окружение', 'Настройки']
const setGroupOpen = async (page, name, open) => {
  const button = page.locator('nav button.sbx-nav-group-toggle').filter({ hasText: name }).first()
  if ((await button.count()) === 0) return
  const expanded = (await button.getAttribute('aria-expanded')) === 'true'
  if (expanded !== open) {
    await button.click({ timeout: 4000 })
    await sleep(500)
  }
}
const navLine = (state, nav) => {
  const last =
    nav.lastGroup === null
      ? 'групп нет'
      : `последняя группа «${nav.lastGroup}» ${nav.lastGroupVisible ? 'видна' : 'за краем'}`
  return `   NAV (${state}): ссылок ${nav.links}, высота ${nav.scrollHeight}/${nav.clientHeight}; ниже края: ${nav.below.join(' | ') || '—'}; ${last}`
}

const browser = await chromium.launch()
for (const viewport of sizes) {
  const context = await browser.newContext({ viewport, locale: 'ru-RU' })
  const page = await context.newPage()
  // Вход — один раз на контекст: в демо-режиме cookie сеанса добавляются в новый контекст
  await session(page)
  console.log(`\n===== ${viewport.width}×${viewport.height} (окно ${await page.evaluate(() => `${innerWidth}×${innerHeight}`)}) =====`)
  for (const route of ROUTES) {
    await page.goto(WEB + route, { waitUntil: 'load' })
    await sleep(2500)
    const m = await page.evaluate(MEASURE)
    const share = m.mainChars ? Math.round((100 * m.hintChars) / m.mainChars) : 0
    console.log(`\n## ${route}  пояснения: ${m.hintParagraphs} абз. / ${m.hintChars} из ${m.mainChars} симв. (${share}%)`)
    for (const table of m.tables) {
      if (table.hiddenRight.length === 0 && table.cut.length === 0) continue
      console.log(`   TABLE[${table.tableWidth}px] за краем: ${table.hiddenRight.join(' | ') || '—'}; обрезано: ${table.cut.join(' | ') || '—'}`)
    }
    if (m.scrollers.length > 0) console.log(`   горизонтальная прокрутка: ${m.scrollers.map((s) => `${s.tag} ${s.scrollWidth}>${s.clientWidth}`).join('; ')}`)
    if (route === '/' && m.nav) {
      console.log(navLine('свёрнуто', m.nav))
      for (const name of OPEN_GROUPS) await setGroupOpen(page, name, true)
      const expanded = await page.evaluate(MEASURE)
      if (expanded.nav) {
        console.log(navLine(`раскрыты: ${expanded.nav.openGroups.join(', ') || '—'}`, expanded.nav))
      }
      for (const name of OPEN_GROUPS) await setGroupOpen(page, name, false)
    }
  }
  await context.close()
}
await browser.close()
