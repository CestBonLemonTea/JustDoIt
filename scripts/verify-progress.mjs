/**
 * 训练页进度展示校验（v1.15.13）：
 * - 顶部显示当前段 + 第几个动作 + 已完成 x/y 组 · 百分比
 * - 分段进度条按热身/训练/拉伸分段，当前段高亮
 * - 完成率只按 done 算，跳过单独标灰
 * - 点击进度条展开今日动作清单，当前动作高亮、组圆点区分完成/跳过
 * - 轮转模式退化成整条并显示圈数；单动作显示第 x/y 组
 */
import { chromium } from 'playwright'

const BASE = process.env.BASE || 'http://127.0.0.1:5179/'
const EXE =
  'C:/Users/YJC/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'
const SHOTS = process.env.SHOTS || 'shots'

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

const mk = (id, name, tag, sets) => ({
  id,
  order: 0,
  name,
  tag,
  rawScheme: `10次×${sets}组`,
  metric: 'reps',
  value: 10,
  unitLabel: '次',
  sets,
  perSide: false,
  restSec: 30,
  restSecRaw: '30',
  restNeedsConfirm: false,
  leadInSec: 0,
  cues: '',
  substitutes: [],
  needsConfirm: [],
})

async function setup({ mode, exercises }) {
  await page.evaluate(
    async ({ mode, exercises }) => {
      const mod = await import('/src/domain/types.ts')
      const wk = await import('/src/domain/week.ts')
      const s = await import('/src/data/storage.ts')

      const plan = mod.emptyPlan('进度校验')
      plan.trainMode = mode
      const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
      day.isRestDay = false
      day.title = '进度'
      day.exercises = exercises.map((e, i) => ({ ...e, order: i }))
      await s.storage.savePlans([plan], plan.id)

      const st = (await s.loadAll()).settings
      await s.storage.saveSettings({
        ...st,
        leadInSec: 0,
        transitionRestSec: 60,
        ttsOn: false,
        soundOn: false,
      })
      location.reload()
    },
    { mode, exercises },
  )
  await page.waitForTimeout(1500)
}

async function enterTrain() {
  await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
  await page.waitForTimeout(500)
  await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
  await page.waitForTimeout(900)
}

const body = () => page.locator('body').innerText()
const clickBtn = async (cls, re) => {
  const sel = cls
    .split(/\s+/)
    .map((c) => `.${c}`)
    .join('')
  await page.locator(sel).filter({ hasText: re }).first().click()
  await page.waitForTimeout(500)
}

/* ----------------------------- 1. 顺序模式分段 ----------------------------- */
await setup({
  mode: 'sequence',
  exercises: [
    mk('w1', '开合跳', '热身', 1),
    mk('t1', '深蹲', '训练', 2),
    mk('t2', '俯卧撑', '训练', 1),
    mk('s1', '站姿拉伸', '拉伸', 1),
  ],
})
await enterTrain()

let title = (await page.locator('.head-title').innerText()).replace(/\s+/g, ' ')
let sub = await page.locator('.head-sub').innerText()
let labels = await page.locator('.seg-labels span').allInnerTexts()
log(`  title: ${title} | sub: ${sub} | labels: ${labels.join(' / ')}`)
ok(/热身 · 第 1\/4 个动作/.test(title), '顶部显示当前段 + 第 1/4 个动作')
ok(/已完成 0 \/ 5 组 · 0%/.test(sub), '统计口径：已完成 0 / 5 组 · 0%')
ok((await page.locator('.segbar .seg').count()) === 3, '进度条分成 3 段')
ok(labels.join('|') === '热身 0/1|训练 0/3|拉伸 0/1', '分段标签正确')
ok((await page.locator('.segbar .seg').first().getAttribute('class'))?.includes('current'), '当前段（热身）高亮')

// 热身期间点进度条：只展示热身部分
await page.locator('.progress-block').click()
await page.waitForTimeout(400)
ok((await page.locator('.plan-sheet h3').innerText()) === '热身动作清单', '热身期间清单标题为「热身动作清单」')
ok((await page.locator('.plan-row').count()) === 1, '热身期间只列 1 个热身动作')
let listText = await page.locator('.plan-list').innerText()
ok(/开合跳/.test(listText) && !/深蹲|俯卧撑|站姿拉伸/.test(listText), '热身清单不展示训练 / 拉伸动作')
ok(/已完成 0 \/ 1 组 · 0%/.test(await page.locator('.plan-sheet .desc').innerText()), '热身清单统计只看热身段')
await clickBtn('btn secondary', /关闭/)

await clickBtn('btn primary', /开\s*始/) // 开始热身
await clickBtn('btn success', /完\s*成/) // 完成热身
await page.waitForTimeout(300)
ok(/热身完成/.test(await body()), '热身→训练 仍进过渡休息')
await clickBtn('btn primary', /开始正式训练/) // 跳过过渡休息

title = (await page.locator('.head-title').innerText()).replace(/\s+/g, ' ')
sub = await page.locator('.head-sub').innerText()
labels = await page.locator('.seg-labels span').allInnerTexts()
log(`  title: ${title} | sub: ${sub} | labels: ${labels.join(' / ')}`)
ok(/训练 · 第 2\/4 个动作/.test(title), '切到训练段：训练 · 第 2/4 个动作')
ok(/已完成 1 \/ 5 组 · 20%/.test(sub), '完成热身 1 组后 20%')
ok(labels.join('|') === '热身 1/1|训练 0/3|拉伸 0/1', '分段标签随进度更新')
ok((await page.locator('.segbar .seg').nth(1).getAttribute('class'))?.includes('current'), '当前段切到训练')

await clickBtn('btn ghost', /跳过本组/) // 跳过深蹲第 1 组
await page.waitForTimeout(300)
sub = await page.locator('.head-sub').innerText()
const skipWidth = await page.locator('.segbar .seg-skip').first().evaluate((el) => el.style.width).catch(() => '')
log(`  sub: ${sub} | skip width: ${skipWidth}`)
ok(/已完成 1 \/ 5 组（跳过 1 组） · 20%/.test(sub), '跳过不计入完成率（仍 20%）')
ok(!!skipWidth && skipWidth !== '0%', '跳过的组在进度条里单独标灰')

await page.screenshot({ path: `${SHOTS}/progress-header.png` })

/* ----------------------------- 2. 动作清单（只看当前分段） ----------------------------- */
await page.locator('.progress-block').click()
await page.waitForTimeout(500)
const sheetTitle = await page.locator('.plan-sheet h3').innerText()
const desc = await page.locator('.plan-sheet .desc').innerText()
const rows = await page.locator('.plan-row').count()
const curName = await page.locator('.plan-row.current .plan-name').innerText()
const rowTexts = await page.locator('.plan-row').allInnerTexts()
listText = await page.locator('.plan-list').innerText()
const skippedDots = await page.locator('.plan-row .set-dot.skipped').count()
const doneDots = await page.locator('.plan-row .set-dot.done').count()
log(`  sheet title: ${sheetTitle} | desc: ${desc} | rows: ${rows} | current: ${curName}`)
ok(sheetTitle === '训练动作清单', '训练期间清单标题为「训练动作清单」')
ok(rows === 2, '训练期间只列 2 个训练动作')
ok(/深蹲/.test(listText) && /俯卧撑/.test(listText), '清单包含训练段动作')
ok(!/开合跳|站姿拉伸/.test(listText), '训练清单不展示热身 / 拉伸动作')
ok(/已完成 0 \/ 3 组（跳过 1 组） · 0%/.test(desc), '清单顶部统计只看训练段且口径一致')
ok(curName === '深蹲', '当前动作高亮（深蹲）')
ok(/当前/.test(rowTexts[0]), '当前行动作带「当前」标记')
ok(doneDots === 0, '训练段尚无完成组，不显示实心圆点')
ok(skippedDots === 1, '跳过的组显示灰色圆点')
await page.screenshot({ path: `${SHOTS}/progress-list.png` })

await clickBtn('btn secondary', /关闭/)
ok((await page.locator('.plan-sheet').count()) === 0, '关闭清单后浮层消失')

/* ----------------------------- 3. 轮转模式 ----------------------------- */
await setup({
  mode: 'circuit',
  exercises: [mk('w1', '开合跳', '热身', 1), mk('t1', '深蹲', '训练', 2), mk('t2', '俯卧撑', '训练', 1)],
})
await enterTrain()
title = (await page.locator('.head-title').innerText()).replace(/\s+/g, ' ')
sub = await page.locator('.head-sub').innerText()
log(`  circuit title: ${title} | sub: ${sub}`)
ok(/轮转 · 第 1 \/ 2 圈/.test(title), '轮转模式显示「第 1 / 2 圈」')
ok((await page.locator('.segbar .seg').count()) === 1, '轮转模式退化成整条进度')
ok((await page.locator('.seg-labels span').count()) === 0, '轮转模式不显示分段标签')
ok(/已完成 0 \/ 4 组 · 0%/.test(sub), '轮转模式统计正确')
await page.locator('.progress-block').click()
await page.waitForTimeout(400)
ok((await page.locator('.plan-row').count()) === 3, '轮转模式清单仍按动作列出')
await clickBtn('btn secondary', /关闭/)

/* ----------------------------- 4. 单动作（单练） ----------------------------- */
await setup({
  mode: 'sequence',
  exercises: [mk('t1', '俯卧撑', '训练', 3)],
})
await enterTrain()
title = (await page.locator('.head-title').innerText()).replace(/\s+/g, ' ')
sub = await page.locator('.head-sub').innerText()
log(`  single title: ${title} | sub: ${sub}`)
ok(/第 1 \/ 3 组/.test(title), '单动作直接显示「第 1 / 3 组」')
ok((await page.locator('.segbar .seg').count()) === 1, '单动作进度条为整条')
ok((await page.locator('.seg-labels span').count()) === 0, '单动作不显示分段标签')
ok(/已完成 0 \/ 3 组 · 0%/.test(sub), '单动作统计正确')

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await b.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
