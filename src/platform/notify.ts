/**
 * 通知栏倒计时提醒。
 *
 * 为什么需要它：Android 上应用切后台后 WebView 会暂停 JS，
 * 计时器（setInterval）不再跑，到点时的 playAlarm 根本不会执行。
 * 所以后台的「响铃」只能靠系统通知——用带声音的高优先级渠道补上。
 *
 * 两个容易静默失败的点，这里都做了显式检查：
 * 1. POST_NOTIFICATIONS（Android 13+ 运行时权限）
 * 2. SCHEDULE_EXACT_ALARM（Android 12+ 精确闹钟，需用户单独授权）
 * 任一不满足，schedule 会抛异常；不检查就只能「点了没反应」。
 */
import { getDeviceState } from './deviceState'

/** 必须和 MainActivity.CHANNEL_ID / AlarmReceiver.CHANNEL_ID 一致；渠道设置不可变，改配置只能换 id */
const CHANNEL_ID = 'countdown_v3'
/** res/raw/countdown.wav —— 自带的提示音，不依赖系统铃声 */
const SOUND_RES = 'countdown'
const NOTIFY_ID = 1001
/** 训练结束后「稍后拉伸」的提醒，和倒计时通知分开，互不覆盖 */
const STRETCH_ID = 1002
/** 自检用的测试通知 */
const TEST_ID = 9999

function isNative(): boolean {
  const cap = (window as any).Capacitor
  return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform())
}

/**
 * 注意：Capacitor 的插件对象是 Proxy，不能从 async 函数里 return——
 * Promise 解析时会把它当 thenable 去调 .then()，报 "xxx.then() is not implemented"。
 * 所以每次都内联解构，只把方法调用的结果交出去。
 */
async function getLN() {
  const mod = await import('@capacitor/local-notifications')
  return { LN: mod.LocalNotifications }
}

/** 原生桥是否真的可用（Web 端 / 测试里的假原生没有 nativePromise） */
function hasNativeBridge(): boolean {
  try {
    const cap = (window as any).Capacitor
    return !!(cap?.isNativePlatform?.() && typeof cap?.nativePromise === 'function')
  } catch {
    return false
  }
}

/**
 * 原生精确闹钟插件（AlarmManager.setAlarmClock）。
 *
 * 之前这里直接 `return registerPlugin('ExactAlarm')`，而 Capacitor 插件是 Proxy，
 * 被 async 函数返回后 Promise 会把它当 thenable 调 `.then()` —— 调用永远不回话，
 * 整个排期卡死，所以当时被迫改回 LocalNotifications。
 * 现在用对象包一层，避开 thenable 陷阱；没有原生桥（Web/测试）时返回 null 走 LN。
 */
async function getExactAlarm(): Promise<{ P: any } | null> {
  if (!hasNativeBridge()) return null
  try {
    const { registerPlugin } = await import('@capacitor/core')
    return { P: registerPlugin<any>('ExactAlarm') }
  } catch {
    return null
  }
}

let channelReady = false
/** 最近一次排期的目标时间，用来算「实际投递延迟」 */
let lastScheduledAt = 0
/** 最近一次成功排期的 key（id|at|title|body）：同一条提醒不重复 cancel + schedule，避免切后台瞬间丢通知 */
let scheduledKey: string | null = null
let scheduledId: number | null = null
/** 倒计时走的是哪条通道：native = 原生 setAlarmClock，ln = LocalNotifications 兜底 */
let countdownVia: 'native' | 'ln' | null = null
/**
 * 当前是否确定「没有待发的倒计时」（撤销后置 true，成功排期后置 false）。
 * JS 刚加载时默认 false（未知）：可能还有上次进程留下的原生闹钟，需要查一下再决定撤不撤。
 */
let countdownIdle = false

function planKey(id: number, notice: CountdownNotice): string {
  return `${id}|${notice.at}|${notice.title}|${notice.body}`
}

/**
 * 最近一次排期落到 localStorage。
 *
 * 倒计时走 AlarmManager，而它没有查询接口 —— 自检面板里的「待发通知」
 * 永远显示「无」，根本看不出到底排没排上。把最近一次排期存下来，
 * 「到点没通知」时就能一眼判断是没排还是排了没投递。
 */
const LAST_KEY = 'justdoit:notify-last'
function rememberSchedule(at: number): void {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ at, setAt: Date.now() }))
  } catch {
    /* noop */
  }
}
function lastScheduleLabel(): string {
  try {
    const raw = localStorage.getItem(LAST_KEY)
    if (!raw) return '无记录（本次启动后还没排过）'
    const { at, setAt } = JSON.parse(raw) as { at: number; setAt: number }
    const late = Date.now() - at
    return `目标 ${hhmmss(at)}（${hhmmss(setAt)} 排的，${late > 0 ? `已过 ${Math.round(late / 1000)}s` : `还有 ${Math.round(-late / 1000)}s`}）`
  } catch {
    return '无法读取'
  }
}
/** 投递回调只注册一次 */
let deliveredHooked = false

/* ---------------- 排期追踪 ----------------
 * 后台通知「该响没响」这类问题靠猜没用，必须知道那一刻到底发生了什么：
 * 是没排进去、被自己撤了、还是排了但系统没投递。
 * 记最近 60 条，存 localStorage，重启后还在。
 */
const TRACE_KEY = 'justdoit:notify-trace'
const TRACE_MAX = 60

function hhmmss(ts: number): string {
  const d = new Date(ts)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`
}

export function pushTrace(tag: string, msg: string): void {
  try {
    const raw = localStorage.getItem(TRACE_KEY)
    const arr: { t: number; tag: string; msg: string }[] = raw ? JSON.parse(raw) : []
    arr.push({ t: Date.now(), tag, msg })
    while (arr.length > TRACE_MAX) arr.shift()
    localStorage.setItem(TRACE_KEY, JSON.stringify(arr))
  } catch {
    /* 存储不可用就算了，别影响通知 */
  }
}

export function dumpNotifyTrace(limit = 16): string {
  try {
    const raw = localStorage.getItem(TRACE_KEY)
    const arr: { t: number; tag: string; msg: string }[] = raw ? JSON.parse(raw) : []
    if (!arr.length) return '（暂无记录）'
    return arr
      .slice(-limit)
      .map((r) => `${hhmmss(r.t)} ${r.tag.padEnd(8)} ${r.msg}`)
      .join('\n')
  } catch {
    return '（读取失败）'
  }
}

export function clearNotifyTrace(): void {
  try {
    localStorage.removeItem(TRACE_KEY)
  } catch {
    /* noop */
  }
}
/** 从追踪日志里找最近一次切后台——内存变量重载就丢，日志不会 */
export function backgroundSeenLabel(): string {
  try {
    const raw = localStorage.getItem(TRACE_KEY)
    const arr: { t: number; tag: string; msg: string }[] = raw ? JSON.parse(raw) : []
    const last = [...arr].reverse().find((r) => r.tag === 'appstate' && r.msg.includes('后台'))
    return last ? `有记录（${hhmmss(last.t)}）` : '未收到过（说明前后台监听可能没生效）'
  } catch {
    return '无法读取'
  }
}

/**
 * 给桥调用套一个上限。
 *
 * Capacitor 的插件 Promise 在某些时机（尤其切后台后）不会 resolve，
 * 之前所有「先 await 再干活」的写法都会永久卡住 —— 既不排期也不打日志，
 * 从外面看就是「到点了，App 内有声音，但通知栏什么都没有」。
 * 所以凡是跨桥的调用都加个上限，超时就按保守值继续往下走。
 */
function raceTimeout<T>(p: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const t = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(onTimeout)
    }, ms)
    p.then((v) => {
      if (settled) return
      settled = true
      clearTimeout(t)
      resolve(v)
    }).catch(() => {
      if (settled) return
      settled = true
      clearTimeout(t)
      resolve(onTimeout)
    })
  })
}

export interface ScheduleResult {
  ok: boolean
  reason?: 'web' | 'no-permission' | 'no-exact-alarm' | 'not-scheduled' | 'error'
  detail?: string
}

/** 申请通知权限（Android 13+ 需要运行时授权）；每次都重查，不缓存 */
export async function ensureNotifyPermission(): Promise<boolean> {
  if (!isNative()) return false
  try {
    const { LN } = await getLN()
    let p = await LN.checkPermissions()
    if (p.display !== 'granted') p = await LN.requestPermissions()
    return p.display === 'granted'
  } catch {
    return false
  }
}

/** 精确闹钟是否被允许（Android 12+ 才需要） */
export async function checkExactAlarm(): Promise<'granted' | 'denied' | 'unknown'> {
  if (!isNative()) return 'unknown'
  try {
    const { LN } = await getLN()
    const st = await LN.checkExactNotificationSetting()
    return st.exact_alarm === 'granted' ? 'granted' : 'denied'
  } catch {
    return 'unknown'
  }
}

/** 跳到系统的「闹钟和提醒」授权页 */
export async function openExactAlarmSetting(): Promise<void> {
  if (!isNative()) return
  try {
    const { LN } = await getLN()
    await LN.changeExactNotificationSetting()
  } catch {
    /* noop */
  }
}

/** 建一个带声音的高优先级渠道，否则 Android 8+ 默认静音 */
/**
 * 注册「通知已到达」监听。
 *
 * 系统闹钟什么时候触发、通知什么时候真正投递，JS 看不到；
 * 但插件投递时会触发 localNotificationReceived，在这里打点就能算出真实延迟。
 * （JS 被冻结时这个时间戳会偏晚，但那时阶段切换的时间戳也会同步偏晚，可以对照看）
 */
async function ensureDeliveredHook(LN: any): Promise<void> {
  if (deliveredHooked) return
  deliveredHooked = true
  try {
    await LN.addListener('localNotificationReceived', (n: any) => {
      if (n?.id !== NOTIFY_ID) return
      const delay = lastScheduledAt ? Date.now() - lastScheduledAt : 0
      pushTrace(
        'delivered',
        `id=${n.id} 计划 ${hhmmss(lastScheduledAt)} 实到 ${hhmmss(Date.now())} 延迟 ${delay}ms`,
      )
    })
  } catch {
    deliveredHooked = false
  }
}

async function ensureChannel(LN: any): Promise<void> {
  if (channelReady) return
  try {
    await LN.createChannel({
      id: CHANNEL_ID,
      name: '训练计时',
      description: '动作计时与休息结束提醒',
      importance: 5, // IMPORTANCE_HIGH：会响、会弹横幅
      visibility: 1,
      sound: SOUND_RES,
      vibration: true,
      lights: true,
      // 注意：震动节奏（pattern）插件设不了，由 MainActivity 在原生层创建时指定
    })
  } catch {
    /* 渠道已存在或平台不支持 */
  }
  await ensureDeliveredHook(LN)
  channelReady = true
}

export interface CountdownNotice {
  /** 到点时间戳 */
  at: number
  title: string
  body: string
}

/**
 * 排一条倒计时提醒。
 *
 * 倒计时（id=1001）走原生的 setAlarmClock：国产 ROM 会把
 * setExactAndAllowWhileIdle 推迟几十秒，只有 setAlarmClock 被系统当成
 * 「用户可见闹钟」而不会被推迟，App 被杀也能触发。
 * 拉伸提醒（另一个 id）没有这种强时效要求，继续用 LocalNotifications。
 */
async function schedule(id: number, notice: CountdownNotice, extra?: Record<string, unknown>): Promise<ScheduleResult> {
  if (!isNative()) {
    pushTrace('schedule', `id=${id} 跳过：非原生环境`)
    return { ok: false, reason: 'web' }
  }

  // 入口就打点：以后「没排上」还是「根本没调用」一眼能分开
  pushTrace('schedule', `id=${id} 请求 at=${hhmmss(notice.at)}`)

  // 先判断再取消：时间太近时如果先 cancel 再 return，会把已经排好的那条白毁掉
  if (notice.at <= Date.now() + 800) {
    pushTrace('schedule', `id=${id} 跳过：时间太近（${hhmmss(notice.at)}）`)
    return { ok: false, reason: 'not-scheduled', detail: '时间太近' }
  }

  const key = planKey(id, notice)
  if (scheduledKey === key && scheduledId === id) {
    // 切后台时 TrainPage 会再排一次同样的提醒：已经排过就别 cancel 再 schedule，
    // 跨桥调用在切后台瞬间可能被挂起，cancel 完没来得及 schedule 就等于把通知丢了
    pushTrace('schedule', `id=${id} 已在队列，跳过重复排期`)
    return { ok: true }
  }

  /**
   * 倒计时（1001）走原生 setAlarmClock：Doze / 省电策略都不会推迟它，
   * 锁屏、后台、通话中也能由 AlarmReceiver 用「闹钟」渠道响铃 + 弹窗。
   * 原生插件不可用或报错时自动退回 LocalNotifications；拉伸提醒仍走 LN。
   *
   * 准点率由三层保证：
   * 1. 原生 setAlarmClock（App 被杀也能触发）
   * 2. 模块级兜底定时器 —— JS 还活着就到点自己发
   * 3. LN 的 allowWhileIdle（原生通道不可用时的兜底）
   */
  const result = id === NOTIFY_ID ? await scheduleExactAlarm(notice) : await scheduleViaLN(id, notice, extra)

  // 权限只影响「能不能显示」，排完再查；查不到也不影响已经排好的闹钟
  void raceTimeout(ensureNotifyPermission(), 1500, false).then((ok) => {
    if (!ok) pushTrace('schedule', `id=${id} 提醒：通知权限未开启，到点可能看不到通知`)
  })

  return result
}

/** 原生 setAlarmClock 排倒计时；失败退回 LocalNotifications */
async function scheduleExactAlarm(notice: CountdownNotice): Promise<ScheduleResult> {
  const wrapped = await getExactAlarm()
  if (!wrapped) return scheduleViaLN(NOTIFY_ID, notice)
  try {
    const r = await raceTimeout<{ ok?: boolean; exact?: boolean } | null>(
      wrapped.P.set({ at: notice.at, title: notice.title, body: notice.body }),
      2500,
      null,
    )
    lastScheduledAt = notice.at
    rememberSchedule(notice.at)
    scheduledKey = planKey(NOTIFY_ID, notice)
    scheduledId = NOTIFY_ID
    countdownVia = 'native'
    countdownIdle = false
    if (r === null) {
      // 桥没回话：闹钟大概率已经排上了，按「已排」处理，别再走 LN 造成响两次；到点还有 JS 兜底
      pushTrace('schedule', `id=${NOTIFY_ID} at=${hhmmss(notice.at)} 原生闹钟调用超时（按已排处理）`)
      return { ok: true }
    }
    pushTrace(
      'schedule',
      `id=${NOTIFY_ID} at=${hhmmss(notice.at)} 原生闹钟已排 exact=${r?.exact !== false}`,
    )
    return { ok: true }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    pushTrace('schedule', `id=${NOTIFY_ID} 原生闹钟失败：${msg} → 退回 LocalNotifications`)
    return scheduleViaLN(NOTIFY_ID, notice)
  }
}

async function scheduleViaLN(
  id: number,
  notice: CountdownNotice,
  extra?: Record<string, unknown>,
): Promise<ScheduleResult> {
  /**
   * 精确闹钟未授权时**不再放弃排期**。
   * 插件内部会检测 canScheduleExactAlarms()，没权限就退化成 setAndAllowWhileIdle——
   * 可能晚几秒，但一定会响。之前的写法直接 return，等于「权限没给就永远收不到」，
   * 表现就是「休息结束回 APP 才响」。
   */
  const exact = await checkExactAlarm()

  try {
    const { LN } = await getLN()
    await ensureChannel(LN)
    await LN.cancel({ notifications: [{ id }] }).catch(() => {})

    lastScheduledAt = notice.at
    await LN.schedule({
      notifications: [
        {
          id,
          title: notice.title,
          body: notice.body,
          channelId: CHANNEL_ID,
          sound: SOUND_RES,
          smallIcon: 'ic_stat_icon_config_sample',
          extra,
          schedule: { at: new Date(notice.at), allowWhileIdle: true },
        },
      ],
    })

    // 排完立刻确认真的进了系统队列，否则等于没排
    const pending = await LN.getPending()
    const found = pending.notifications.some((n: any) => n.id === id)
    if (found) {
      rememberSchedule(notice.at)
      scheduledKey = planKey(id, notice)
      scheduledId = id
      if (id === NOTIFY_ID) {
        countdownVia = 'ln'
        countdownIdle = false
      }
    }
    pushTrace(
      'schedule',
      `id=${id} at=${hhmmss(notice.at)} exact=${exact} → ${found ? '已入队' : '未入队'}`,
    )
    return found ? { ok: true } : { ok: false, reason: 'not-scheduled' }
  } catch (e) {
    pushTrace('schedule', `id=${id} 异常：${e instanceof Error ? e.message : String(e)}`)
    return { ok: false, reason: 'error', detail: e instanceof Error ? e.message : String(e) }
  }
}

/** 安排一条到点通知；会先撤掉上一条，保证同一时刻只有一条 */
export async function scheduleCountdown(notice: CountdownNotice): Promise<ScheduleResult> {
  const r = await schedule(NOTIFY_ID, notice)
  if (r.ok) armFallback(notice)
  return r
}

/** 训练段结束后的拉伸提醒（15/20/30 分钟或自定义） */
export async function scheduleStretchReminder(
  at: number,
  sessionId: string,
  minutes: number,
): Promise<ScheduleResult> {
  return schedule(
    STRETCH_ID,
    { at, title: '该拉伸了', body: `休息了 ${minutes} 分钟，回来把剩下的拉伸做完吧` },
    { sessionId, kind: 'stretch' },
  )
}

/**
 * 兜底投递：到点如果系统闹钟还没投递，就自己发一条。
 *
 * 为什么放在模块级而不是组件里：
 * 训练页一旦卸载（退出、返回键、系统重建 WebView），组件里的定时器全没了，
 * 而通知恰恰是「人已经离开屏幕」时唯一还能提醒到他的东西。
 * 模块级定时器跟着 JS 上下文走，只要进程活着就能兜住。
 *
 * 三重保险，谁先到算谁的：
 * 1. 系统精确闹钟（准点，最理想）
 * 2. 这里的兜底（闹钟被 ROM 推迟时补上）
 * 3. 训练页的 pushNow（后台到点、JS 还活着时立刻发）
 * 每条投递前都查 isCountdownPending，已投递就跳过，不会响两次。
 */
let fallbackTimer: ReturnType<typeof setTimeout> | null = null

function clearFallback(): void {
  if (fallbackTimer) {
    clearTimeout(fallbackTimer)
    fallbackTimer = null
  }
}

function armFallback(notice: CountdownNotice): void {
  clearFallback()
  const delay = notice.at - Date.now() + 700 // 给系统闹钟 700ms 的先行机会
  if (delay <= 0 || delay > 2 * 60 * 60 * 1000) return
  fallbackTimer = setTimeout(() => {
    fallbackTimer = null
    void (async () => {
      try {
        if (await isCountdownPending()) {
          await cancelCountdown('兜底：闹钟还没投递，改由 JS 发')
          await postCountdownNow(notice.title, notice.body, false)
        } else {
          pushTrace('post', '兜底跳过：已投递')
        }
      } catch {
        /* noop */
      }
    })()
  }, delay)
}

async function cancelById(id: number): Promise<void> {
  if (id === NOTIFY_ID) {
    clearFallback()
    countdownVia = null
    countdownIdle = true
  }
  if (scheduledId === id) {
    scheduledKey = null
    scheduledId = null
  }
  if (!isNative()) return
  // 原生闹钟通道：cancel 同时撤掉 AlarmManager 里的闹钟和通知栏里的 1001
  if (id === NOTIFY_ID) {
    const wrapped = await getExactAlarm()
    if (wrapped) {
      try {
        await raceTimeout(wrapped.P.cancel(), 800, null)
      } catch {
        /* noop */
      }
    }
  }
  try {
    const { LN } = await getLN()
    await LN.cancel({ notifications: [{ id }] })
  } catch {
    /* noop */
  }
}

/** 撤掉待发通知（回到前台、跳过、退出时调用） */
/**
 * 立刻发一条通知，不走 AlarmManager。
 *
 * 部分国产 ROM 会把后台的精确闹钟推迟几十秒（实测 44s），
 * 但到点那一刻 WebView 的 JS 通常还活着 —— 与其等系统闹钟，不如自己发。
 * 系统闹钟保留作兜底（JS 真被冻结时才用得上）。
 */
export async function postCountdownNow(
  title: string,
  body: string,
  silent = true,
): Promise<boolean> {
  if (!isNative()) return false
  try {
    const { registerPlugin } = await import('@capacitor/core')
    const P = registerPlugin<any>('CountdownNotify')
    await P.post({ title, body, silent })
    pushTrace('post', `立刻投递「${title}」silent=${silent ? 1 : 0}`)
    return true
  } catch (e) {
    pushTrace('post', `失败：${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}

export interface CountdownDelivery {
  /** 通知栏里是否还留着 1001 */
  shown: boolean
  /** 最近一次投递时间（ms）：通知被点开/划掉后 shown 会变 false，但这里还留着 */
  lastPostedAt: number
}

/** 倒计时通知的投递状态；无法检测（Web / 测试 / 插件不可用）返回 null */
export async function countdownDelivery(): Promise<CountdownDelivery | null> {
  const wrapped = await getExactAlarm()
  if (!wrapped) return null
  try {
    const r = await raceTimeout<{ shown?: boolean; lastPostedAt?: number } | null>(wrapped.P.isShown(), 900, null)
    if (r === null) return null
    return {
      shown: r.shown === true,
      lastPostedAt: typeof r.lastPostedAt === 'number' ? r.lastPostedAt : 0,
    }
  } catch {
    return null
  }
}

/**
 * 收掉通知栏里已经响过的倒计时通知（1001），不动还没触发的闹钟。
 * 用在用户已经处理完到点提醒（进入下一组 / 退出训练）之后，避免旧通知一直挂着。
 */
export async function dismissDeliveredCountdown(): Promise<void> {
  if (!isNative()) return
  const d = await countdownDelivery()
  if (!d || !d.shown) return
  const wrapped = await getExactAlarm()
  if (!wrapped) return
  try {
    await raceTimeout(wrapped.P.dismissNotification(), 800, null)
    pushTrace('dismiss', `id=${NOTIFY_ID} 已收起到点通知（用户已处理）`)
  } catch {
    /* noop */
  }
}

/**
 * 这次到点（at）的系统通知是否已经投递过 —— 哪怕用户已经点开/划掉。
 * 用来避免「通知刚响过，用户点进来 App 又补响一遍」。
 */
export async function wasCountdownDelivered(at: number): Promise<boolean> {
  if (!at) return false
  const d = await countdownDelivery()
  if (!d) return false
  // 允许 1.5s 误差（系统闹钟与 JS 记录的时间戳不完全一致）
  return d.lastPostedAt > 0 && d.lastPostedAt >= at - 1500
}

/**
 * 这条倒计时提醒是否还没弹出来（true = 还没弹）。
 *
 * - 原生闹钟通道：看通知栏里有没有 1001（isShown）
 * - LocalNotifications 兜底通道：查 getPending 队列
 */
export async function isCountdownPending(): Promise<boolean> {
  if (!isNative()) return false
  if (countdownIdle) return false
  if (countdownVia !== 'ln') {
    const d = await countdownDelivery()
    if (d !== null) {
      if (d.shown) return false
      // 通知已经投递过、只是被点开/划掉了：也算「已响过」，别再当成还在队列里去补发或撤销
      if (lastScheduledAt > 0 && d.lastPostedAt >= lastScheduledAt - 1500) return false
      return true
    }
  }
  try {
    const { LN } = await getLN()
    const r = await raceTimeout<{ notifications: any[] } | null>(LN.getPending(), 900, null)
    if (r === null) {
      // 查不到就当作「还没弹」。宁可补发一条，也不要因为查询卡住而彻底静音。
      pushTrace('post', '查询待发队列超时，按未投递处理')
      return true
    }
    return r.notifications.some((n: any) => n.id === NOTIFY_ID)
  } catch {
    return true
  }
}

/**
 * 只撤销「还没弹出来」的通知。
 *
 * 回前台时如果无条件 cancel，会把已经弹出来的那条从通知栏删掉 ——
 * 表现就是「听到铃声，拿起手机一看，通知没了」。
 */
export async function cancelIfPending(why = ''): Promise<void> {
  if (!isNative()) return
  if (countdownIdle) {
    pushTrace('cancel', `id=${NOTIFY_ID} 跳过（当前没有待发提醒） ${why}`)
    return
  }
  try {
    if (!(await isCountdownPending())) {
      // 已经弹出来了，别删 —— 用户拿起手机一看通知没了更困惑
      const d = countdownVia !== 'ln' ? await countdownDelivery() : null
      const how = d && !d.shown ? '已投递，已点开/划掉' : '已投递，留在通知栏'
      pushTrace('cancel', `id=${NOTIFY_ID} 跳过（${how}） ${why}`)
      return
    }
    await cancelById(NOTIFY_ID)
    clearFallback()
    pushTrace('cancel', `id=${NOTIFY_ID} ${why}`)
  } catch {
    /* noop */
  }
}

export async function cancelCountdown(why = ''): Promise<void> {
  pushTrace('cancel', `id=${NOTIFY_ID} ${why}`)
  clearFallback()
  await cancelById(NOTIFY_ID)
}

export async function cancelStretchReminder(): Promise<void> {
  await cancelById(STRETCH_ID)
}

/** 用户点通知进来时，取出会话 id */
export async function onStretchReminderTap(handler: (sessionId: string) => void): Promise<() => void> {
  if (!isNative()) return () => {}
  try {
    const { LN } = await getLN()
    const h = await LN.addListener('localNotificationActionPerformed', (action: any) => {
      const extra = action?.notification?.extra
      if (extra?.kind === 'stretch' && extra?.sessionId) handler(String(extra.sessionId))
    })
    return () => void h.remove()
  } catch {
    return () => {}
  }
}

/** 立刻发一条 5 秒后的测试通知，用来验证「到底能不能弹」 */
export async function sendTestNotification(): Promise<ScheduleResult> {
  return schedule(TEST_ID, {
    at: Date.now() + 5000,
    title: '测试通知',
    body: '能看到这条说明通知通道是通的（5 秒后到达）',
  })
}

/** 设置页的「通知自检」：把失败原因摊开，方便定位 */
export async function diagnoseNotifications(): Promise<string> {
  if (!isNative()) return '当前是浏览器环境，不涉及系统通知。'
  const lines: string[] = []
  try {
    const { LN } = await getLN()

    const perm = await LN.checkPermissions()
    lines.push(`通知权限：${perm.display === 'granted' ? '已允许' : '未允许（' + perm.display + '）'}`)

    const exact = await checkExactAlarm()
    lines.push(
      `精确闹钟：${
        exact === 'granted' ? '已允许' : exact === 'denied' ? '未允许（到点提醒会失效）' : '无法检测'
      }`,
    )

    // 保活相关：电池优化白名单 / 是否在通话中 / 倒计时走的哪条通道
    const ds = await getDeviceState()
    lines.push(
      `电池优化：${
        ds.ignoringBattery === true
          ? '已忽略（白名单，后台不易被冻结）'
          : ds.ignoringBattery === false
            ? '未忽略（后台/息屏可能被冻结，建议点下面按钮加入白名单）'
            : '无法检测'
      }`,
    )
    lines.push(
      `通话状态：${ds.inCall ? '通话中（到点由系统通知响铃，不会提前撤通知）' : '未通话'}`,
    )
    lines.push(
      `倒计时通道：${
        countdownVia === 'native'
          ? '原生精确闹钟 setAlarmClock'
          : countdownVia === 'ln'
            ? 'LocalNotifications 兜底'
            : '本次启动还没排过'
      }`,
    )
    const delivery = await countdownDelivery()
    if (delivery) {
      const posted = delivery.lastPostedAt > 0 ? hhmmss(delivery.lastPostedAt) : ''
      if (delivery.shown) {
        lines.push(`倒计时通知：已弹出（通知栏里有 1001${posted ? ` · ${posted} 投递` : ''}）`)
      } else if (
        delivery.lastPostedAt > 0 &&
        lastScheduledAt > 0 &&
        delivery.lastPostedAt >= lastScheduledAt - 1500
      ) {
        // 通知响过、但被点开或划掉了：不是没弹，别再显示成「等待中或已撤」
        lines.push(`倒计时通知：已响过（${posted} 投递，通知已被点开/划掉）`)
      } else {
        lines.push('倒计时通知：未弹出（等待中或已撤）')
      }
    }

    const chans = await LN.listChannels().catch(() => null)
    const mine = chans?.channels?.find((c: any) => c.id === CHANNEL_ID)
    lines.push(
      mine
        ? `通知渠道：${CHANNEL_ID}（震动${mine.vibration ? '开' : '关'} · 重要度 ${mine.importance ?? '?'}）`
        : `通知渠道：尚未创建（进入训练后自动创建）`,
    )

    const pending = await LN.getPending()
    const ids = pending.notifications.map((n: any) => n.id)
    lines.push(`待发通知（LocalNotifications 队列）：${ids.length ? ids.join('、') : '无'}`)
    lines.push(`最近排期：${lastScheduleLabel()}`)
    lines.push(`切后台事件：${backgroundSeenLabel()}`)
    lines.push('')
    lines.push('最近记录：')
    // 现在日志能一键复制，多留一些；面板本身限高可滚动
    lines.push(dumpNotifyTrace(30))
  } catch (e) {
    lines.push('检测失败：' + (e instanceof Error ? e.message : String(e)))
  }
  return lines.join('\n')
}
