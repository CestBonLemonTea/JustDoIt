/**
 * 根页面返回键 → 「退出应用？」确认框（替代原来的「连续按 2 次返回」）；
 * 以及「二次确认」开关文案包含「休息一下再回来拉伸」。
 */
import { chromium } from 'playwright'

const BASE = process.env.BASE || 'http://127.0.0.1:5179/'
const EXE =
  'C:/Users/YJC/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'

let fails = 0
const log = (s) => console.log(s)
const ok = (c, m) => {
  if (c) log(`  ✓ ${m}`)
  else {
    fails++
    log(`  ✗ ${m}`)
  }
}

const browser = await chromium.launch({ executablePath: EXE })
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})

await page.goto(BASE, { waitUntil: 'networkidle' })
await page.evaluate(async () => {
  localStorage.clear()
  for (const d of (await indexedDB.databases?.()) ?? []) if (d.name) indexedDB.deleteDatabase(d.name)
})
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.waitForTimeout(900)

const body = () => page.locator('body').innerText()
const pressBack = async () => {
  await page.evaluate(async () => {
    // 必须用页面实际加载的模块地址（dev 下带 ?t=），否则会拿到另一个模块实例、看不到已注册的处理器
    const url = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('/src/platform/backButton.ts'))
    const m = await import(/* @vite-ignore */ url)
    m.handleBackPress()
  })
  await page.waitForTimeout(350)
}

/* ---------------- 1. 设置里「二次确认」包含休息后再拉伸 ---------------- */
log('\n[设置 → 二次确认]')
await page.locator('.tabbar button').filter({ hasText: '设置' }).first().click()
await page.waitForTimeout(500)
await page.locator('button.list-link').filter({ hasText: '提醒' }).first().click()
await page.waitForTimeout(600)
let t = await body()
ok(/二次确认/.test(t), '设置里有「二次确认」开关')
ok(/休息一下再回来拉伸/.test(t) && /确定/.test(t), '说明里写明了「休息一下再回来拉伸」点确定后确认')
ok(!/跳过 \/ 换边二次确认/.test(t), '旧标题「跳过 / 换边二次确认」已改为「二次确认」')

/* ---------------- 2. 二级页返回：先回上一页，不弹退出框 ---------------- */
log('\n[二级页返回]')
await pressBack() // 提醒 → 设置根页
await page.waitForTimeout(300)
await page.locator('button.list-link').filter({ hasText: '外观' }).first().click()
await page.waitForTimeout(600)
ok(/个性化/.test(await body()), '进入外观 → 个性化二级页')
await pressBack()
t = await body()
ok(/设置/.test(t) && !/个性化/.test(t), '二级页按返回回到设置根页')
ok(!/退出应用？/.test(t), '二级页返回不会弹退出确认')

/* ---------------- 3. 根页面返回：弹「退出应用？」确认框 ---------------- */
log('\n[根页面返回 → 退出确认]')
await pressBack()
t = await body()
ok(/退出应用？/.test(t), '根页面按返回弹出「退出应用？」确认框')
ok(/确定退出 JustDoIt 吗/.test(t) && /结束进程/.test(t), '弹窗说明退出后结束进程、进度保留')
ok(!/再返回一次/.test(t), '不再提示「再返回一次退出应用」')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/exit-confirm.png' })
await page.locator('.modal-actions button').filter({ hasText: '取消' }).first().click()
await page.waitForTimeout(400)
t = await body()
ok(!/退出应用？/.test(t) && /设置/.test(t), '点取消关闭弹窗，留在当前页面')

// 弹窗打开时再按一次返回：只关弹窗，不重复叠弹窗
await pressBack()
ok(/退出应用？/.test(await body()), '再次按返回重新弹出确认框')
await pressBack()
ok(!/退出应用？/.test(await body()), '确认框打开时按返回只关闭弹窗')

// 换到今日页根页面同样生效；确认退出（浏览器里只关闭弹窗）
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(500)
await pressBack()
t = await body()
ok(/退出应用？/.test(t), '今日页根页面按返回同样弹确认框')
await page.locator('.modal-actions button').filter({ hasText: '确认退出' }).first().click()
await page.waitForTimeout(500)
t = await body()
ok(!/退出应用？/.test(t) && /今日/.test(t), '点确认退出后弹窗关闭（浏览器里不会真的退出）')

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await browser.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
