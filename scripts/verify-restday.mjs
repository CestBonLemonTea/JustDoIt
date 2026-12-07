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
  const dbs = await indexedDB.databases?.() ?? []
  for (const d of dbs) if (d.name) indexedDB.deleteDatabase(d.name)
})
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.waitForTimeout(600)

// 先塞一个「每天都有动作」的计划，模拟真实使用
await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const plan = mod.emptyPlan('测试计划')
  plan.days.forEach((d) => {
    d.isRestDay = false
    d.title = '训练'
    d.exercises = [
      { id: 'e' + d.weekday, order: 0, name: '深蹲', scheme: '10次×3组', restSec: 60, restSecRaw: '60', tag: 'leg', cues: '收紧核心' },
    ]
  })
  const s = await import('/src/data/storage.ts')
  await s.storage.savePlan(plan)
  location.reload()
})
await page.waitForTimeout(1200)

// 周计划
await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(500)
ok((await page.locator('.week-card').count()) === 7, '周计划 7 张卡片')
ok((await page.locator('.week-card.rest').count()) === 0, '初始无休息日卡片')

// 进周一编辑
await page.locator('.week-card').first().click()
await page.waitForTimeout(600)
const tgl = page.locator('button.toggle').first()
ok((await tgl.getAttribute('aria-checked')) === 'true', '训练日开关默认开')
ok(/训练日/.test(await page.locator('body').innerText()), '编辑页显示「训练日」')

// 关掉 → 休息日
await tgl.click()
await page.waitForTimeout(700)
let txt = await page.locator('body').innerText()
ok((await tgl.getAttribute('aria-checked')) === 'false', '开关已关闭')
ok(/已设为休息日/.test(txt), 'toast 提示已设为休息日')
ok(/动作选填/.test(txt), '副标题变为「动作选填」')
ok(/休息日/.test(txt), '文案出现休息日')

// 休息日里动作还在（选填，不清空）
ok(/深蹲/.test(txt), '休息日仍保留原动作（选填）')

// 返回周计划：应出现 1 张 rest 卡
await page.locator('.back-fab').first().click()
await page.waitForTimeout(500)
ok((await page.locator('.week-card.rest').count()) === 1, '周计划出现 1 张休息日卡片')
ok(/1 个备选动作/.test(await page.locator('body').innerText()), '周卡片文案「1 个备选动作」（休息日保留动作）')

// 刷新页面验证持久化
await page.reload({ waitUntil: 'networkidle' })
await page.waitForTimeout(900)
await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(500)
ok((await page.locator('.week-card.rest').count()) === 1, '刷新后休息日仍在（已持久化）')

// 休息日带动作 → 今日页出现「今天还是练一下」
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(700)
const todayTxt = await page.locator('body').innerText()
log(`[今日页] ${todayTxt.split('\n').filter(Boolean).slice(0, 5).join(' | ')}`)

// 把「今天」设成训练日但清空动作 → 今日页应显示「训练日还没有动作」
// 注意不能硬编码周一：脚本可能跨过午夜，那时「今天」已经是周二了
await page.evaluate(async () => {
  const s = await import('/src/data/storage.ts')
  const wk = await import('/src/domain/week.ts')
  const all = await s.loadAll()
  const plan = all.plan
  const today = wk.trainingWeekdayOf(new Date(), all.settings.weekResetHour)
  const d = plan.days.find((x) => x.weekday === today)
  d.isRestDay = false
  d.title = '训练日'
  d.exercises = []
  await s.storage.savePlans(all.plans.map((p) => (p.id === plan.id ? plan : p)), plan.id)
  await s.storage.savePlan(plan)
  location.reload()
})
await page.waitForTimeout(1400)
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(700)
const emptyTxt = await page.locator('body').innerText()
ok(/训练日还没有动作/.test(emptyTxt), '训练日空动作 → 今日页「训练日还没有动作」')
ok(/去加动作/.test(emptyTxt), '提供「去加动作」按钮')

log(`[页面错误] ${errors.length ? errors.slice(0, 3).join(' || ') : '无'}`)
await browser.close()

// ===== 自选锻炼日：休息日+无动作不可选，休息日+有动作可选 =====
{
  const b2 = await chromium.launch({ executablePath: EXE })
  const p2 = await b2.newPage({ viewport: { width: 390, height: 844 } })
  await p2.goto(BASE, { waitUntil: 'networkidle' })
  await p2.evaluate(async () => {
    localStorage.clear()
    const dbs = (await indexedDB.databases?.()) ?? []
    for (const d of dbs) if (d.name) indexedDB.deleteDatabase(d.name)
  })
  await p2.goto(BASE, { waitUntil: 'networkidle' })
  await p2.waitForTimeout(400)
  await p2.evaluate(async () => {
    const mod = await import('/src/domain/types.ts')
    const plan = mod.emptyPlan('自选校验')
    const ex = { id: 'e1', order: 0, name: '深蹲', scheme: '10次×3组', restSec: 60, restSecRaw: '60', tag: 'leg', cues: '' }
    const cfg = [
      { rest: false, ex: [ex] },  // 周一 训练日+有动作 → 可选
      { rest: false, ex: [] },    // 周二 训练日+无动作 → 不可选
      { rest: true, ex: [ex] },   // 周三 休息日+有动作 → 可选
      { rest: true, ex: [] },     // 周四 休息日+无动作 → 不可选
    ]
    plan.days.forEach((d, i) => {
      const c = cfg[i] || { rest: true, ex: [] }
      d.isRestDay = c.rest
      d.title = c.rest ? '休息日' : '训练'
      d.exercises = c.ex.map((e) => ({ ...e, id: e.id + d.weekday }))
    })
    const s = await import('/src/data/storage.ts')
    await s.storage.savePlan(plan)
    location.reload()
  })
  await p2.waitForTimeout(1300)
  await p2.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
  await p2.waitForTimeout(500)
  await p2.locator('.link-btn').filter({ hasText: '换一天练' }).first().click()
  await p2.waitForTimeout(700)
  const rows = await p2.evaluate(() =>
    [...document.querySelectorAll('.day-pick')].slice(0, 4).map((b) => ({
      day: b.querySelector('.dp-day')?.textContent,
      tag: b.querySelector('.dp-tag')?.textContent,
      count: b.querySelector('.dp-count')?.textContent,
      disabled: b.disabled,
    })),
  )
  rows.forEach((r) => log(`  ${r.day} ${r.tag} ${r.count} disabled=${r.disabled}`))
  ok(rows[0].disabled === false, '训练日+有动作 → 可选')
  ok(rows[1].disabled === true, '训练日+无动作 → 不可选')
  ok(rows[2].disabled === false, '休息日+有动作 → 可选')
  ok(rows[3].disabled === true, '休息日+无动作 → 不可选')
  await b2.close()
}
