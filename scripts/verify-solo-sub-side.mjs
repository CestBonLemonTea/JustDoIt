/**
 * 「周计划 → 替换方案 → 单练」这条路径也要能识别分侧。
 *
 * 曾经这里 perSide 被写死成 false：整组替换进去会分左右，
 * 但单独练这个替换方案就不分，同一个动作两套表现。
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

await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const wk = await import('/src/domain/week.ts')
  const s = await import('/src/data/storage.ts')

  const plan = mod.emptyPlan('单练替换')
  const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
  day.isRestDay = false
  day.title = '单练替换'
  day.exercises = [
    {
      id: 'ex-1',
      order: 0,
      name: '罗马尼亚硬拉',
      tag: '训练',
      rawScheme: '12次×3组',
      metric: 'reps',
      value: 12,
      unitLabel: '次',
      sets: 3,
      perSide: false,
      restSec: 60,
      restSecRaw: '60',
      restNeedsConfirm: false,
      leadInSec: 0,
      cues: '',
      substitutes: [
        {
          label: '居家',
          name: '扶墙单腿RDL',
          metric: 'reps',
          value: 12,
          unitLabel: '次',
          sets: 3,
          restSec: 60,
          perSide: true,
          rawText: '居家替换：扶墙单腿RDL 12次×3组',
        },
      ],
      needsConfirm: [],
    },
  ]
  await s.storage.savePlans([plan], plan.id)
  const st = (await s.loadAll()).settings
  await s.storage.saveSettings({ ...st, leadInSec: 0, ttsOn: false, soundOn: false })
  location.reload()
})
await page.waitForTimeout(1500)

const body = () => page.locator('body').innerText()
const badge = () => page.locator('.side-badge').count()

// 周计划 → 今天 → 展开动作 → 替换方案的「单练」
await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(600)
await page.locator('.week-card').last().click()
await page.waitForTimeout(800)
await page.getByText('罗马尼亚硬拉', { exact: true }).first().click()
await page.waitForTimeout(600)

const soloBtn = page.locator('.solo-mini').filter({ hasText: '单练' }).first()
ok((await soloBtn.count()) > 0, '替换方案行有「单练」按钮')
await soloBtn.click()
await page.waitForTimeout(1200)

let t = await body()
log(`  单练页: ${t.replace(/\n+/g, ' | ').slice(0, 120)}`)
ok(/扶墙单腿RDL/.test(t), '单练的是替换方案（扶墙单腿RDL）')
ok((await badge()) === 1, '显示侧别胶囊（分左右）')
ok(/左侧/.test(t), '首侧是「左侧」')
ok((await page.locator('.btn.secondary').filter({ hasText: '换边' }).count()) === 1, '有「换边」按钮')

// 左侧做完 → 点完成 → 右侧
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(600)
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(900)
t = await body()
ok(/右侧/.test(t), '点完成后换到右侧')
ok((await badge()) === 1, '换边后标识仍在')

log(`\n页面报错: ${errors.length ? errors.slice(0, 2).join(' | ') : '无'}`)
await b.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
