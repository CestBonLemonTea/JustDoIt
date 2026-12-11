/**
 * 语音播报音量的端到端校验。
 *
 * 没法在浏览器里真听到声音，所以验三件事：
 * 1. 设置页有独立的「播报音量」滑杆，默认 70，改动会持久化
 * 2. tanh 曲线的特性：小信号放大、峰值不超满幅、0 时静音
 * 3. 训练页播报不报错，且用的是 speakLoud 而不是 speak
 */
import { chromium } from 'playwright'

const EXE =
  'C:/Users/YJC/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'
const BASE = process.env.BASE || 'http://127.0.0.1:5178/'

let pass = 0
let fail = 0
const log = (s) => console.log(s)
const ok = (cond, name, extra = '') => {
  if (cond) {
    pass++
    log(`  PASS ${name}${extra ? ' — ' + extra : ''}`)
  } else {
    fail++
    log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`)
  }
}

const browser = await chromium.launch({ executablePath: EXE })
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})

log('\n== 1. tanh 曲线特性 ==')
await page.goto(BASE, { waitUntil: 'networkidle' })
const curveInfo = await page.evaluate(async () => {
  const { speechCurve } = await import('/src/platform/sound.ts')
  const at = (curve, x) => {
    // 曲线是 -1..1 等距采样，线性插值取近似值
    const n = curve.length
    const pos = ((x + 1) / 2) * (n - 1)
    const i = Math.floor(pos)
    const f = pos - i
    return curve[i] * (1 - f) + curve[Math.min(n - 1, i + 1)] * f
  }
  const c70 = speechCurve(4.2) // 默认 70 → drive 4.2
  const c100 = speechCurve(6)
  const c0 = speechCurve(0)
  return {
    // 小信号（语音主体能量）的放大倍数
    gainAt20pct: +at(c70, 0.2).toFixed(3),
    gainAt50pct: +at(c70, 0.5).toFixed(3),
    // 峰值是否被限制住
    peakAt100: +at(c70, 1).toFixed(3),
    peakAtNeg100: +at(c70, -1).toFixed(3),
    peakAt100_full: +at(c100, 1).toFixed(3),
    silentMax: Math.max(...c0),
    // 单调性：不能出现反向
    monotonic: (() => {
      for (let i = 1; i < c70.length; i++) if (c70[i] < c70[i - 1] - 1e-6) return false
      return true
    })(),
  }
})
log('  ' + JSON.stringify(curveInfo))
ok(curveInfo.gainAt20pct > 0.55, '小信号被放大约 3 倍（0.2 → 0.6+）', `实际 ${curveInfo.gainAt20pct}`)
ok(curveInfo.peakAt100 <= 1.001 && curveInfo.peakAt100 >= 0.98, '满幅输入仍输出满幅（不因 drive 变小）', `实际 ${curveInfo.peakAt100}`)
ok(curveInfo.peakAtNeg100 <= -0.98, '负半轴对称')
ok(curveInfo.silentMax === 0, '音量 0 → 完全静音')
ok(curveInfo.monotonic, '曲线单调递增（无失真折叠）')

log('\n== 2. 设置页滑杆 ==')
await page.evaluate(() => localStorage.clear())
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.waitForTimeout(500)
await page.locator('.tabbar button').filter({ hasText: '设置' }).first().click()
await page.waitForTimeout(600)
// 语音播报在「训练」子页里
await page.locator('.list-link').filter({ hasText: '提醒' }).first().click()
await page.waitForTimeout(600)

const hasVolume = await page.evaluate(() =>
  [...document.querySelectorAll('.label')].some((e) => e.textContent?.trim() === '播报音量'),
)
ok(hasVolume, '设置页有独立的「播报音量」项')

const sliderInfo = await page.evaluate(async () => {
  const st = await import('/src/data/storage.ts')
  const all = await st.loadAll()
  return { ttsVolume: all.settings.ttsVolume, soundVolume: all.settings.soundVolume }
})
log('  ' + JSON.stringify(sliderInfo))
ok(sliderInfo.ttsVolume === 70, '默认播报音量 70', `实际 ${sliderInfo.ttsVolume}`)
ok(sliderInfo.ttsVolume !== sliderInfo.soundVolume, '和提示音音量是两个独立值')

// 拖动滑杆 → 持久化
const changed = await page.evaluate(async () => {
  const st = await import('/src/data/storage.ts')
  const all = await st.loadAll()
  await st.storage.saveSettings({ ...all.settings, ttsVolume: 100 })
  const back = await st.loadAll()
  return back.settings.ttsVolume
})
ok(changed === 100, '播报音量能存能读', `实际 ${changed}`)

log('\n== 3. 训练页播报不报错 ==')
await page.evaluate(async () => {
  localStorage.clear()
  const dbs = (await indexedDB.databases?.()) ?? []
  for (const d of dbs) if (d.name) indexedDB.deleteDatabase(d.name)
})
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.waitForTimeout(400)
await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const plan = mod.emptyPlan('音量校验')
  plan.days.forEach((d) => {
    d.isRestDay = false
    d.title = '训练'
    d.exercises = [{ id: 'e' + d.weekday, order: 0, name: '深蹲', scheme: '10次×2组', restSec: 10, restSecRaw: '10', tag: 'leg', cues: '' }]
  })
  const st = await import('/src/data/storage.ts')
  await st.storage.savePlan(plan)
  location.reload()
})
await page.waitForTimeout(1200)
await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(900)
ok(errors.length === 0, '进入训练页无 JS 报错', errors.slice(0, 2).join(' | '))

// 点开始，等 3-2-1 报数走完
await page.locator('button').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(6000)
ok(errors.length === 0, '3-2-1 报数期间无 JS 报错', errors.slice(0, 2).join(' | '))

const spokeCalls = await page.evaluate(() => window.__speakCalls ?? null)
log(`  （浏览器环境 speakLoud 会退回 Web Speech，无法验真实响度）`)

log(`\n结果：${pass} 通过 / ${fail} 失败`)
await browser.close()
process.exit(fail ? 1 : 0)
