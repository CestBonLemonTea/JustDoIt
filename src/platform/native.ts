/**
 * 平台适配层：震动 / 屏幕常亮 / 提示音。
 * 现在走 Web API；将来接 Capacitor 时只改这一层，业务代码不动。
 */
type AnyWindow = Window & {
  Capacitor?: {
    isNativePlatform?: () => boolean
    Plugins?: Record<string, any>
  }
}

const w = window as AnyWindow

function capacitorPlugin<T = any>(name: string): T | null {
  try {
    if (w.Capacitor?.isNativePlatform?.() && w.Capacitor.Plugins?.[name]) {
      return w.Capacitor.Plugins[name] as T
    }
  } catch {
    /* noop */
  }
  return null
}

export const VIBRATE_SAFETY_MS = 60_000

let vibrateTimer: number | null = null
let vibrateStopAt = 0

export const haptics = {
  supported(): boolean {
    return typeof navigator !== 'undefined' && 'vibrate' in navigator
  },

  /** 单次短震（跳过/完成/长按反馈） */
  tap(ms = 30): void {
    const native = capacitorPlugin<{ impact: (o: any) => Promise<void> }>('Haptics')
    if (native) {
      void native.impact({ style: 'MEDIUM' })
      return
    }
    try {
      navigator.vibrate?.(ms)
    } catch {
      /* noop */
    }
  },

  /** 休息到点的节奏震动 [0,200,100,200,100,200] */
  alarmPattern(): void {
    const native = capacitorPlugin<{ vibrate: (o: any) => Promise<void> }>('Haptics')
    if (native) {
      void native.vibrate({ duration: 600 })
      return
    }
    try {
      navigator.vibrate?.([0, 200, 100, 200, 100, 200])
    } catch {
      /* noop */
    }
  },

  /** 持续震动（动作到点），60 秒安全上限 */
  startContinuous(pattern: number[] = [400, 220], capMs = VIBRATE_SAFETY_MS): void {
    this.stop()
    vibrateStopAt = Date.now() + capMs
    const loop = () => {
      if (Date.now() >= vibrateStopAt) {
        this.stop()
        return
      }
      try {
        navigator.vibrate?.(pattern)
      } catch {
        /* noop */
      }
    }
    loop()
    vibrateTimer = window.setInterval(loop, pattern.reduce((a, b) => a + b, 0) + 20)
  },

  stop(): void {
    if (vibrateTimer !== null) {
      window.clearInterval(vibrateTimer)
      vibrateTimer = null
    }
    try {
      navigator.vibrate?.(0)
    } catch {
      /* noop */
    }
  },
}

let keepAwakeEnabled = false
type WakeSentinel = { release: () => Promise<void>; addEventListener?: (t: string, fn: () => void) => void }
let wakeSentinel: WakeSentinel | null = null

async function requestWakeLock(): Promise<void> {
  if (!keepAwakeEnabled) return
  const nav = navigator as Navigator & {
    wakeLock?: { request: (t: string) => Promise<WakeSentinel> }
  }
  if (!nav.wakeLock) return
  try {
    wakeSentinel = await nav.wakeLock.request('screen')
    // 系统回收后（切后台、来电等）如果仍需要常亮，就重新申请
    wakeSentinel.addEventListener?.('release', () => {
      wakeSentinel = null
      if (keepAwakeEnabled && document.visibilityState === 'visible') {
        window.setTimeout(() => void requestWakeLock(), 300)
      }
    })
  } catch {
    /* 不支持或用户拒绝，交给系统默认行为 */
  }
}

function isNative(): boolean {
  try {
    return !!w.Capacitor?.isNativePlatform?.()
  } catch {
    return false
  }
}

/** 原生桥在 Android WebView 里由 native-bridge.js 注入；Web 端没有，用来避免无谓的跨桥等待 */
function hasNativeBridge(): boolean {
  return isNative() && typeof (w.Capacitor as any)?.nativePromise === 'function'
}

async function keepAwakePlugin(): Promise<{ P: any } | null> {
  if (!hasNativeBridge()) return null
  try {
    const { registerPlugin } = await import('@capacitor/core')
    // 用对象包一层：Capacitor 插件是 Proxy，直接 return 会被 Promise 当 thenable 卡住
    return { P: registerPlugin<any>('KeepAwake') }
  } catch {
    return null
  }
}

export const keepAwake = {
  /** 开启训练常亮（设置里打开才调用） */
  async on(): Promise<void> {
    keepAwakeEnabled = true
    const wrapped = await keepAwakePlugin()
    if (wrapped) {
      try {
        await wrapped.P.keepAwake()
        return
      } catch {
        /* 插件失败则退回 Web API */
      }
    }
    await requestWakeLock()
  },
  async off(): Promise<void> {
    keepAwakeEnabled = false
    const wrapped = await keepAwakePlugin()
    if (wrapped) {
      try {
        await wrapped.P.allowSleep()
      } catch {
        /* noop */
      }
    }
    try {
      await wakeSentinel?.release()
    } catch {
      /* noop */
    }
    wakeSentinel = null
  },
}

/* 回到前台时如果还需要常亮，重新申请（WakeLock 在页面隐藏时会被系统释放） */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && keepAwakeEnabled && !wakeSentinel) {
    void requestWakeLock()
  }
})

let audioCtx: AudioContext | null = null

/** 提示音，默认关闭（决策五） */
export function beep(times = 1): void {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctx) return
    audioCtx = audioCtx ?? new Ctx()
    const ctx = audioCtx
    for (let i = 0; i < times; i++) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = 880
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.28)
      gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + i * 0.28 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.28 + 0.22)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(ctx.currentTime + i * 0.28)
      osc.stop(ctx.currentTime + i * 0.28 + 0.24)
    }
  } catch {
    /* noop */
  }
}
