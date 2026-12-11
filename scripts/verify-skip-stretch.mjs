import { chromium } from 'playwright'

const BASE = process.env.BASE || 'http://127.0.0.1:5179/'
const EXE = 'C:/Users/YJC/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'
const log = (s) => console.log(s)
const ok = (c, s) => log(`${c ? 'PASS' : 'FAIL'}  ${s}`)

const browser = await chromium.launch({ executablePath: EXE })

/** 每个场景一个独立 context，存储互不影响 */
async function scenario(trainSets, action) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })

  await page.goto(BASE, { waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  await page.evaluate(async (sets) => {
    const mod = await import('/src/domain/types.ts')
    const wk = await import('/src/domain/week.ts')
    const plan = mod.emptyPlan('收尾校验')
    const day = plan.days.find((d) => d.weekday === wk.trainingWeekdayOf(new Date(), 0))
    const mk = (id, name, tag, n) => ({
      id,
      order: 0,
      name,
      tag,
      rawScheme: `10次×${n}组`,
      metric: 'reps',
      value: 10,
      unitLabel: '次',
      sets: n,
      perSide: false,
      restSec: 2,
      restSecRaw: '2',
      restNeedsConfirm: false,
      leadInSec: 0,
      cues: '',
      substitutes: [],
      needsConfirm: [],
    })
    day.isRestDay = false
    day.title = '收尾'
    day.exercises = [mk('e1', '深蹲', '训练', sets), mk('e2', '胸部拉伸', '拉伸', 1)]
    const s = await import('/src/data/storage.ts')
    await s.storage.savePlans([plan], plan.id)
    const all = await s.loadAll()
    await s.storage.saveSettings({ ...all.settings, leadInSec: 0, transitionRestSec: 30, ttsOn: false, soundOn: false })
  }, trainSets)

  await page.goto(BASE, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1200)
  await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
  await page.waitForTimeout(500)
  await page.locator('.btn.primary').filter({ hasText: '开始训练' }).first().click()
  await page.waitForTimeout(900)
  await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
  await page.waitForTimeout(700)

  await action(page)
  await page.waitForTimeout(900)
  const text = await page.locator('body').innerText()
  const errs = errors.slice(0, 3)
  await ctx.close()
  return { text, errs }
}

/* ---- 场景 1：跳过整个训练动作 ---- */
{
  const { text, errs } = await scenario(2, async (page) => {
    await page.locator('.btn.ghost').filter({ hasText: '跳过动作' }).first().click()
    await page.waitForTimeout(400)
    await page.locator('.btn.danger').filter({ hasText: '确认跳过' }).first().click()
  })
  log(`  跳过整个动作后: ${text.replace(/\n+/g, ' | ').slice(0, 130)}`)
  ok(/训练部分完成/.test(text), '跳过整个训练动作 → 出现「训练部分完成」')
  ok(/休息一下再拉伸/.test(text), '提供「休息一下再拉伸」入口')
  ok(errs.length === 0, `无页面报错 ${errs.join(' || ')}`)
}

/* ---- 场景 2：跳过训练段的最后一组 ---- */
{
  const { text, errs } = await scenario(1, async (page) => {
    await page.locator('.btn.ghost').filter({ hasText: '跳过本组' }).first().click()
  })
  log(`  跳过最后一组后: ${text.replace(/\n+/g, ' | ').slice(0, 130)}`)
  ok(/训练部分完成/.test(text), '跳过训练段最后一组 → 出现「训练部分完成」')
  ok(errs.length === 0, `无页面报错 ${errs.join(' || ')}`)
}

/* ---- 场景 3：跳过中间的训练动作（下一个还是训练）不插休息 ---- */
{
  const { text, errs } = await scenario(2, async (page) => {
    await page.locator('.btn.ghost').filter({ hasText: '跳过本组' }).first().click()
  })
  log(`  跳过非最后一组后: ${text.replace(/\n+/g, ' | ').slice(0, 130)}`)
  ok(!/训练部分完成/.test(text), '跳过非最后一组 → 不插过渡休息')
  ok(/开\s*始/.test(text), '直接到下一组就绪态')
  ok(errs.length === 0, `无页面报错 ${errs.join(' || ')}`)
}

await browser.close()
