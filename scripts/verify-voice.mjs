/**
 * 语音控制（v1.16）端到端校验：
 * 用 Web 版 VoiceCommand 的 window.__voiceMock 模拟识别文本，验证：
 * - 设置页开启语音控制（探测 → 授权 → 落盘）
 * - 训练页在可推进阶段自动开始监听，休息倒计时停止监听
 * - 「换边」只在每侧动作左侧、进行中/时间到生效
 * - 「下一组」在就绪态开始、进行中完成、休息倒计时不响应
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

  const plan = mod.emptyPlan('语音控制')
  const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
  day.isRestDay = false
  day.title = '语音'
  day.exercises = [
    {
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
    },
  ]
  await s.storage.savePlans([plan], plan.id)
  const st = (await s.loadAll()).settings
  await s.storage.saveSettings({
    ...st,
    leadInSec: 0,
    transitionRestSec: 60,
    ttsOn: false,
    soundOn: false,
    voiceControlOn: false,
  })
  location.reload()
})
await page.waitForTimeout(1200)

const body = () => page.locator('body').innerText()
const listening = () => page.evaluate(() => window.__voiceMock?.isListening?.() ?? false)
const keyCapture = () => page.evaluate(() => window.__voiceMock?.isKeyCapture?.() ?? false)
const emit = async (text) => {
  await page.evaluate((t) => window.__voiceMock.emit(t), text)
  // 等过 1.2s 命令冷却，避免连续两条命令互相吞掉
  await page.waitForTimeout(1400)
}

/* ----------------------------- 1. 设置页开启 ----------------------------- */
await page.evaluate(async () => {
  // 模拟真机环境：有原生壳 + 有识别引擎
  window.Capacitor.isNativePlatform = () => true
  const m = await import('/src/platform/voiceCommandWeb.ts')
  window.__voiceMock = window.__voiceMock || {}
  const mod = await import('/src/platform/voiceCommandWeb.ts')
  // 模块加载后 devHost 才会挂上 __voiceMock；等一帧再设置可用
  void m
  void mod
})
await page.waitForTimeout(200)
await page.evaluate(async () => {
  await import('/src/platform/voiceCommandWeb.ts')
  window.__voiceMock.setAvailable(true)
})

await page.locator('.tabbar button').filter({ hasText: '设置' }).first().click()
await page.waitForTimeout(400)
await page.locator('.list-link').filter({ hasText: '提醒' }).first().click()
await page.waitForTimeout(400)

const item = page.locator('.setting-item').filter({ hasText: '语音控制' }).first()
ok((await item.count()) === 1, '设置 → 提醒 里有「语音控制」开关')
ok((await item.locator('.toggle').getAttribute('aria-checked')) === 'false', '默认关闭')
await item.locator('.toggle').click()
await page.waitForTimeout(700)
ok((await item.locator('.toggle').getAttribute('aria-checked')) === 'true', '开启后开关打开')
ok(/语音控制已开启/.test(await body()), '给出开启提示')

// 音量键 / 耳机键保底开关（不需要权限）
const keyItem = page.locator('.setting-item').filter({ hasText: '音量键' }).first()
ok((await keyItem.count()) === 1, '设置 → 提醒 里有「音量键 / 耳机键控制」开关')
ok((await keyItem.locator('.toggle').getAttribute('aria-checked')) === 'false', '按键控制默认关闭')
await keyItem.locator('.toggle').click()
await page.waitForTimeout(600)
ok((await keyItem.locator('.toggle').getAttribute('aria-checked')) === 'true', '按键控制开启')
ok(/按键控制已开启/.test(await body()), '给出按键开启提示')

/* ----------------------------- 2. 训练页语音推进 ----------------------------- */
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(500)
await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(900)

ok((await page.locator('.train').count()) === 1, '进入训练页')
ok((await listening()) === true, '就绪态开始监听')
ok((await keyCapture()) === true, '就绪态捕获音量键')
ok(/左侧/.test(await body()), '从左侧开始')

// 就绪态说「换边」不响应（还没做左侧）
await emit('换边')
ok(/左侧/.test(await body()), '就绪态说「换边」不响应')
ok(/开\s*始/.test(await body()), '仍停在就绪态')

// 就绪态说「下一组」→ 开始
await emit('下一组')
let t = await body()
ok(/进行中/.test(t), '就绪态说「下一组」→ 开始本组')
ok(/已识别：下一组/.test(t), '识别成功有提示')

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
ok((await listening()) === false, '休息倒计时期间停止监听')
ok((await keyCapture()) === false, '休息倒计时期间放开音量键（照常调音量）')

// 休息中说「下一组」不响应
await emit('下一组')
t = await body()
ok(/跳过休息/.test(t), '休息倒计时中说「下一组」不跳过休息')

// 跳过休息 → 第 2 组就绪，重新开始监听
await page.locator('.btn.primary').filter({ hasText: /跳过休息/ }).first().click()
await page.waitForTimeout(700)
ok((await listening()) === true, '进入下一组就绪态重新监听')
ok(/第 2 \/ 2 组/.test(await body()), '进入第 2 组')

// 说「完成」也能推进（同义词）
await emit('完成')
ok(/进行中/.test(await body()), '说「完成」→ 开始第 2 组')

// 切到后台（模拟 hidden）停止监听；回到前台恢复
await page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
})
await page.waitForTimeout(400)
ok((await listening()) === false, '切后台停止监听')
await page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
})
await page.waitForTimeout(500)
ok((await listening()) === true, '回前台恢复监听')

// 按键保底：进行中按音量上（下一组）= 完成本组
ok((await keyCapture()) === true, '进行中开启按键捕获')
await page.evaluate(() => window.__voiceMock.pressKey('下一组'))
await page.waitForTimeout(500)
t = await body()
ok(/已识别：下一组/.test(t), '按音量上 = 下一组，有识别提示')

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await b.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
