/**
 * 端到端测试：冒烟 / 正向 / 反向 / 异常
 * 用法：node scripts/e2e.mjs            （默认打 http://127.0.0.1:5178/）
 *      BASE_URL=https://... node scripts/e2e.mjs
 *
 * 每个用例独立 context，避免互相污染；失败自动截图到 .tmp/e2e-fail/。
 */
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5178/'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, '.tmp')
const FAIL_DIR = `${OUT}/e2e-fail`
const SHOT_DIR = `${OUT}/shots`
fs.mkdirSync(FAIL_DIR, { recursive: true })
fs.mkdirSync(SHOT_DIR, { recursive: true })

/**
 * 用例要传一个 GIF 验证「底图不收 GIF」的拦截逻辑。
 * 自己造一个最小合法 GIF（1×1），不要依赖仓库里某个外部素材 ——
 * 之前这里是直接 setInputFiles(`${OUT}/test.gif`)，文件不在就 ENOENT，
 * 换台机器 / 清过 .tmp 就跑不起来。
 */
const GIF_FIXTURE = `${OUT}/test.gif`
if (!fs.existsSync(GIF_FIXTURE)) {
  fs.writeFileSync(
    GIF_FIXTURE,
    Buffer.from('47494638396101000100800000000000ffffff21f9040100000000002c00000000010001000002024401003b', 'hex'),
  )
}

const EXEC = process.env.CHROME_PATH || undefined

// 每天都有同一套动作：用例不依赖「今天星期几」
const DAYS = ['一', '二', '三', '四', '五', '六', '日']
const PLAN_LEGS = DAYS.map(
  (d) => `# 周${d}：腿日
### 训练
| 动作名称 | 方案 | 休息（s） | 动作要领与注意事项 | 临时替换方案 |
|---|---|---|---|---|
| 深蹲 | 10次×2组 | 5 | 下放3秒 | |
| 平板支撑 | 5秒×2组 | 5 | 收紧肚子 | |
`,
).join('\n')
const PLAN_ONE = DAYS.map(
  (d) => `# 周${d}：单动作
### 训练
| 动作名称 | 方案 | 休息（s） |
|---|---|---|
| 深蹲 | 10次×2组 | 5 |
`,
).join('\n')

const results = []
let browser

async function newPage({ init } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
    locale: 'zh-CN',
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|404/i.test(m.text())) errors.push(m.text())
  })
  if (init) await page.addInitScript(init)
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 })
  await page.waitForTimeout(600)
  return { ctx, page, errors }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

async function test(name, fn) {
  const t0 = Date.now()
  try {
    await fn()
    results.push({ name, ok: true, ms: Date.now() - t0 })
    console.log(`  ✓ ${name} (${Date.now() - t0}ms)`)
  } catch (e) {
    results.push({ name, ok: false, err: e.message, ms: Date.now() - t0 })
    console.log(`  ✗ ${name} — ${e.message}`)
  }
}

/** 通过粘贴 markdown 导入 */
async function confirmDialog(page, label) {
  await page.locator('.modal').waitFor({ state: 'visible', timeout: 8000 })
  await page.getByRole('button', { name: label }).click()
  await page.waitForTimeout(700)
}

async function importByPaste(page, md, { confirmLabel = '确认覆盖' } = {}) {
  await page.getByRole('button', { name: '导入训练计划' }).click()
  await page.waitForTimeout(250)
  await page.getByRole('button', { name: '粘贴 Markdown 文本' }).click()
  await page.waitForTimeout(200)
  await page.locator('.modal textarea').fill(md)
  await page.getByRole('button', { name: '解析' }).click()
  await page.waitForTimeout(500)
  // 弹窗可能在点击瞬间就弹出，导致这次点击被判"被遮挡"，忽略即可
  await page.getByRole('button', { name: '确认导入' }).click({ timeout: 4000 }).catch(() => {})
  await page.waitForTimeout(250)
  await confirmDialog(page, confirmLabel)
}

async function gotoToday(page) {
  await page.locator('.tabbar button', { hasText: '今日' }).click()
  await page.waitForTimeout(400)
}

async function trainOneSet(page) {
  await page.getByRole('button', { name: /开始训练|继续训练/ }).click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: '开 始' }).click()
  await page.waitForTimeout(3800)
  await page.getByRole('button', { name: '完 成' }).click()
  await page.waitForTimeout(500)
}

// ---------------------------------------------------------------- 用例

async function smoke() {
  console.log('\n[冒烟]')
  await test('首屏加载无 JS 报错，4 个 tab 就位', async () => {
    const { ctx, page, errors } = await newPage()
    assert((await page.locator('.app').count()) === 1, '应用根节点缺失')
    const tabs = await page.locator('.tabbar button').allInnerTexts()
    assert(tabs.length === 4, `tab 数量应为 4，实际 ${tabs.length}`)
    assert(tabs.join().includes('历史'), '缺少历史 tab')
    assert(errors.length === 0, `控制台报错：${errors[0]}`)
    await page.screenshot({ path: `${SHOT_DIR}/e2e-smoke.png` })
    await ctx.close()
  })

  await test('空态给出导入引导', async () => {
    const { ctx, page } = await newPage()
    assert(await page.getByRole('button', { name: '导入训练计划' }).isVisible(), '空态缺少导入按钮')
    await ctx.close()
  })
}

async function positive() {
  console.log('\n[正向]')

  await test('导入示例计划 → 周计划 7 天且动作数正确', async () => {
    const { ctx, page } = await newPage()
    await page.getByRole('button', { name: '导入训练计划' }).click()
    await page.waitForTimeout(250)
    await page.getByRole('button', { name: '载入示例计划' }).click()
    await page.waitForTimeout(700)
    const card = await page.locator('.card').first().innerText()
    assert(/7 天/.test(card), `预览应显示 7 天：${card}`)
    await page.getByRole('button', { name: '确认导入' }).click({ timeout: 4000 }).catch(() => {})
    await page.waitForTimeout(250)
    await confirmDialog(page, '确认覆盖')
    assert((await page.locator('.week-card').count()) === 7, '周计划应有 7 张卡')
    const mon = await page.locator('.week-card').first().innerText()
    assert(/\d+ 个动作/.test(mon), `周卡缺少动作数：${mon}`)
    await ctx.close()
  })

  await test('训练闭环：完成 1 组 → 退出 → 今日进度 25%', async () => {
    const { ctx, page } = await newPage()
    await importByPaste(page, PLAN_LEGS)
    await gotoToday(page)
    await trainOneSet(page)
    assert((await page.locator('.train').count()) === 1, '未进入训练页')
    // 退出（右上角）
    await page.locator('[aria-label="退出"]').click()
    await page.waitForTimeout(400)
    await page.locator('.modal .btn.primary').click({ timeout: 8000 })
    await page.waitForTimeout(700)
    const pct = await page.locator('.today-percent').innerText()
    assert(pct === '25%', `进度应为 25%，实际 ${pct}`)
    await ctx.close()
  })

  await test('历史页统计与记录正确', async () => {
    const { ctx, page } = await newPage()
    await importByPaste(page, PLAN_LEGS)
    await gotoToday(page)
    await trainOneSet(page)
    await page.locator('[aria-label="退出"]').click()
    await page.waitForTimeout(300)
    await page.locator('.modal .btn.primary').click()
    await page.waitForTimeout(600)
    await page.locator('.tabbar button', { hasText: '历史' }).click()
    await page.waitForTimeout(700)
    const stats = await page.locator('.stat-grid').innerText()
    assert(/训练次数/.test(stats), '统计卡缺失')
    assert((await page.locator('.history-item').count()) >= 1, '记录列表为空')
    await page.screenshot({ path: `${SHOT_DIR}/e2e-history.png` })
    await ctx.close()
  })

  await test('方案库：新建 → 切换 → 删除', async () => {
    const { ctx, page } = await newPage()
    await importByPaste(page, PLAN_LEGS)
    await page.locator('.tabbar button', { hasText: '设置' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: /数据与方案/ }).click()
    await page.waitForTimeout(300)
    await page.getByRole('button', { name: /方案库/ }).click()
    await page.waitForTimeout(400)
    const before = await page.locator('.plan-card').count()
    await page.getByRole('button', { name: '+ 空白方案' }).click()
    await page.waitForTimeout(600)
    assert((await page.locator('.plan-card').count()) === before + 1, '新建方案失败')
    await page.locator('.plan-card').first().getByRole('button', { name: '切换' }).click()
    await page.waitForTimeout(600)
    assert((await page.locator('.plan-badge').innerText()) === '使用中', '切换后徽标未更新')
    await page.locator('.plan-card').first().getByRole('button', { name: '删除' }).click()
    await page.waitForTimeout(400)
    await page.locator('.modal .btn.danger').click()
    await page.waitForTimeout(600)
    assert((await page.locator('.plan-card').count()) === before, '删除后数量不对')
    await ctx.close()
  })

  await test('个性化：换主题 + 上传底图生效', async () => {
    const { ctx, page } = await newPage()
    await page.locator('.tabbar button', { hasText: '设置' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: /^外观/ }).click()
    await page.waitForTimeout(400)
    const before = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    )
    await page.locator('.theme-swatch', { hasText: '深海蓝' }).click()
    await page.waitForTimeout(400)
    const after = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    )
    assert(before !== after, `主题色未变化：${before} → ${after}`)
    await page.locator('input[type=file][accept^="image/png"]').setInputFiles(`${OUT}/bg.png`)
    await page.waitForTimeout(900)
    assert((await page.locator('.app.has-bg').count()) === 1, '底图未生效')
    await ctx.close()
  })

  await test('导出备份 → 再合并导入，数据不丢', async () => {
    const { ctx, page } = await newPage()
    await importByPaste(page, PLAN_LEGS)
    await page.locator('.tabbar button', { hasText: '设置' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: /数据与方案/ }).click()
    await page.waitForTimeout(400)
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: /导出训练数据/ }).click(),
    ])
    const file = `${OUT}/e2e-backup.json`
    await dl.saveAs(file)
    const json = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert(json.app === 'justdoit', '导出文件缺少 app 标识')
    assert(Array.isArray(json.plans) && json.plans.length >= 1, '导出文件没有方案')

    await page.locator('input[type=file][accept*="json"]').setInputFiles(file)
    await page.waitForTimeout(600)
    assert(await page.locator('.modal').isVisible(), '导入弹窗未出现')
    await page.getByRole('button', { name: '合并导入' }).click()
    await page.waitForTimeout(800)
    const toast = await page.locator('.toast').innerText()
    assert(/新增 0 个方案/.test(toast), `重复导入应跳过，实际提示：${toast}`)
    await ctx.close()
  })
}

async function negative() {
  console.log('\n[反向]')

  await test('导入格式不对的 Markdown → 明确报错，不崩溃', async () => {
    const { ctx, page, errors } = await newPage()
    await page.getByRole('button', { name: '导入训练计划' }).click()
    await page.waitForTimeout(250)
    await page.getByRole('button', { name: '粘贴 Markdown 文本' }).click()
    await page.waitForTimeout(200)
    await page.locator('.modal textarea').fill('随便写点什么，没有表格也没有标题')
    await page.getByRole('button', { name: '解析' }).click()
    await page.waitForTimeout(600)
    const toast = await page.locator('.toast').innerText().catch(() => '')
    assert(toast.length > 0, '没有给出错误提示')
    assert(errors.length === 0, `不应抛异常：${errors[0]}`)
    await ctx.close()
  })

  await test('底图传 GIF → 被拒绝', async () => {
    const { ctx, page } = await newPage()
    await page.locator('.tabbar button', { hasText: '设置' }).click()
    await page.waitForTimeout(300)
    await page.getByRole('button', { name: /^外观/ }).click()
    await page.waitForTimeout(400)
    await page.locator('input[type=file][accept^="image/png"]').setInputFiles(`${OUT}/test.gif`)
    await page.waitForTimeout(800)
    const toast = await page.locator('.toast').innerText()
    assert(/静态图片/.test(toast), `提示不对：${toast}`)
    await ctx.close()
  })

  await test('GIF 超过 15MB → 被拒绝', async () => {
    const { ctx, page } = await newPage()
    await page.locator('.tabbar button', { hasText: '设置' }).click()
    await page.waitForTimeout(300)
    await page.getByRole('button', { name: /^外观/ }).click()
    await page.waitForTimeout(400)
    await page.locator('input[type=file][accept="image/gif"]').setInputFiles(`${OUT}/big.gif`)
    await page.waitForTimeout(900)
    const toast = await page.locator('.toast').innerText()
    assert(/15MB/.test(toast), `提示不对：${toast}`)
    await ctx.close()
  })

  await test('全部跳过 → 完成率 0%，不计入完成', async () => {
    const { ctx, page } = await newPage()
    await importByPaste(page, PLAN_ONE)
    await gotoToday(page)
    await page.getByRole('button', { name: /开始训练|继续训练/ }).click()
    await page.waitForTimeout(400)
    for (let i = 0; i < 2; i++) {
      const skip = page.getByRole('button', { name: '跳过本组' })
      if (await skip.count()) {
        await skip.click()
        await page.waitForTimeout(400)
      }
    }
    await page.waitForTimeout(600)
    const pct = await page.locator('.result .percent').innerText()
    assert(pct === '0%', `应为 0%，实际 ${pct}`)
    const title = await page.locator('.result .title').innerText()
    assert(/未完成/.test(title), `标题不对：${title}`)
    await ctx.close()
  })

  await test('只有一个方案时不给删除入口', async () => {
    const { ctx, page } = await newPage()
    await importByPaste(page, PLAN_ONE)
    await page.locator('.tabbar button', { hasText: '设置' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: /数据与方案/ }).click()
    await page.waitForTimeout(300)
    await page.getByRole('button', { name: /方案库/ }).click()
    await page.waitForTimeout(400)
    assert((await page.locator('.plan-card').count()) === 1, '应只有一个方案')
    assert((await page.getByRole('button', { name: '删除' }).count()) === 0, '不应出现删除按钮')
    await ctx.close()
  })
}

async function exception() {
  console.log('\n[异常]')

  await test('存储里是残缺方案（缺 days）→ 仍能启动', async () => {
    const { ctx, page, errors } = await newPage({
      init: () => {
        localStorage.setItem('justdoit:plans', JSON.stringify([{ id: 'bad', name: '坏方案' }]))
        localStorage.setItem('justdoit:activePlanId', JSON.stringify('bad'))
      },
    })
    assert((await page.locator('.app').count()) === 1, '应用未渲染')
    await page.locator('.tabbar button', { hasText: '周计划' }).click()
    await page.waitForTimeout(500)
    assert((await page.locator('.week-card').count()) === 7, '残缺方案应被补齐为 7 天')
    assert(errors.length === 0, `不应报错：${errors[0]}`)
    await ctx.close()
  })

  await test('存储里是非法 JSON → 回退默认，不白屏', async () => {
    const { ctx, page, errors } = await newPage({
      init: () => {
        localStorage.setItem('justdoit:plans', '{这不是JSON')
        localStorage.setItem('justdoit:settings', 'broken')
      },
    })
    assert((await page.locator('.app').count()) === 1, '应用未渲染')
    assert((await page.getByRole('button', { name: '导入训练计划' }).count()) === 1, '未回退到空态')
    assert(errors.length === 0, `不应报错：${errors[0]}`)
    await ctx.close()
  })

  await test('导入非本应用的备份文件 → 拒绝并提示', async () => {
    const { ctx, page } = await newPage()
    const bad = `${OUT}/e2e-bad.json`
    fs.writeFileSync(bad, JSON.stringify({ app: 'other-app', plans: [] }))
    await page.locator('.tabbar button', { hasText: '设置' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: /数据与方案/ }).click()
    await page.waitForTimeout(300)
    await page.locator('input[type=file][accept*="json"]').setInputFiles(bad)
    await page.waitForTimeout(700)
    const toast = await page.locator('.toast').innerText()
    assert(/JustDoIt/.test(toast), `提示不对：${toast}`)
    assert((await page.locator('.modal').count()) === 0, '不应打开导入弹窗')
    await ctx.close()
  })

  await test('设置越界（重置时间 99 点）→ 夹回 23 点', async () => {
    const { ctx, page } = await newPage({
      init: () => {
        localStorage.setItem('justdoit:settings', JSON.stringify({ weekResetHour: 99 }))
      },
    })
    await page.locator('.tabbar button', { hasText: '周计划' }).click()
    await page.waitForTimeout(500)
    const tag = await page.locator('.reset-tag').innerText()
    assert(/23:00/.test(tag), `应夹到 23:00，实际 ${tag}`)
    await ctx.close()
  })

  await test('训练中弹窗被阶段切换打断 → 弹窗仍在（回归）', async () => {
    const { ctx, page } = await newPage()
    await importByPaste(page, PLAN_ONE)
    await gotoToday(page)
    await page.getByRole('button', { name: /开始训练|继续训练/ }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: '开 始' }).click()
    await page.waitForTimeout(3800)
    await page.getByRole('button', { name: '完 成' }).click()
    await page.waitForTimeout(400)
    await page.locator('[aria-label="退出"]').click()
    await page.waitForTimeout(300)
    // 等休息 5 秒走到点，弹窗不应消失
    await page.waitForTimeout(5600)
    assert(await page.locator('.modal').isVisible(), '休息到点后弹窗被卸载了')
    await ctx.close()
  })
}

// ---------------------------------------------------------------- 运行

browser = await chromium.launch(EXEC ? { executablePath: EXEC } : {})
try {
  await smoke()
  await positive()
  await negative()
  await exception()
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n===== 结果：${results.length - failed.length}/${results.length} 通过 =====`)
if (failed.length) {
  failed.forEach((f) => console.log(`  ✗ ${f.name}\n    ${f.err}`))
  process.exitCode = 1
}
