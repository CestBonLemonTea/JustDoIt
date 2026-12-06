import { chromium } from 'playwright'

const BASE = 'http://127.0.0.1:5178/'
const EXE = 'C:/Users/YJC/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'
const browser = await chromium.launch({ executablePath: EXE })
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

await page.goto(BASE, { waitUntil: 'networkidle' })
await page.evaluate(async () => {
  localStorage.clear()
  const dbs = (await indexedDB.databases?.()) ?? []
  for (const d of dbs) if (d.name) indexedDB.deleteDatabase(d.name)
})
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.waitForTimeout(500)

// 造 4 种形态：训练日有动作 / 训练日没动作 / 休息日有备选 / 休息日空
await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const plan = mod.emptyPlan('自检计划')
  const ex = (i, n) => ({ id: 'e' + i, order: i, name: n, scheme: '10次×3组', restSec: 60, restSecRaw: '60', tag: 'leg', cues: '' })
  const cfg = [
    { rest: false, ex: [ex(0, '深蹲'), ex(1, '卧推')] },   // 周一 训练日有动作
    { rest: false, ex: [] },                                // 周二 训练日没动作
    { rest: true, ex: [ex(2, '箭步蹲')] },                  // 周三 休息日有备选
    { rest: true, ex: [] },                                 // 周四 休息日空
  ]
  plan.days.forEach((d, i) => {
    const c = cfg[i] || { rest: true, ex: [] }
    d.isRestDay = c.rest
    d.title = c.rest ? '休息日' : '训练'
    d.exercises = c.ex
  })
  const s = await import('/src/data/storage.ts')
  await s.storage.savePlan(plan)
  location.reload()
})
await page.waitForTimeout(1300)

await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(700)
await page.screenshot({ path: 'shots/week.png' })

// 打开自选锻炼日列表
const pick = page.locator('text=换一天练').first()
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(600)
await page.screenshot({ path: 'shots/today.png' })
const link = page.locator('.link-btn').filter({ hasText: '换一天练' })
if (await link.count()) {
  await link.first().click()
  await page.waitForTimeout(700)
  await page.screenshot({ path: 'shots/picker.png' })
  const t = await page.locator('.modal, .sheet').first().innerText()
  console.log('--- 自选列表 ---')
  console.log(t.split('\n').filter(Boolean).join(' | '))
  const dis = await page.locator('.day-pick:disabled').count()
  console.log(`不可选项: ${dis}`)
} else {
  console.log('未找到换一天练入口')
}
console.log('errors:', errors.length ? errors.slice(0, 3).join(' || ') : '无')
await browser.close()
