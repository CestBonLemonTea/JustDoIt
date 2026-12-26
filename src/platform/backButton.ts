/**
 * Android 物理返回键（P2）
 * 浏览器里没有这个能力，只有 Capacitor 原生壳才有。
 * 处理顺序：后注册的先处理（训练页/弹窗 > 路由栈）。
 * 谁都没接住 → 最小化 App，而不是直接退出（避免训练中误触丢进度）。
 */
export type BackHandler = () => boolean

const handlers: BackHandler[] = []
/** 路由栈兜底：永远最后执行，避免被子组件的 effect 顺序影响 */
let rootHandler: BackHandler | null = null

export function setRootBackHandler(h: BackHandler): () => void {
  rootHandler = h
  return () => {
    if (rootHandler === h) rootHandler = null
  }
}

export function pushBackHandler(h: BackHandler): () => void {
  handlers.push(h)
  return () => {
    const i = handlers.indexOf(h)
    if (i >= 0) handlers.splice(i, 1)
  }
}

/** 供测试与调试用：手动触发一次返回 */
export function dispatchBack(): boolean {
  for (let i = handlers.length - 1; i >= 0; i--) {
    try {
      if (handlers[i]()) return true
    } catch {
      /* 单个 handler 出错不影响其他 */
    }
  }
  // 页面内浮层/训练页都没接住，才轮到路由退栈
  if (rootHandler) {
    try {
      if (rootHandler()) return true
    } catch {
      /* noop */
    }
  }
  return false
}

/* ---------------- 根页面：返回键 → 退出确认弹窗 ---------------- */
/** 根页面收到返回时请求弹「退出应用？」确认框（由 App 注册） */
let exitRequest: (() => void) | null = null

export function setExitRequestHandler(fn: (() => void) | null): () => void {
  exitRequest = fn
  return () => {
    if (exitRequest === fn) exitRequest = null
  }
}

/**
 * 一次完整的硬件返回处理：
 * 1. 页面 / 弹窗 / 路由栈接住 → 消费掉；
 * 2. 谁都没接住（已在根页面）→ 请求 App 弹「退出应用？」确认框。
 */
export function handleBackPress(): boolean {
  if (dispatchBack()) return true
  exitRequest?.()
  return true
}

function isNative(): boolean {
  const cap = (window as any).Capacitor
  return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform())
}

let inited = false

export async function initHardwareBack(): Promise<void> {
  if (inited || !isNative()) return
  inited = true
  try {
    const { App } = await import('@capacitor/app')
    await App.addListener('backButton', () => {
      /**
       * 页面/弹窗/路由接住了就消费掉；
       * 已经在根页面（今日 / 周计划 / 历史 / 设置）且没有弹窗或二级页接住：
       * 弹「退出应用？」确认框，确认后彻底退出并结束进程（不再用「再按一次退出」）。
       */
      handleBackPress()
    })
  } catch {
    /* 插件不可用时静默降级 */
  }
}
