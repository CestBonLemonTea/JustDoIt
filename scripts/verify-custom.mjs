/**
 * 自定义计时（临时表外动作）端到端校验。
 *
 * 覆盖：今日页入口 → 配置页 → 复用训练页（每侧 / 计时）→ 历史记录 → 草稿记忆 →
 * 暂时退出后今日页横幅继续 → 结束计时 → 次数型动作。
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

// 造一个今天有动作的方案，确认自定义计时不干扰今日进度
await page.evaluate(async () => {
  const mod = await import('/src/domain/types.ts')
  const wk = await import('/src/domain/week.ts')
  const s = await import('/src/data/storage.ts')
  const plan = mod.emptyPlan('自定义计时校验')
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
const clickBtn = async (text, cls = '') => {
  const sel = cls ? `.btn${cls.split(/\s+/).map((c) => `.${c}`).join('')}` : 'button'
  const btn = page.locator(sel).filter({ hasText: text }).first()
  await btn.click()
  await page.waitForTimeout(650)
}
const sessions = () =>
  page.evaluate(async () => {
    const s = await import('/src/data/storage.ts')
    const all = await s.loadAll()
    return all.sessions.map((x) => ({
      id: x.id,
      custom: x.custom === true,
      solo: x.solo === true,
      status: x.status,
      planId: x.planId,
      day: x.snapshot.dayTitle,
      ex: x.snapshot.exercises[0],
      records: x.records.map((r) => r.status),
      startedAt: x.startedAt,
    }))
  })

/* ----------------------------- 1. 今日页入口 ----------------------------- */
ok((await page.locator('button[aria-label="自定义计时"]').count()) === 1, '今日页顶栏有「自定义计时」入口')
ok((await page.locator('button.link-btn').filter({ hasText: '自定义计时' }).count()) >= 1, '今日页底部有自定义计时链接')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/custom-1-today.png' })

/* ----------------------------- 2. 配置页 ----------------------------- */
await page.locator('button[aria-label="自定义计时"]').click()
await page.waitForTimeout(700)
let t = await body()
ok(/自定义计时/.test(t) && /动作名称/.test(t), '进入自定义计时配置页')
ok((await page.locator('#custom-name').inputValue()) === '', '首次打开名称为空')
ok((await page.locator('#custom-value').inputValue()) === '30', '默认时长 30 秒')
ok((await page.locator('#custom-sets').inputValue()) === '3', '默认 3 组')
ok((await page.locator('#custom-rest').inputValue()) === '30', '默认组间休息 30 秒')

await page.locator('#custom-name').fill('腿部拉伸')
await page.waitForTimeout(200)
ok(
  (await page.locator('.custom-row .segmented button.active').filter({ hasText: '拉伸' }).count()) === 1,
  '名称含「拉伸」自动归类为拉伸',
)
await page.locator('#custom-value').fill('45')
await page.locator('#custom-sets').fill('2')
await page.locator('.custom-row .toggle').click()
await page.locator('#custom-rest').fill('10')
await page.waitForTimeout(200)
t = await body()
ok(/45秒×2组（每侧） · 组间休息 10 秒/.test(t), '摘要按表单实时计算')
ok(/左侧完成后点「换边」/.test(t), '每侧动作给出换边提示')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/custom-2-config.png' })

/* ----------------------------- 3. 复用训练页：每侧计时 ----------------------------- */
await clickBtn('开始计时', 'primary')
await page.waitForTimeout(500)
t = await body()
ok(/腿部拉伸/.test(t), '进入训练页并显示动作名')
ok(/左侧/.test(t), '每侧动作从左侧开始')
ok(/第 1 \/ 2 组/.test(t), '显示第 1 / 2 组')
ok(
  (await page.locator('.segbar .seg').count()) === 1 && (await page.locator('.seg-labels').count()) === 0,
  '单动作不显示分段进度条（只有整条）',
)
ok((await page.locator('.custom-ico').count()) === 1, '顶栏显示自定义计时图标')
ok((await page.locator('button[aria-label="替换动作"]').count()) === 0, '自定义动作没有替换入口')

await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(500)
ok(/暂停/.test(await body()), '计时型开始后出现暂停按钮')
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(600)
ok(/右侧/.test(await body()), '左侧完成后自动换到右侧')

await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(600)
t = await body()
ok(/组间休息/.test(t), '右侧完成一组后进入组间休息')
ok(/10|00:0/.test(t), '休息倒计时按 10 秒走')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/custom-3-rest.png' })
await clickBtn('跳过休息', 'primary')

t = await body()
ok(/第 2 \/ 2 组/.test(t), '跳过休息后进入第 2 组')
ok(/左侧/.test(t), '第 2 组重新从左侧开始')
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(450)
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(550)
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(700)
t = await body()
ok(/计时完成/.test(t) && /100%/.test(t), '全部完成显示「计时完成」与 100%')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/custom-4-done.png' })

let list = await sessions()
const doneCustom = list.find((x) => x.custom && x.day === '腿部拉伸')
log(`  会话: ${JSON.stringify(list.map((x) => ({ custom: x.custom, day: x.day, status: x.status, records: x.records })))}`)
ok(!!doneCustom, '自定义会话已落库并标记 custom')
ok(doneCustom?.solo === true && doneCustom?.planId === 'custom', '标记为单练、planId=custom')
ok(doneCustom?.status === 'finished', '完成后状态为 finished')
ok(JSON.stringify(doneCustom?.records) === JSON.stringify(['done', 'done']), '两组都记为 done')
ok(
  doneCustom?.ex?.name === '腿部拉伸' &&
    doneCustom?.ex?.metric === 'duration' &&
    doneCustom?.ex?.value === 45 &&
    doneCustom?.ex?.sets === 2 &&
    doneCustom?.ex?.perSide === true &&
    doneCustom?.ex?.restSec === 10,
  '快照里的动作参数与表单一致',
)

await clickBtn('返回今日', 'primary')
await page.waitForTimeout(500)
t = await body()
ok(/开始训练/.test(t) && !/继续训练/.test(t), '返回今日后仍显示「开始训练」（未被自定义计时带偏）')
ok(/0%/.test(t) && /0 \/ 2 组/.test(t), '今日计划进度保持 0%')
ok(!/自定义计时进行中/.test(t), '完成后没有残留的进行中横幅')
list = await sessions()
ok(
  list.some((x) => x.custom && x.day === '腿部拉伸' && x.status === 'finished'),
  '完成后会话保留在本机（供以后复用）',
)

/* ----------------------------- 4. 历史记录（不应出现自定义计时） ----------------------------- */
await page.locator('.tabbar button').filter({ hasText: '历史' }).first().click()
await page.waitForTimeout(600)
t = await body()
ok(/还没有训练记录/.test(t), '自定义计时不进入训练历史（历史仍为空）')
ok(!/腿部拉伸/.test(t), '历史里不出现自定义计时内容')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/custom-5-history.png' })
await page.locator('.tabbar button').filter({ hasText: '今日' }).first().click()
await page.waitForTimeout(500)

/* ----------------------------- 5. 草稿记忆 + 暂时退出后继续 ----------------------------- */
await page.locator('button[aria-label="自定义计时"]').click()
await page.waitForTimeout(600)
ok((await page.locator('#custom-name').inputValue()) === '腿部拉伸', '再次打开记住上次动作名')
ok((await page.locator('#custom-value').inputValue()) === '45', '记住上次时长')
ok((await page.locator('#custom-sets').inputValue()) === '2', '记住上次组数')
ok((await page.locator('.custom-row .toggle').getAttribute('aria-checked')) === 'true', '记住上次每侧开关')
ok((await page.locator('.recent-item').filter({ hasText: '腿部拉伸' }).count()) === 1, '「最近用过」列出之前的自定义计时')
await page.locator('#custom-name').fill('肩部拉伸')
await page.waitForTimeout(150)
await clickBtn('开始计时', 'primary')
await page.waitForTimeout(500)
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(500)
// 返回 → 结束本次自定义计时？ → 暂时退出
await page.locator('button[aria-label="退出"]').click()
await page.waitForTimeout(500)
t = await body()
ok(/结束本次自定义计时/.test(t), '退出弹窗使用自定义计时文案')
await page.locator('.modal-actions button').filter({ hasText: /^暂时退出$/ }).click()
await page.waitForTimeout(700)
t = await body()
ok(/自定义计时进行中 · 肩部拉伸/.test(t), '今日页显示进行中的自定义计时横幅')
ok(/继续/.test(t), '横幅提供「继续」')
list = await sessions()
const activeCustom = list.find((x) => x.custom && x.day === '肩部拉伸')
ok(activeCustom?.status === 'active', '暂时退出期间临时会话保留（用于继续）')
ok(activeCustom?.records.every((r) => r === 'pending'), '未做完的组保持 pending')
await page.screenshot({ path: 'C:/Users/YJC/AppData/Local/Temp/custom-6-resume.png' })

await page.locator('.stretch-banner.is-custom .banner-btn').click()
await page.waitForTimeout(700)
t = await body()
ok(/肩部拉伸/.test(t) && /右侧|左侧/.test(t), '点「继续」回到自定义计时页且进度保留')

await page.locator('button[aria-label="退出"]').click()
await page.waitForTimeout(500)
await page.locator('.modal-actions button').filter({ hasText: /^结束计时$/ }).click()
await page.waitForTimeout(800)
t = await body()
ok(!/自定义计时进行中/.test(t), '结束计时后横幅消失')
list = await sessions()
const endedCustom = list.find((x) => x.custom && x.day === '肩部拉伸')
ok(endedCustom?.status === 'abandoned', '结束计时后会话保留在本机（未完成组标记为 abandoned）')

/* ----------------------------- 6. 次数型 ----------------------------- */
await page.locator('button[aria-label="自定义计时"]').click()
await page.waitForTimeout(600)
ok((await page.locator('.recent-item').filter({ hasText: '腿部拉伸' }).count()) === 1, '「最近用过」包含更早的腿部拉伸')
ok((await page.locator('.recent-item').filter({ hasText: '肩部拉伸' }).count()) === 1, '「最近用过」包含刚结束的肩部拉伸')
await page.locator('.recent-item').filter({ hasText: '腿部拉伸' }).first().click()
await page.waitForTimeout(200)
ok(
  (await page.locator('#custom-name').inputValue()) === '腿部拉伸' &&
    (await page.locator('#custom-value').inputValue()) === '45' &&
    (await page.locator('#custom-sets').inputValue()) === '2',
  '点「最近用过」一键回填参数',
)
await page.locator('.custom-row .segmented button').filter({ hasText: '次数' }).click()
await page.waitForTimeout(200)
await page.locator('#custom-name').fill('深蹲')
await page.waitForTimeout(150)
ok(
  (await page.locator('.custom-row .segmented button.active').filter({ hasText: '训练' }).count()) === 1,
  '名称含「深蹲」自动归类为训练',
)
await page.locator('#custom-value').fill('10')
await page.locator('#custom-sets').fill('1')
await page.locator('.custom-row .toggle').click() // 关掉每侧
await page.locator('#custom-rest').fill('0')
await page.waitForTimeout(200)
t = await body()
ok(/10次×1组 · 组间休息 0 秒/.test(t), '次数型摘要正确')
await clickBtn('开始计时', 'primary')
await page.waitForTimeout(500)
t = await body()
ok(/深蹲/.test(t) && !/左侧|右侧/.test(t), '次数型不分侧')
await page.locator('.btn.primary').filter({ hasText: /开\s*始/ }).first().click()
await page.waitForTimeout(500)
ok(/进行中/.test(await body()), '次数型开始后显示进行中')
await page.locator('.btn.success').filter({ hasText: /完\s*成/ }).first().click()
await page.waitForTimeout(700)
t = await body()
ok(/计时完成/.test(t), '次数型完成后同样进入结果页')
list = await sessions()
const reps = list.find((x) => x.custom && x.day === '深蹲')
ok(
  reps?.ex?.metric === 'reps' && reps?.ex?.value === 10 && reps?.ex?.sets === 1 && reps?.ex?.perSide === false,
  '次数型快照参数正确',
)
await clickBtn('返回今日', 'primary')
await page.waitForTimeout(500)
list = await sessions()
ok(list.filter((x) => x.custom).length >= 3, '自定义计时记录都保留在本机')
ok(!list.some((x) => !x.custom), '没有自定义计时被写成普通训练记录')

/* ----------------------------- 7. 周计划保持原样 ----------------------------- */
const planEx = await page.evaluate(async () => {
  const s = await import('/src/data/storage.ts')
  const all = await s.loadAll()
  return all.plans[0].days.flatMap((d) => d.exercises.map((e) => e.name))
})
log(`  周计划动作: ${JSON.stringify(planEx)}`)
ok(planEx.length === 1 && planEx[0] === '深蹲', '周计划没有被写入任何自定义动作')

log(`\n页面报错: ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`)
ok(errors.length === 0, '无页面报错')
await browser.close()
log(fails === 0 ? '\n全部通过' : `\n${fails} 项失败`)
process.exit(fails === 0 ? 0 : 1)
