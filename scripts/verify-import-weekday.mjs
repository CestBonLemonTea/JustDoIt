/**
 * 导入模板含「周八 / 周九 / 周十」时的端到端校验：
 * - 全部都是超范围星期 → 给出明确错误，不会导入成功；
 * - 合法星期 + 超范围星期混合 → 合法天正常导入，超范围天被忽略并在预览里给出警告，
 *   不会被静默并入周一或上一天。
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
await page.waitForTimeout(1200)

const body = () => page.locator('body').innerText()

const paste = async (md) => {
  await page.locator('.btn.secondary').filter({ hasText: '粘贴 Markdown 文本' }).click()
  await page.waitForTimeout(400)
  await page.locator('textarea').fill(md)
  await page.locator('.modal-actions .btn.primary').filter({ hasText: '解析' }).click()
  await page.waitForTimeout(500)
}

// 进入导入页（空方案首页的「导入训练计划」）
await page.locator('.btn.primary').filter({ hasText: '导入训练计划' }).click()
await page.waitForTimeout(600)
ok(/选择来源/.test(await body()), '进入导入向导第一步')

/* ----------------------------- 1. 只有周八/九/十 ----------------------------- */
const onlyBad = [
  '# 周八：加练',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 周八动作 | 10次×2组 | 60 |',
  '# 周九：加练',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 周九动作 | 10次×2组 | 60 |',
  '# 周十：加练',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 周十动作 | 10次×2组 | 60 |',
].join('\n')
await paste(onlyBad)
let t = await body()
ok(/超出每周 7 天/.test(t), '全是周八/九/十时明确提示超出每周 7 天')
ok(/选择来源/.test(t), '全部超范围时不会进入预览 / 导入成功')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/import-weekday-1-error.png' })

/* ----------------------------- 2. 合法 + 超范围混合 ----------------------------- */
const mixed = [
  '# 周一：推日',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 卧推 | 10次×3组 | 60 |',
  '# 周八：加练',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 周八动作 | 10次×2组 | 60 |',
  '# 周九：加练',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 周九动作 | 10次×2组 | 60 |',
  '# 周十：加练',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 周十动作 | 10次×2组 | 60 |',
  '# 周二：拉日',
  '### 训练',
  '| 动作名称 | 方案 | 休息（s） |',
  '|---|---|---|',
  '| 划船 | 10次×3组 | 60 |',
].join('\n')
await paste(mixed)
t = await body()
ok(/导入预览/.test(t), '混合内容进入导入预览')
ok(/2 天 · 2 个动作/.test(t), '只识别合法两天、两个动作')
ok(/周八.*超出每周 7 天/.test(t) && /周九.*超出每周 7 天/.test(t) && /周十.*超出每周 7 天/.test(t), '预览列出三条超范围警告')
ok(/卧推/.test(t) && /划船/.test(t), '合法动作都在预览里')
ok(!/周八动作|周九动作|周十动作/.test(t), '超范围动作不出现在预览里')
ok(!/周八：加练/.test(t), '周八不会被显示成某一天')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/import-weekday-2-preview.png' })

await page.locator('.btn.primary').filter({ hasText: '确认导入' }).click()
await page.waitForTimeout(500)
await page.locator('.modal-actions .btn.primary').filter({ hasText: '确认覆盖' }).click()
await page.waitForTimeout(1000)

const planInfo = await page.evaluate(async () => {
  const s = await import('/src/data/storage.ts')
  const all = await s.loadAll()
  return all.plans[0].days.map((d) => ({
    weekday: d.weekday,
    title: d.title,
    exercises: d.exercises.map((e) => e.name),
  }))
})
log(`  导入后的周计划: ${JSON.stringify(planInfo)}`)
const withEx = planInfo.filter((d) => d.exercises.length > 0)
ok(withEx.length === 2, '周计划里只有两天有动作')
ok(withEx[0].weekday === 1 && withEx[0].exercises.join() === '卧推', '周一只有卧推，没混入周八动作')
ok(withEx[1].weekday === 2 && withEx[1].exercises.join() === '划船', '周二只有划船')
ok(!JSON.stringify(planInfo).includes('周八动作'), '周八/九/十内容没有写进方案')

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await browser.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
