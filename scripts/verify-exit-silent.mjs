/**
 * 「休息一下再拉伸」弹窗里的两个出口：
 * 1. 直接退出，不提醒 → 必须撤掉待发的「休息结束」通知
 * 2. 休息 X 分钟 → 只留 X 分钟后的拉伸提醒，60 秒那条要撤
 *
 * 浏览器里没有原生通知，所以把 Capacitor 伪装成原生、把 LocalNotifications
 * 换成记录器，直接看它到底 cancel 了哪些 id。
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

const b = await chromium.launch({ executablePath: EXE })
const page = await b.newPage({ viewport: { width: 390, height: 844 } })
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

const mkEx = (name, tag, scheme, restSec) => ({
  id: `ex-${name}`,
  order: 0,
  name,
  tag,
  rawScheme: scheme,
  metric: 'reps',
  value: 5,
  unitLabel: '次',
  sets: 1,
  perSide: false,
  restSec,
  restSecRaw: String(restSec),
  restNeedsConfirm: false,
  leadInSec: 0,
  cues: '',
  substitutes: [],
  needsConfirm: [],
})

async function setup(confirm = true) {
  await page.evaluate(
    async ({ trainEx, stretchEx, confirmOn }) => {
      const mod = await import('/src/domain/types.ts')
      const wk = await import('/src/domain/week.ts')
      const s = await import('/src/data/storage.ts')

      const plan = mod.emptyPlan('不提醒校验')
      const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
      day.isRestDay = false
      day.title = '不提醒'
      day.exercises = [trainEx, stretchEx]
      await s.storage.savePlans([plan], plan.id)

      const st = (await s.loadAll()).settings
      await s.storage.saveSettings({
        ...st,
        leadInSec: 0,
        transitionRestSec: 60,
        ttsOn: false,
        soundOn: false,
        confirmSkipSwapOn: confirmOn,
      })
      location.reload()
    },
    {
      trainEx: mkEx('深蹲', '训练', '5次×1组', 60),
      stretchEx: mkEx('胸椎旋转', '拉伸', '5次×1组', 30),
      confirmOn: confirm,
    },
  )
  await page.waitForTimeout(1500)
}

/** 把原生通知层换成记录器，返回它记下的调用 */
async function installRecorder() {
  // 直接把 @capacitor/local-notifications 这个模块替换掉，比事后打补丁可靠
  await page.route(/capacitor_local-notifications/, async (route) => {
    await route.fulfill({
      contentType: 'application/javascript',
      body: `
        const calls = (window.__calls = window.__calls || [])
        let pending = [{ id: 1001 }]
        export const LocalNotifications = {
          cancel: async ({ notifications }) => {
            const ids = notifications.map((n) => n.id)
            calls.push({ op: 'cancel', ids })
            pending = pending.filter((n) => !ids.includes(n.id))
          },
          schedule: async ({ notifications }) => {
            const ids = notifications.map((n) => n.id)
            calls.push({ op: 'schedule', ids, at: String(notifications[0]?.schedule?.at) })
            pending.push(...notifications.map((n) => ({ id: n.id })))
          },
          getPending: async () => ({ notifications: pending }),
          addListener: async () => ({ remove: async () => {} }),
          checkPermissions: async () => ({ display: 'granted' }),
          requestPermissions: async () => ({ display: 'granted' }),
        }
      `,
    })
  })
  // 伪装成原生平台（isNative() 会读这个）
  await page.addInitScript(() => {
    window.Capacitor = window.Capacitor || {}
    window.Capacitor.isNativePlatform = () => true
    window.Capacitor.getPlatform = () => 'android'
  })
  await page.evaluate(() => {
    window.Capacitor = window.Capacitor || {}
    window.Capacitor.isNativePlatform = () => true
    window.Capacitor.getPlatform = () => 'android'
  })
}

async function enterTrainAndFinish() {
  await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
  await page.waitForTimeout(500)
  await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
  await page.waitForTimeout(800)
  // 唯一一组，直接完成 → 跨动作 → 过渡休息
  await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
  await page.waitForTimeout(600)
  await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
  await page.waitForTimeout(900)
}

const body = () => page.locator('body').innerText()

/* ---------------- 场景 1：直接退出，不提醒 ---------------- */
log('\n[直接退出，不提醒]')
await setup()
await installRecorder()
await enterTrainAndFinish()
let t = await body()
ok(/训练部分完成|休息一下再拉伸/.test(t), '进入过渡休息页')

// 打开「休息一下再拉伸」弹窗，里面的「直接退出，不提醒」才是要验的出口
await page.locator('.btn.secondary').filter({ hasText: '休息一下再拉伸' }).first().click()
await page.waitForTimeout(400)
await page.locator('.link-quiet').filter({ hasText: '直接退出，不提醒' }).first().click()
await page.waitForTimeout(900)
t = await body()
ok(!/休息一下再拉伸/.test(t), '已退出训练页')
const calls1 = await page.evaluate(() => window.__calls ?? [])
log(`  通知调用: ${JSON.stringify(calls1)}`)
ok(
  calls1.some((c) => c.op === 'cancel' && c.ids.includes(1001)),
  '撤掉了待发的「休息结束」（id=1001）',
)

/* ---------------- 场景 2：休息 20 分钟 ---------------- */
log('\n[休息 20 分钟]')
await setup()
await installRecorder()
await enterTrainAndFinish()
t = await body()
ok(/休息一下再拉伸/.test(t), '进入过渡休息页')

await page.locator('.btn.secondary').filter({ hasText: '休息一下再拉伸' }).first().click()
await page.waitForTimeout(500)
// 选时间 → 确定 → 二级确认「确认休息 15 分钟？」→ 确认休息
await page.locator('.rest-pick-item').first().click()
await page.waitForTimeout(200)
ok((await page.locator('.rest-pick-item.active').count()) === 1, '选中的休息档位高亮')
await page.locator('.btn.primary').filter({ hasText: /^确定$/ }).first().click()
await page.waitForTimeout(400)
ok(/确认休息 15 分钟/.test(await body()), '点确定后弹出二级确认')
const pre2 = await page.evaluate(() => window.__calls ?? [])
ok(!pre2.some((c) => c.op === 'schedule' && c.ids.includes(1002)), '二级确认前还没排拉伸提醒')
await page.locator('.btn.secondary').filter({ hasText: '再选一下' }).first().click()
await page.waitForTimeout(400)
ok(
  /休息多久/.test(await body()) && (await page.locator('.rest-pick-item.active').count()) === 1,
  '「再选一下」回到时间选择且保留选中',
)
await page.locator('.btn.primary').filter({ hasText: /^确定$/ }).first().click()
await page.waitForTimeout(400)
ok(/确认休息 15 分钟/.test(await body()), '再次确定仍进入二级确认')
await page.locator('.btn.primary').filter({ hasText: '确认休息' }).first().click()
await page.waitForTimeout(1200)
const calls2 = await page.evaluate(() => window.__calls ?? [])
log(`  通知调用: ${JSON.stringify(calls2)}`)
ok(
  calls2.some((c) => c.op === 'cancel' && c.ids.includes(1001)),
  '60 秒那条「休息结束」被撤掉',
)
ok(
  calls2.some((c) => c.op === 'schedule' && c.ids.includes(1002)),
  '拉伸提醒（id=1002）已排上',
)
// 排期本身会「先撤再排」，所以只看排上之后有没有被撤掉
const idx2 = calls2.findIndex((c) => c.op === 'schedule' && c.ids.includes(1002))
const after = idx2 >= 0 ? calls2.slice(idx2 + 1) : []
ok(
  !after.some((c) => c.op === 'cancel' && c.ids.includes(1002)),
  '拉伸提醒排上之后没有被误撤',
)

/* ---------------- 场景 3：关闭「设置 → 二次确认」，点确定直接开始休息 ---------------- */
log('\n[关闭二次确认：点确定直接开始休息]')
await setup(false)
await installRecorder()
await enterTrainAndFinish()
await page.locator('.btn.secondary').filter({ hasText: '休息一下再拉伸' }).first().click()
await page.waitForTimeout(500)
await page.locator('.rest-pick-item').first().click()
await page.waitForTimeout(200)
await page.locator('.btn.primary').filter({ hasText: /^确定$/ }).first().click()
await page.waitForTimeout(1200)
const t3 = await body()
ok(!/确认休息/.test(t3), '关闭二次确认后点确定不再弹确认框')
ok(!/休息一下再拉伸/.test(t3), '直接退出训练页开始休息')
const calls3 = await page.evaluate(() => window.__calls ?? [])
ok(calls3.some((c) => c.op === 'schedule' && c.ids.includes(1002)), '关闭二次确认后照常排上拉伸提醒')

log(`\n页面报错: ${errors.length ? errors.slice(0, 2).join(' | ') : '无'}`)
await b.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
