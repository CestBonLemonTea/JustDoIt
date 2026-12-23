/**
 * 免手控制（v1.16.2）端到端校验：
 * 用 Web 版 VoiceCommand 的 window.__voiceMock 模拟识别文本 / 按键，验证：
 * - 设置页开启语音控制、按键控制、跳过/换边二次确认（探测 → 授权 → 落盘）
 * - 按钮文案语音命令：开始 / 换边 / 下一组 / 跳过休息 / 暂停 / 继续 / 完成
 * - 休息阶段也监听（说「跳过休息」），但音量键在休息时放开
 * - 二次确认：换边、跳过本组先弹窗，取消不生效、确认才执行
 * - 「开始」后的回声守卫：同一句「开始下一组」里后半截「下一组」不会把刚开始的组直接完成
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

const makeExercise = (over) => ({
  id: 'ex-squat',
  order: 0,
  name: '哑铃保加利亚深蹲',
  tag: '训练',
  rawScheme: '10次×2组（每侧）',
  metric: 'reps',
  value: 10,
  unitLabel: '次',
  sets: 2,
  perSide: true,
  restSec: 30,
  restSecRaw: '30',
  restNeedsConfirm: false,
  leadInSec: 0,
  cues: '',
  substitutes: [],
  needsConfirm: [],
  ...over,
})

await page.evaluate(async (ex) => {
  const mod = await import('/src/domain/types.ts')
  const wk = await import('/src/domain/week.ts')
  const s = await import('/src/data/storage.ts')

  const plan = mod.emptyPlan('语音控制')
  const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
  day.isRestDay = false
  day.title = '语音'
  day.exercises = [ex]
  await s.storage.savePlans([plan], plan.id)
  const st = (await s.loadAll()).settings
  await s.storage.saveSettings({
    ...st,
    leadInSec: 0,
    transitionRestSec: 60,
    ttsOn: false,
    soundOn: false,
    voiceControlOn: false,
    keyControlOn: false,
    confirmSkipSwapOn: false,
  })
  location.reload()
}, makeExercise({}))
await page.waitForTimeout(1200)

const body = () => page.locator('body').innerText()
const listening = () => page.evaluate(() => window.__voiceMock?.isListening?.() ?? false)
const keyCapture = () => page.evaluate(() => window.__voiceMock?.isKeyCapture?.() ?? false)
const emit = async (text) => {
  await page.evaluate((t) => window.__voiceMock.emit(t), text)
  // 等过语音命令冷却 + 「开始」后的回声守卫（900 + 800），避免连续两条命令互相吞掉
  await page.waitForTimeout(1900)
}
const pressKey = async (text) => {
  await page.evaluate((t) => window.__voiceMock.pressKey(t), text)
  await page.waitForTimeout(500)
}

/* ----------------------------- 1. 设置页开启 ----------------------------- */
await page.evaluate(async () => {
  // 模拟真机环境：有原生壳 + 有离线模型
  window.Capacitor.isNativePlatform = () => true
  await import('/src/platform/voiceCommandWeb.ts')
  window.__voiceMock.setAvailable(true)
})
await page.waitForTimeout(200)

await page.locator('.tabbar button').filter({ hasText: '设置' }).first().click()
await page.waitForTimeout(400)
await page.locator('.list-link').filter({ hasText: '提醒' }).first().click()
await page.waitForTimeout(400)

const item = page.locator('.setting-item').filter({ hasText: '语音控制' }).first()
ok((await item.count()) === 1, '设置 → 提醒 里有「语音控制」开关')
ok((await item.locator('.toggle').getAttribute('aria-checked')) === 'false', '语音控制默认关闭')
await item.locator('.toggle').click()
await page.waitForTimeout(700)
ok((await item.locator('.toggle').getAttribute('aria-checked')) === 'true', '开启后开关打开')
ok(/语音控制已开启/.test(await body()), '给出开启提示')

const keyItem = page.locator('.setting-item').filter({ hasText: '音量键' }).first()
ok((await keyItem.count()) === 1, '有「音量键 / 耳机键控制」开关')
await keyItem.locator('.toggle').click()
await page.waitForTimeout(600)
ok((await keyItem.locator('.toggle').getAttribute('aria-checked')) === 'true', '按键控制开启')
ok(/按键控制已开启/.test(await body()), '给出按键开启提示')

const confirmItem = page.locator('.setting-item').filter({ hasText: '二次确认' }).first()
ok((await confirmItem.count()) === 1, '有「跳过 / 换边二次确认」开关')
ok((await confirmItem.locator('.toggle').getAttribute('aria-checked')) === 'false', '二次确认默认关闭')
await confirmItem.locator('.toggle').click()
await page.waitForTimeout(600)
ok((await confirmItem.locator('.toggle').getAttribute('aria-checked')) === 'true', '二次确认开启')
ok(/已开启二次确认/.test(await body()), '给出二次确认开启提示')

/* ----------------------------- 2. 训练页：语音 + 按键 + 二次确认 ----------------------------- */
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(500)
await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(900)

ok((await page.locator('.train').count()) === 1, '进入训练页')
ok((await listening()) === true, '就绪态开始监听')
ok((await keyCapture()) === true, '就绪态捕获音量键')
ok(/左侧/.test(await body()), '从左侧开始')
ok(/开\s*始/.test(await body()), '就绪态显示「开始」')

// 就绪态说「换边」不响应（还没做左侧）
await emit('换边')
ok(/左侧/.test(await body()), '就绪态说「换边」不响应')
ok(/开\s*始/.test(await body()), '仍停在就绪态')

// 二次确认：点「换边」先弹确认，取消不生效
await page.locator('.btn.secondary').filter({ hasText: '换边' }).first().click()
await page.waitForTimeout(350)
ok((await page.locator('.modal').count()) === 1, '点「换边」弹出二次确认')
ok(/换到右侧？/.test(await page.locator('.modal').innerText()), '确认框标题正确')
await page.locator('.modal .btn.secondary').filter({ hasText: '取消' }).first().click()
await page.waitForTimeout(350)
ok((await page.locator('.modal').count()) === 0, '取消后关闭确认框')
ok(/开\s*始/.test(await body()) && /左侧/.test(await body()), '取消后仍停在就绪态左侧')

// 就绪态说「开始」→ 开始本组
await emit('开始')
let t = await body()
ok(/进行中/.test(t), '就绪态说「开始」→ 开始本组')
ok(/已识别：开始/.test(t), '识别成功有提示：开始')

// 进行中说「换边」→ 换到右侧并自动开始
await emit('换边')
t = await body()
ok((await page.locator('.side-badge').innerText()).trim() === '右侧', '进行中说「换边」→ 换到右侧')
ok(/已识别：换边/.test(t), '换边有识别提示')
ok(/进行中/.test(t), '换边后右侧自动开始')

// 右侧说「下一组」→ 完成这一组 → 进入组间休息
await emit('下一组')
t = await body()
ok(/跳过休息/.test(t), '右侧说「下一组」→ 完成本组进入休息')
ok((await listening()) === true, '休息倒计时期间仍监听（为了听「跳过休息」）')
ok((await keyCapture()) === false, '休息倒计时期间放开音量键（照常调音量）')

// 休息中说「下一组」不响应
await emit('下一组')
t = await body()
ok(/跳过休息/.test(t), '休息倒计时中说「下一组」不跳过休息')

// 休息中说「跳过休息」→ 第 2 组就绪
await emit('跳过休息')
t = await body()
ok(/第 2 \/ 2 组/.test(t), '休息中说「跳过休息」→ 进入第 2 组')
ok(/已识别：跳过休息/.test(t), '跳过休息有识别提示')
ok((await listening()) === true, '进入下一组就绪态继续监听')
ok((await keyCapture()) === true, '进入下一组就绪态重新捕获音量键')

// 按键保底：就绪态按音量上（下一组）= 开始本组
await pressKey('下一组')
t = await body()
ok(/进行中/.test(t), '按音量上（下一组）→ 开始第 2 组')
ok(/已识别：下一组/.test(t), '按键识别有提示')

// 切到后台（模拟 hidden）停止监听 / 放开按键；回到前台恢复
await page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
})
await page.waitForTimeout(400)
ok((await listening()) === false, '切后台停止监听')
ok((await keyCapture()) === false, '切后台放开按键')
await page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
})
await page.waitForTimeout(500)
ok((await listening()) === true, '回前台恢复监听')
ok((await keyCapture()) === true, '回前台恢复按键捕获')

// 二次确认：点「跳过本组」先弹确认，取消不生效；再点确认才跳过
await page.locator('.btn.ghost').filter({ hasText: '跳过本组' }).first().click()
await page.waitForTimeout(350)
ok((await page.locator('.modal').count()) === 1, '点「跳过本组」弹出二次确认')
ok(/跳过本组？/.test(await page.locator('.modal').innerText()), '跳过本组确认框标题正确')
await page.locator('.modal .btn.secondary').filter({ hasText: '取消' }).first().click()
await page.waitForTimeout(350)
ok((await page.locator('.modal').count()) === 0, '取消后关闭确认框')
ok(/进行中/.test(await body()), '取消跳过后仍在进行中')

await page.locator('.btn.ghost').filter({ hasText: '跳过本组' }).first().click()
await page.waitForTimeout(350)
await page.locator('.modal .btn.danger').filter({ hasText: '确认跳过' }).first().click()
await page.waitForTimeout(500)
t = await body()
ok(/已跳过本组/.test(t), '确认后跳过本组并提示')
ok(/训练已结束/.test(t) && /50%/.test(t), '跳过最后一组后进入结果页（1/2 = 50%）')
ok((await listening()) === false, '结束后停止监听')
ok((await keyCapture()) === false, '结束后放开按键')

// 返回今日
await page.locator('.btn.primary').filter({ hasText: '返回今日' }).first().click()
await page.waitForTimeout(600)

/* ----------------------------- 3. 计时动作：暂停 / 继续 + 开始回声守卫 ----------------------------- */
await page.evaluate(async (ex) => {
  const mod = await import('/src/domain/types.ts')
  const wk = await import('/src/domain/week.ts')
  const s = await import('/src/data/storage.ts')
  const plan = mod.emptyPlan('计时')
  const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
  day.isRestDay = false
  day.title = '计时'
  day.exercises = [ex]
  await s.storage.savePlans([plan], plan.id)
  location.reload()
}, makeExercise({ id: 'ex-plank', name: '平板支撑', tag: '训练', rawScheme: '30秒×1组', metric: 'duration', value: 30, unitLabel: '秒', sets: 1, perSide: false }))
await page.waitForTimeout(1200)
await page.evaluate(async () => {
  window.Capacitor.isNativePlatform = () => true
  await import('/src/platform/voiceCommandWeb.ts')
  window.__voiceMock.setAvailable(true)
})
await page.waitForTimeout(200)

await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(900)
ok((await page.locator('.train').count()) === 1, '进入计时动作训练页')

// 开始 → 计时中；紧接着 1s 后补一句「下一组」应被回声守卫挡住
await page.evaluate(() => window.__voiceMock.emit('开始'))
await page.waitForTimeout(1000)
await page.evaluate(() => window.__voiceMock.emit('下一组'))
await page.waitForTimeout(500)
ok((await page.locator('.pause-pill').count()) === 1, '「开始」后 1s 内的「下一组」被回声守卫挡住，仍在计时中')
await page.waitForTimeout(1400)

// 暂停
await emit('暂停')
t = await body()
ok(/已暂停/.test(t), '说「暂停」→ 计时暂停')
ok(/已识别：暂停/.test(t), '暂停有识别提示')
ok(/继续/.test(await page.locator('.pause-pill').innerText()), '暂停按钮变成「继续」')

// 继续
await emit('继续')
t = await body()
ok(!/已暂停/.test(t), '说「继续」→ 恢复计时')
ok(/已识别：继续/.test(t), '继续有识别提示')
ok(/暂停/.test(await page.locator('.pause-pill').innerText()), '按钮变回「暂停」')

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await b.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
