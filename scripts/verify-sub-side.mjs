/**
 * 每侧动作替换成「不分侧」的动作后，界面不能再分左右：
 * 侧别胶囊消失、换边按钮消失、完成一次就推进。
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

  const plan = mod.emptyPlan('替换侧别')
  const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
  day.isRestDay = false
  day.title = '替换侧别'
  day.exercises = [
    {
      id: 'ex-1',
      order: 0,
      name: '侧平板支撑',
      tag: '训练',
      rawScheme: '5次×2组（每侧）',
      metric: 'reps',
      value: 5,
      unitLabel: '次',
      sets: 2,
      perSide: true,
      restSec: 5,
      restSecRaw: '5',
      restNeedsConfirm: false,
      leadInSec: 0,
      cues: '',
      substitutes: [
        {
          label: '居家',
          name: '平板支撑',
          metric: 'reps',
          value: 8,
          unitLabel: '次',
          sets: 2,
          restSec: 5,
          perSide: false,
          rawText: '居家替换：平板支撑 8次×2组',
        },
        {
          label: '出门',
          name: '单臂划船',
          metric: 'reps',
          value: 10,
          unitLabel: '次',
          sets: 2,
          restSec: 5,
          perSide: true,
          rawText: '出门替换：单臂划船 10次×2组（每侧）',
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

await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(500)
await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(800)

const body = () => page.locator('body').innerText()
const badge = () => page.locator('.side-badge').count()
const sideBtn = () => page.locator('.btn.secondary').filter({ hasText: '换边' }).count()

log('\n[替换前]')
ok((await badge()) === 1, '每侧动作显示侧别胶囊')
ok((await sideBtn()) === 1, '有「换边」按钮')
ok(/左侧/.test(await body()), '显示「左侧」')

log('\n[换成平板支撑（不分侧）]')
await page.locator('.pill').filter({ hasText: '替换' }).first().click()
await page.waitForTimeout(400)
await page.locator('.sheet-item').filter({ hasText: '平板支撑' }).first().click()
await page.waitForTimeout(700)
let t = await body()
ok(/平板支撑/.test(t), '动作名已变成平板支撑')
ok((await badge()) === 0, '侧别胶囊消失')
ok((await sideBtn()) === 0, '「换边」按钮消失')
ok(!/左侧|右侧/.test(t), '页面上不再出现左右侧')

log('\n[再换成单臂划船（分侧）]')
await page.locator('.pill').filter({ hasText: '替换' }).first().click()
await page.waitForTimeout(400)
await page.locator('.sheet-item').filter({ hasText: '单臂划船' }).first().click()
await page.waitForTimeout(700)
ok(/单臂划船/.test(t = await body()), '动作名已变成单臂划船')
ok((await badge()) === 1, '侧别胶囊回来了')
ok((await sideBtn()) === 1, '「换边」按钮回来了')

log('\n[换回原动作]')
await page.locator('.pill').filter({ hasText: '替换' }).first().click()
await page.waitForTimeout(400)
await page.locator('.sheet-item').filter({ hasText: '还原' }).first().click()
await page.waitForTimeout(700)
ok(/侧平板支撑/.test(t = await body()), '动作名恢复成侧平板支撑')
ok((await badge()) === 1, '侧别胶囊仍在')

log(`\n页面报错: ${errors.length ? errors.slice(0, 2).join(' | ') : '无'}`)
await b.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
