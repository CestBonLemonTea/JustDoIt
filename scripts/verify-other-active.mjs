/**
 * 进行中的「单练 / 别的天的训练」在今日页必须有入口可以继续并结束：
 * 复现：今天已 100% 完成 → 周计划选另一天单练引体向上 → 开始 → 暂时退出 →
 * 今日页点「再练一次」被提示「引体还没结束」但找不到结束入口。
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

await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const wk = await import('/src/domain/week.ts')
  const s = await import('/src/data/storage.ts')
  const mkEx = (id, name, sets) => ({
    id,
    order: 0,
    name,
    tag: '训练',
    rawScheme: `${5}次×${sets}组`,
    metric: 'reps',
    value: 5,
    unitLabel: '次',
    sets,
    perSide: false,
    restSec: 0,
    restSecRaw: '0',
    restNeedsConfirm: false,
    leadInSec: 0,
    cues: '',
    substitutes: [],
    needsConfirm: [],
  })
  const plan = mod.emptyPlan('进行中入口校验')
  const today = wk.trainingWeekdayOf(new Date(), 0)
  const other = today === 7 ? 1 : today + 1
  for (const d of plan.days) {
    if (d.weekday === today) {
      d.isRestDay = false
      d.title = '今日训练'
      d.exercises = [mkEx('ex-today', '深蹲', 1)]
    } else if (d.weekday === other) {
      d.isRestDay = false
      d.title = '自选训练日'
      d.exercises = [mkEx('ex-pull', '引体向上（正握）', 1)]
    }
  }
  await s.storage.savePlans([plan], plan.id)
  const st = (await s.loadAll()).settings
  await s.storage.saveSettings({
    ...st,
    leadInSec: 0,
    ttsOn: false,
    soundOn: false,
    voiceControlOn: false,
    confirmSkipSwapOn: false,
  })
  location.reload()
})
await page.waitForTimeout(1400)

const body = () => page.locator('body').innerText()
const clickBtn = async (text, cls = '') => {
  const sel = cls ? `.btn${cls.split(/\s+/).map((c) => `.${c}`).join('')}` : 'button'
  await page.locator(sel).filter({ hasText: text }).first().click()
  await page.waitForTimeout(650)
}
const exitTemp = async () => {
  await page.locator('button[aria-label="退出"]').click()
  await page.waitForTimeout(450)
  await page.locator('.modal-actions button').filter({ hasText: '暂时退出' }).first().click()
  await page.waitForTimeout(700)
}
const exitFinish = async () => {
  await page.locator('button[aria-label="退出"]').click()
  await page.waitForTimeout(450)
  await page.locator('.modal-actions button').filter({ hasText: '结束训练' }).first().click()
  await page.waitForTimeout(900)
}

/* ---------------- 1. 先把今天的训练 100% 完成 ---------------- */
log('\n[前置：今天已 100% 完成]')
await clickBtn('开始训练', 'primary')
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(500)
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(800)
await clickBtn('返回今日', 'primary')
await page.waitForTimeout(500)
let t = await body()
ok(/100%/.test(t) && /再练一次/.test(t), '今日训练完成，显示 100% 与「再练一次」')

/* ---------------- 2. 周计划选另一天，单练引体向上并暂时退出 ---------------- */
log('\n[另一天单练引体向上 → 暂时退出]')
await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(600)
await page.locator('.week-card').filter({ hasText: '自选训练日' }).first().click()
await page.waitForTimeout(700)
ok(/引体向上（正握）/.test(await body()), '进入自选训练日编辑页')
await page.locator('.solo-btn').first().click()
await page.waitForTimeout(700)
ok(/引体向上（正握）/.test(await body()) && /第 1 \/ 1 组/.test(await body()), '进入引体向上单练训练页')
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(500)
await exitTemp()
t = await body()
ok(/今日/.test(t) && /100%/.test(t), '暂时退出后回到今日页')

/* ---------------- 3. 今日页必须有「进行中」入口 ---------------- */
log('\n[今日页出现进行中横幅]')
const banner = page.locator('.stretch-banner.is-active')
ok((await banner.count()) === 1, '今日页显示进行中横幅')
t = await banner.innerText()
ok(/进行中/.test(t) && /引体向上（正握）/.test(t) && /继续/.test(t), '横幅写明「引体向上（正握）」并提供「继续」')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/other-active-1-today.png' })

// 再练一次仍会被拦，但这时有入口了
await page.locator('.btn.secondary').filter({ hasText: '再练一次' }).first().click()
await page.waitForTimeout(600)
ok(/引体向上（正握）」还没结束/.test(await body()), '「再练一次」提示该单练还没结束')

// 点横幅「继续」→ 回到那次单练 → 结束训练
await banner.locator('.banner-btn').click()
await page.waitForTimeout(700)
t = await body()
ok(/引体向上（正握）/.test(t) && /第 1 \/ 1 组/.test(t), '点「继续」回到引体向上单练')
await exitFinish()
t = await body()
ok(/今日/.test(t) && (await page.locator('.stretch-banner.is-active').count()) === 0, '结束训练后横幅消失')

/* ---------------- 4. 结束后「再练一次」恢复正常 ---------------- */
log('\n[结束后再练一次]')
await page.locator('.btn.secondary').filter({ hasText: '再练一次' }).first().click()
await page.waitForTimeout(800)
t = await body()
ok(/深蹲/.test(t) && /第 1 \/ 1 组/.test(t), '「再练一次」正常进入今日整套训练')
ok(!/还没结束/.test(t), '不再被旧单练拦住')
await exitFinish()
await page.waitForTimeout(400)

/* ---------------- 5. 今天这天的单练进行中也应有入口 ---------------- */
log('\n[今天这天的单练进行中]')
await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(600)
await page.locator('.week-card').filter({ hasText: '今日训练' }).first().click()
await page.waitForTimeout(700)
await page.locator('.solo-btn').first().click()
await page.waitForTimeout(700)
ok(/深蹲/.test(await body()), '进入今日动作单练')
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(500)
await exitTemp()
t = await body()
ok(
  (await page.locator('.stretch-banner.is-active').count()) === 1 &&
    /单练进行中 · 深蹲/.test(await page.locator('.stretch-banner.is-active').innerText()),
  '今日单练暂时退出后，今日页显示「单练进行中 · 深蹲」横幅',
)

// 编辑页再点同一个动作的「单练」→ 直接回到进行中的单练，而不是干拦着
await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(600)
await page.locator('.week-card').filter({ hasText: '今日训练' }).first().click()
await page.waitForTimeout(700)
await page.locator('.solo-btn').first().click()
await page.waitForTimeout(700)
t = await body()
ok(/深蹲/.test(t) && /第 1 \/ 1 组/.test(t) && !/还没结束/.test(t), '编辑页再点同一单练会直接继续，而不是只弹拦截提示')
await exitFinish()
t = await body()
ok((await page.locator('.stretch-banner.is-active').count()) === 0, '结束后回到今日，单练横幅消失')

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await browser.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
