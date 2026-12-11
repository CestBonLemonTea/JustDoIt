import { chromium } from 'playwright'

const BASE = process.env.BASE || 'http://127.0.0.1:5178/'
const EXE = 'C:/Users/YJC/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'
const log = (s) => console.log(s)
const ok = (c, s) => log(`${c ? 'PASS' : 'FAIL'}  ${s}`)

const browser = await chromium.launch({ executablePath: EXE })
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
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

// 造一个 7 天都有动作的计划
await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const plan = mod.emptyPlan('会话校验')
  const ex = (i) => ({ id: 'e' + i, order: 0, name: '深蹲', scheme: '10次×2组', restSec: 30, restSecRaw: '30', tag: 'leg', cues: '' })
  plan.days.forEach((d) => {
    d.isRestDay = false
    d.title = '训练'
    d.exercises = [ex(d.weekday)]
  })
  const s = await import('/src/data/storage.ts')
  await s.storage.savePlan(plan)
  location.reload()
})
await page.waitForTimeout(1300)

const sessions = () =>
  page.evaluate(async () => {
    const s = await import('/src/data/storage.ts')
    const all = await s.loadAll()
    return all.sessions.map((x) => ({
      id: x.id,
      status: x.status,
      begun: x.records.some((r) => r.startedAt != null),
      day: x.dayPlanId,
    }))
  })

// 1. 进训练页，什么都不点就退出
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(500)
let today = await page.locator('body').innerText()
ok(/开始训练/.test(today), '首次进入今日页是「开始训练」')

await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(900)
const trainTxt = await page.locator('body').innerText()
ok(/开始|准备|组/.test(trainTxt), '进入训练页')

// 直接返回（触发「暂时退出」弹窗）
const back = page.locator('button[aria-label="退出"]').first()
await back.click()
await page.waitForTimeout(600)
let modal = await page.locator('body').innerText()
if (/暂时退出|结束本次训练/.test(modal)) {
  const exitBtn = page.locator('button').filter({ hasText: /^暂时退出$/ }).first()
  if (await exitBtn.count()) await exitBtn.click()
  else await page.locator('.modal button').first().click()
  await page.waitForTimeout(900)
}
let list = await sessions()
log(`  退出后会话数: ${list.length} → ${JSON.stringify(list)}`)
ok(list.length === 0, '没点【开始】就退出 → 会话被丢弃，不留痕')

today = await page.locator('body').innerText()
ok(/开始训练/.test(today) && !/继续训练/.test(today), '今日页仍显示「开始训练」，不是「继续训练」')

// 2. 进训练页并点【开始】，再退出
await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(900)
const beginBtn = page.locator('button').filter({ hasText: /开\s*始/ }).first()
if (await beginBtn.count()) {
  await beginBtn.click()
  await page.waitForTimeout(1200)
} else {
  log('  ! 未找到【开始】按钮')
}
list = await sessions()
log(`  点开始后: ${JSON.stringify(list)}`)
ok(list.length === 1 && list[0].begun === true, '点过【开始】→ 会话保留且 begun=true')

// 退出
const back2 = page.locator('button[aria-label="退出"]').first()
await back2.click()
await page.waitForTimeout(600)
modal = await page.locator('body').innerText()
if (/暂时退出|结束本次训练/.test(modal)) {
  const exitBtn = page.locator('button').filter({ hasText: /^暂时退出$/ }).first()
  if (await exitBtn.count()) await exitBtn.click()
  else await page.locator('.modal button').first().click()
  await page.waitForTimeout(900)
}
list = await sessions()
ok(list.length === 1, '开练过的会话退出后保留')
today = await page.locator('body').innerText()
ok(/继续训练/.test(today), '今日页显示「继续训练」')

// 3. 自选列表里应显示「进行中」
await page.locator('.link-btn').filter({ hasText: '换一天练' }).first().click()
await page.waitForTimeout(700)
const pickTxt = await page.locator('.day-pick-list').innerText()
ok(/进行中/.test(pickTxt), '自选列表显示「进行中」')
ok((await page.locator('.day-pick-list .day-pick').count()) === 7, '自选列表 7 行')

log(`[页面错误] ${errors.length ? errors.slice(0, 3).join(' || ') : '无'}`)
await browser.close()
