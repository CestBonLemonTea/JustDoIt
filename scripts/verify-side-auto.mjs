import { chromium } from 'playwright'

const BASE = process.env.BASE || 'http://127.0.0.1:5179/'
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
await page.waitForTimeout(600)

// 造一个「每侧」动作：5 秒 × 2 组（每侧），组间休息 2 秒，准备 3 秒
await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const wk = await import('/src/domain/week.ts')
  const sch = await import('/src/domain/scheme.ts')
  const plan = mod.emptyPlan('换边校验')
  const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
  const p = sch.parseScheme('5秒×2组（每侧）')
  day.isRestDay = false
  day.title = '换边'
  day.exercises = [
    {
      id: 'e1',
      order: 0,
      name: '侧平板支撑',
      tag: '训练',
      rawScheme: '5秒×2组（每侧）',
      metric: p.metric,
      value: p.value,
      unitLabel: p.unitLabel,
      sets: p.sets,
      perSide: p.perSide,
      restSec: 2,
      restSecRaw: '2',
      restNeedsConfirm: false,
      leadInSec: 3,
      cues: '',
      substitutes: [],
      needsConfirm: [],
    },
  ]
  const s = await import('/src/data/storage.ts')
  await s.storage.savePlans([plan], plan.id)
  const all = await s.loadAll()
  await s.storage.saveSettings({ ...all.settings, leadInSec: 3, transitionRestSec: 30, ttsOn: false, soundOn: false })
  location.reload()
})
await page.waitForTimeout(1500)

const body = () => page.locator('body').innerText()
const hasBeginBtn = async () => (await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).count()) > 0
const waitText = (re, timeout = 20000) =>
  page.waitForFunction((src) => new RegExp(src).test(document.body.innerText), re.source, { timeout })

// 进训练页
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(500)
await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(900)
let t = await body()
ok(/左侧/.test(t), '训练页显示「左侧」')
ok(await hasBeginBtn(), '第一组就绪态，有【开始】按钮')

// 点开始 → 3-2-1 → 5 秒计时
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(1000)
t = await body()
ok(!(await hasBeginBtn()), '点开始后进入倒计时，【开始】按钮消失')

// 等左侧到点：停在「时间到」，不自动换边
await waitText(/时 间 到/)
log('  左侧已到点')
t = await body()
ok(/第 1 \/ 2 组/.test(t), '左侧到点后停在「时间到」，组数没被推进')
ok(/点「完成」后自动开始右侧/.test(t), '时间到页给出「点完成后自动开始右侧」提示')
await page.waitForTimeout(3000) // 以前这里 2.5 秒会自动换边
t = await body()
ok(/时 间 到/.test(t), '等 3 秒也不自动换边')

// 点完成 → 右侧自动 3-2-1
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await waitText(/右侧/, 8000)
t = await body()
log(`  换边后: ${t.replace(/\n+/g, ' | ').slice(0, 110)}`)
ok(/右侧/.test(t), '点完成后换到右侧')

// 关键断言：换边后不需要再点开始，直接进 3-2-1
ok(!(await hasBeginBtn()), '换边后没有【开始】按钮 —— 已自动进入 3-2-1')

// 等右侧 3-2-1 + 5 秒计时走完
await waitText(/时 间 到/, 20000)
t = await body()
ok(/时 间 到/.test(t), '右侧计时已走完')

// 右侧到点 → 点完成 → 组间休息 2 秒 → 休息结束页
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await waitText(/休息结束/, 15000)
t = await body()
ok(/休息结束/.test(t), '右侧做完进入「休息结束」页')
const alarmBtn = page.locator('.btn.primary').filter({ hasText: '开始下一组' }).first()
ok((await alarmBtn.count()) > 0, '休息结束页有「开始下一组」按钮')
log(`  按钮文案: ${(await alarmBtn.innerText()).trim()}`)

// 点一下 → 只到就绪态，仍需手动点【开始】（这条路径本次不动）
await alarmBtn.click()
await page.waitForTimeout(800)
t = await body()
log(`  点完 0.8s 后: ${t.replace(/\n+/g, ' | ').slice(0, 110)}`)
ok(/左侧/.test(t), '第 2 组从左侧开始')
ok(await hasBeginBtn(), '休息结束只到就绪态，仍需手动点【开始】')

log(`[页面错误] ${errors.length ? errors.slice(0, 3).join(' || ') : '无'}`)
await browser.close()
