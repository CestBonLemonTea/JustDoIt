/**
 * 保活自检用的设备状态（原生插件 DeviceState）：
 * - 是否已加入电池优化白名单；
 * - 当前是否在通话中（来电/通话时 WebAudio 可能被系统压掉，不能提前撤通知）。
 *
 * 浏览器 / 测试环境没有原生桥时直接返回安全默认值，不等待跨桥调用。
 */
export interface DeviceStateInfo {
  /** null = 无法检测（Web 或插件不可用） */
  ignoringBattery: boolean | null
  inCall: boolean
  audioMode: number | null
}

const FALLBACK: DeviceStateInfo = { ignoringBattery: null, inCall: false, audioMode: null }

function hasNativeBridge(): boolean {
  try {
    const cap = (window as any).Capacitor
    return !!(cap?.isNativePlatform?.() && typeof cap?.nativePromise === 'function')
  } catch {
    return false
  }
}

async function deviceStatePlugin(): Promise<{ P: any } | null> {
  if (!hasNativeBridge()) return null
  try {
    const { registerPlugin } = await import('@capacitor/core')
    // 包一层对象：插件 Proxy 不能直接作为 async 返回值，否则会被 Promise 当 thenable
    return { P: registerPlugin<any>('DeviceState') }
  } catch {
    return null
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: T): Promise<T> {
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

export async function getDeviceState(): Promise<DeviceStateInfo> {
  const wrapped = await deviceStatePlugin()
  if (!wrapped) return FALLBACK
  try {
    const r = await withTimeout<any>(wrapped.P.state(), 700, null)
    if (!r) return FALLBACK
    return {
      ignoringBattery:
        typeof r.ignoringBatteryOptimizations === 'boolean' ? r.ignoringBatteryOptimizations : null,
      inCall: r.inCall === true,
      audioMode: typeof r.audioMode === 'number' ? r.audioMode : null,
    }
  } catch {
    return FALLBACK
  }
}

/** 当前是否在通话中（来电 / 通话 / 铃声阶段）；查询失败按未通话处理 */
export async function isInCall(): Promise<boolean> {
  if (!hasNativeBridge()) return false
  try {
    const wrapped = await deviceStatePlugin()
    if (!wrapped) return false
    const r = await withTimeout<any>(wrapped.P.state(), 500, null)
    return r?.inCall === true
  } catch {
    return false
  }
}

/** 打开系统的电池优化设置；Web 或失败返回 false */
export async function openBatterySettings(): Promise<boolean> {
  const wrapped = await deviceStatePlugin()
  if (!wrapped) return false
  try {
    const r = await withTimeout<any>(wrapped.P.openBatterySettings(), 1500, null)
    return r?.ok === true
  } catch {
    return false
  }
}
