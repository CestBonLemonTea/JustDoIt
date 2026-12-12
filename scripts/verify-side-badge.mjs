/**
 * 侧别标识校验：
 * 1. 「左侧 / 右侧」跟着动作名走（.ex-name-row 内），不是压在组数行或数字下面
 * 2. 换边之后仍然显示（原来的 bug：只在每组首侧显示）
 * 3. GIF 模式与普通模式都要成立
 */
import { chromium } from 'playwright'

const BASE = process.env.BASE || 'http://127.0.0.1:5179/'
const EXE =
  'C:/Users/YJC/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'
const SHOTS = process.env.SHOTS || ''

let fails = 0
const log = (s) => console.log(s)
const ok = (cond, msg) => {
  if (cond) log(`  ✓ ${msg}`)
  else {
    fails++
    log(`  ✗ ${msg}`)
  }
}

/** 1x1 透明 GIF，够让 gifUrl 有值 */
const TINY_GIF =
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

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

async function setup({ gifMode }) {
  await page.evaluate(
    async ({ gifMode, b64 }) => {
      const mod = await import('/src/domain/types.ts')
      const wk = await import('/src/domain/week.ts')
      const s = await import('/src/data/storage.ts')

      const plan = mod.emptyPlan('侧别校验')
      const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
      day.isRestDay = false
      day.title = '侧别'
      day.exercises = [
        {
          id: 'ex-side',
          order: 0,
          name: '小臂屈肌拉伸',
          tag: '拉伸',
          rawScheme: '5秒×2组（每侧）',
          metric: 'duration',
          value: 5,
          unitLabel: '秒',
          sets: 2,
          perSide: true,
          restSec: 2,
          restSecRaw: '2',
          restNeedsConfirm: false,
          leadInSec: 3,
          cues: '掌贴墙，手指朝下手臂伸直',
          substitutes: [],
          needsConfirm: [],
        },
      ]
      await s.storage.savePlans([plan], plan.id)

      const st = (await s.loadAll()).settings
      await s.storage.saveSettings({
        ...st,
        leadInSec: 3,
        transitionRestSec: 30,
        ttsOn: false,
        soundOn: false,
        personalization: { ...st.personalization, gifMode },
      })

      if (gifMode) {
        const bin = atob(b64)
        const arr = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
        await s.saveAsset('gif', new Blob([arr], { type: 'image/gif' }))
      }
      location.reload()
    },
    { gifMode, b64: TINY_GIF },
  )
  await page.waitForTimeout(1500)
}

async function enterTrain() {
  await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
  await page.waitForTimeout(500)
  await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
  await page.waitForTimeout(900)
}

/** 侧别标识在哪儿、写的什么 */
const badgeInfo = () =>
  page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('.side-badge'))
    const inRow = all.filter((n) => n.closest('.ex-name-row'))
    const row = document.querySelector('.ex-name-row')
    return {
      count: all.length,
      inRow: inRow.length,
      text: all[0]?.textContent?.trim() ?? null,
      nextToName: !!row && row.contains(all[0] ?? null),
      // 组数行 / 数字下面不应该再有侧别
      leftover: document.querySelectorAll('.ex-side, .ex-side-big').length,
      nameText: document.querySelector('.ex-name')?.textContent?.trim() ?? null,
      style: all[0]
        ? {
            radius: getComputedStyle(all[0]).borderRadius,
            weight: getComputedStyle(all[0]).fontWeight,
            border: getComputedStyle(all[0]).borderTopWidth,
          }
        : null,
    }
  })

const body = () => page.locator('body').innerText()
const waitText = async (re, ms) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (re.test(await body())) return true
    await page.waitForTimeout(250)
  }
  return false
}

async function run(label, gifMode) {
  log(`\n[${label}]`)
  await setup({ gifMode })
  await enterTrain()

  let info = await badgeInfo()
  log(`  初始: ${JSON.stringify(info)}`)
  ok(info.count === 1, '有且只有一个侧别标识')
  ok(info.nextToName, '标识在动作名那一行（.ex-name-row 内）')
  ok(info.text === '左侧', '首侧显示「左侧」')
  ok(info.leftover === 0, '组数行 / 数字下面没有重复的侧别')
  ok(info.style?.radius === '7px' && info.style?.weight === '700', '胶囊样式保留（圆角 7px、700 字重）')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-1-left.png` })

  // 点开始 → 3-2-1 → 左侧 5 秒计时
  await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
  await page.waitForTimeout(1200)

  // 倒计时阶段（SET_LEADIN 是全屏页，不在这个布局里）
  await waitText(/时 间 到/, 20000)

  // 到点后停在「时间到」，点完成才换边（新流程）
  await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()

  // 换边后立刻进 3-2-1 全屏页（没有卡片布局），
  // 所以要等到标识变成「右侧」再看 —— 这正是原来「换边后标识消失」的现场。
  const waitSide = async (want, ms) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      const i = await badgeInfo()
      if (i.text === want) return i
      await page.waitForTimeout(250)
    }
    return null
  }

  info = await waitSide('右侧', 25000)
  ok(!!info, '左侧点完成后换到右侧，标识还在')
  log(`  换边后: ${JSON.stringify(info)}`)
  ok(info?.count === 1, '换边后标识仍在（bug 已修）')
  ok(info?.nextToName === true, '换边后标识仍在动作名后面')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-2-right.png` })

  // 等右侧也走完，进休息结束页
  await waitText(/休息结束|开始下一组/, 20000)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-3-rest.png` })
}

await run('GIF 模式', true)
await run('普通模式', false)

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')

await b.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
