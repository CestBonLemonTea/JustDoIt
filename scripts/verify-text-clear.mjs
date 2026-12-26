/**
 * 文字可读性设置 + 自定义计时「最近用过 → 清除」端到端校验。
 *
 * 覆盖：
 * A. 个性化里的「次要文字亮度」滑杆：默认 0 → 调高后 --muted/--muted-2 变亮、加暗影，
 *    今日/周计划页弱化小字跟着变、设置持久化、调回 0 复原。
 * B. 最近用过「清除」：清掉已结束/已放弃的自定义会话，正在计时的保留；历史与周计划不受影响。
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
await page.waitForTimeout(900)

// 造一个今天有动作的方案：今日页走正常训练日分支（底部链接 + 自定义计时横幅都在）
await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const wk = await import('/src/domain/week.ts')
  const s = await import('/src/data/storage.ts')
  const plan = mod.emptyPlan('文字与清除校验')
  const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
  day.isRestDay = false
  day.title = '今日训练'
  day.exercises = [
    {
      id: 'ex-plan',
      order: 0,
      name: '深蹲',
      tag: '训练',
      rawScheme: '10次×2组',
      metric: 'reps',
      value: 10,
      unitLabel: '次',
      sets: 2,
      perSide: false,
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
  await s.storage.saveSettings({ ...st, leadInSec: 0, ttsOn: false, soundOn: false, voiceControlOn: false })
  location.reload()
})
await page.waitForTimeout(1400)

const body = () => page.locator('body').innerText()
const sessions = () =>
  page.evaluate(async () => {
    const s = await import('/src/data/storage.ts')
    const all = await s.loadAll()
    return all.sessions.map((x) => ({
      id: x.id,
      custom: x.custom === true,
      status: x.status,
      day: x.snapshot.dayTitle,
    }))
  })
const cssVar = (name) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
const hexToRgb = (hex) => {
  const h = hex.replace('#', '')
  const n = parseInt(h, 16)
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
}
const setRange = async (sel, v) => {
  await page.locator(sel).evaluate((el, val) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, String(val))
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }, v)
  await page.waitForTimeout(500)
}
const clickBtn = async (text, cls = '') => {
  const sel = cls ? `.btn${cls.split(/\s+/).map((c) => `.${c}`).join('')}` : 'button'
  await page.locator(sel).filter({ hasText: text }).first().click()
  await page.waitForTimeout(650)
}

/* ========================= A. 次要文字亮度设置 ========================= */

log('\n[A] 文字可读性设置')
const subColor = () =>
  page.evaluate(() => getComputedStyle(document.querySelector('.topbar .sub')).color)
const subShadow = () =>
  page.evaluate(() => getComputedStyle(document.querySelector('.topbar .sub')).textShadow)
const styleOf = (sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return null
    const cs = getComputedStyle(el)
    return { color: cs.color, shadow: cs.textShadow }
  }, sel)

// 默认 50：开箱就比原色亮一档，并带暗影
ok((await cssVar('--muted')) === '#adadb5', '默认 --muted 为调亮一档的 #adadb5')
ok((await cssVar('--muted-2')) === '#94949c', '默认 --muted-2 为调亮一档的 #94949c')
ok((await cssVar('--muted-shadow')) !== 'none', '默认启用文字暗影')
ok((await subShadow()) !== 'none', '今日页顶栏副标题默认就带暗影（暗影靠继承覆盖全应用）')

await page.locator('.tabbar button').filter({ hasText: '设置' }).first().click()
await page.waitForTimeout(500)
await page.locator('button.list-link').filter({ hasText: '外观' }).first().click()
await page.waitForTimeout(700)
let t = await body()
ok(/个性化/.test(t) && /次要文字亮度/.test(t), '个性化页有「次要文字亮度」设置')

const rangeSel = 'input[type=range][aria-label="次要文字亮度"]'
ok((await page.locator(rangeSel).count()) === 1, '滑杆可访问名称为「次要文字亮度」')
ok((await page.locator(rangeSel).inputValue()) === '50', '默认值为 50')

const noteBefore = await styleOf('.preview-note')
ok(noteBefore.color === 'rgb(148, 148, 156)', '预览里的弱化小字默认使用调亮后的 --muted-2')
ok(noteBefore.shadow !== 'none', '预览弱化小字默认带暗影')

// 调到 0 = 完全回到原色、关闭暗影
await setRange(rangeSel, 0)
ok((await cssVar('--muted')) === '#8e8e99', '调到 0 时 --muted 回到原色 #8e8e99')
ok((await cssVar('--muted-2')) === '#61616c', '调到 0 时 --muted-2 回到原色 #61616c')
ok((await cssVar('--muted-shadow')) === 'none', '调到 0 时关闭文字暗影')
const noteZero = await styleOf('.preview-note')
ok(noteZero.color === 'rgb(97, 97, 108)' && noteZero.shadow === 'none', '调到 0 时预览回到原色且无暗影')

// 调到 70：变亮 + 暗影
await setRange(rangeSel, 70)
const muted70 = await cssVar('--muted')
const muted270 = await cssVar('--muted-2')
log(`  调到 70 后: --muted=${muted70} --muted-2=${muted270}`)
ok(muted70 !== '#8e8e99' && muted70.startsWith('#'), '调高后 --muted 变亮')
ok(muted270 !== '#61616c' && muted270.startsWith('#'), '调高后 --muted-2 变亮')
ok(/rgba\(0, 0, 0, 0\.9\)/.test(await cssVar('--muted-shadow')), '调高后启用文字暗影')
const noteAfter = await styleOf('.preview-note')
ok(noteAfter.color === hexToRgb(muted270), '预览弱化小字实时跟随变亮')
ok(noteAfter.shadow !== 'none', '预览弱化小字实时叠上暗影')

const saved = await page.evaluate(async () => {
  const s = await import('/src/data/storage.ts')
  return (await s.loadAll()).settings.personalization.mutedBrightness
})
ok(saved === 70, '次要文字亮度已持久化到本机设置')

// 返回设置 → 周计划，确认红框里的弱化小字真的变亮了
await page.locator('.back-fab').click()
await page.waitForTimeout(500)
await page.locator('.tabbar button').filter({ hasText: '周计划' }).first().click()
await page.waitForTimeout(600)
const weekSub = await subColor()
const weekPeriod = await styleOf('.week-period')
ok(weekSub === hexToRgb(muted70), '周计划页「当前方案」跟随 --muted 变亮')
ok(weekPeriod.color === hexToRgb(muted270), '周计划页日期范围跟随 --muted-2 变亮')
ok(weekPeriod.shadow !== 'none', '周计划页日期范围带暗影，底图上更清楚')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/readability-1-week.png' })

// 今日页底部链接（图 2 的红框文案）
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(600)
const link = await styleOf('button.link-btn')
ok(link.color === hexToRgb(muted270) && link.shadow !== 'none', '今日页底部链接（换一天练 / 自定义计时）跟随变亮并带暗影')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/readability-2-today.png' })

// 训练页：用户点名的「已完成 X 组 / 跳过 X 组」以及顶栏进度小字、目标单位等也要跟着变
await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
await page.waitForTimeout(800)
ok(/第 1 \/ 2 组/.test(await body()), '进入训练页')
const headSub = await styleOf('.head-sub')
const exSub = await styleOf('.ex-sub')
const exUnit = await styleOf('.ex-target .unit')
ok(/已完成 0 \/ 2 组/.test(await page.locator('.head-sub').innerText()), '顶栏显示「已完成 0 / 2 组」')
ok(/已完成 0 组 · 跳过 0 组/.test(await page.locator('.ex-sub').innerText()), '动作下方显示「已完成 0 组 · 跳过 0 组」')
ok(headSub.color === hexToRgb(muted70) && headSub.shadow !== 'none', '训练页顶栏「已完成 X 组」跟随变亮并带暗影')
ok(exSub.color === hexToRgb(muted270) && exSub.shadow !== 'none', '训练页「已完成 X 组 · 跳过 X 组」跟随变亮并带暗影')
ok(exUnit.color === hexToRgb(muted70) && exUnit.shadow !== 'none', '训练页目标单位等弱化文字同样带暗影')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/readability-3-train.png' })
// 退出训练，回到今日
await page.locator('button[aria-label="退出"]').click()
await page.waitForTimeout(500)
await page.locator('.modal-actions button').filter({ hasText: '结束训练' }).first().click()
await page.waitForTimeout(800)

// 刷新后依然生效
await page.reload({ waitUntil: 'networkidle' })
await page.waitForTimeout(1100)
ok((await cssVar('--muted')) === muted70 && (await cssVar('--muted-shadow')) !== 'none', '刷新后亮度设置仍生效')
ok((await subShadow()) !== 'none', '刷新后暗影仍覆盖今日页小字')

// 调回 0 复原
await page.locator('.tabbar button').filter({ hasText: '设置' }).first().click()
await page.waitForTimeout(500)
await page.locator('button.list-link').filter({ hasText: '外观' }).first().click()
await page.waitForTimeout(600)
await setRange(rangeSel, 0)
ok((await cssVar('--muted')) === '#8e8e99', '调回 0 后 --muted 恢复原色')
ok((await cssVar('--muted-2')) === '#61616c', '调回 0 后 --muted-2 恢复原色')
ok((await cssVar('--muted-shadow')) === 'none', '调回 0 后暗影关闭')
ok(
  (await page.evaluate(() => getComputedStyle(document.querySelector('.preview-note')).textShadow)) === 'none',
  '调回 0 后预览也恢复无暗影',
)

/* ========================= B. 最近用过 → 清除 ========================= */

log('\n[B] 最近用过 → 清除')
await page.locator('.back-fab').click()
await page.waitForTimeout(500)
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(600)

// 先跑完一条「历史一」
await page.locator('button[aria-label="自定义计时"]').click()
await page.waitForTimeout(650)
await page.locator('#custom-name').fill('历史一')
await page.locator('#custom-sets').fill('1')
await page.locator('#custom-rest').fill('0')
await page.waitForTimeout(200)
await clickBtn('开始计时', 'primary')
await page.waitForTimeout(450)
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(450)
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(700)
ok(/计时完成/.test(await body()), '完成一条自定义计时作为历史')
await clickBtn('返回今日', 'primary')
await page.waitForTimeout(500)

// 再开一条并暂时退出（进行中）
await page.locator('button[aria-label="自定义计时"]').click()
await page.waitForTimeout(650)
ok(
  (await page.locator('.recent-item').filter({ hasText: '历史一' }).count()) === 1,
  '配置页「最近用过」列出刚完成的历史一',
)
ok((await page.locator('.section-clear').count()) === 1, '「最近用过」旁边有清除按钮')
await page.locator('#custom-name').fill('进行中保留')
await clickBtn('开始计时', 'primary')
await page.waitForTimeout(450)
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(450)
await page.locator('button[aria-label="退出"]').click()
await page.waitForTimeout(450)
await page.locator('.modal-actions button').filter({ hasText: '暂时退出' }).first().click()
await page.waitForTimeout(650)
t = await body()
ok(/自定义计时进行中 · 进行中保留/.test(t), '暂时退出后今日页显示进行中横幅')

await page.locator('button[aria-label="自定义计时"]').click()
await page.waitForTimeout(650)
ok(
  (await page.locator('.recent-item').filter({ hasText: '历史一' }).count()) === 1 &&
    (await page.locator('.recent-item').filter({ hasText: '进行中保留' }).count()) === 0,
  '进行中的计时不算「最近用过」历史',
)
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/recent-before-clear.png' })
await page.locator('.section-clear').click()
await page.waitForTimeout(700)
t = await body()
ok(/已清除 1 条最近使用记录/.test(t), '点清除后提示已清除 1 条')
ok((await page.locator('.recent-item').count()) === 0 && (await page.locator('.section-head').count()) === 0, '清除后「最近用过」列表消失')
ok((await page.locator('#custom-name').inputValue()) === '进行中保留', '清除历史不影响正在填写的表单')
let list = await sessions()
ok(
  !list.some((x) => x.day === '历史一') && list.some((x) => x.day === '进行中保留' && x.status === 'active'),
  '已结束的历史被删除，进行中的计时保留',
)

// 刷新后清除结果保持
await page.reload({ waitUntil: 'networkidle' })
await page.waitForTimeout(1100)
list = await sessions()
ok(
  !list.some((x) => x.day === '历史一') && list.some((x) => x.day === '进行中保留' && x.status === 'active'),
  '刷新后历史仍是清除后的状态，进行中的计时还在',
)

// 进行中的横幅还能继续并结束
t = await body()
ok(/自定义计时进行中 · 进行中保留/.test(t), '清除历史后今日页仍可继续进行中的计时')
await page.locator('.stretch-banner.is-custom .banner-btn').click()
await page.waitForTimeout(600)
await page.locator('button[aria-label="退出"]').click()
await page.waitForTimeout(450)
await page.locator('.modal-actions button').filter({ hasText: '结束计时' }).first().click()
await page.waitForTimeout(900)
t = await body()
ok(!/自定义计时进行中/.test(t), '结束计时后横幅消失')
list = await sessions()
ok(
  list.filter((x) => x.custom).every((x) => x.status !== 'active') && list.some((x) => x.day === '进行中保留'),
  '进行中的会话结束后作为历史保留（状态不再 active）',
)
ok(
  list.filter((x) => !x.custom).every((x) => x.day !== '历史一' && x.day !== '进行中保留'),
  '没有把自定义计时写成普通训练记录',
)

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await browser.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
