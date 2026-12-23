/**
 * 语音控制（原生插件封装）。
 *
 * 插件 VoiceCommandPlugin 只负责「持续听 + 把识别文本发给 JS」，
 * 关键词匹配与阶段门控在 domain/voice.ts 里，这里只做能力探测、权限与开关。
 *
 * 任何一步失败都返回 false / reason，调用方直接退回手动按钮，绝不阻塞训练。
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

interface VoiceCommandPlugin {
  isAvailable(): Promise<{ available: boolean }>
  requestMic(): Promise<{ granted: boolean }>
  start(): Promise<void>
  stop(): Promise<void>
  setKeyCapture(options: { enabled: boolean }): Promise<void>
  addListener(eventName: 'text', listener: (d: { text: string; kind: string }) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'error', listener: (d: { code: string }) => void): Promise<PluginListenerHandle>
}

const VoiceCommand = registerPlugin<VoiceCommandPlugin>('VoiceCommand', {
  web: () => import('./voiceCommandWeb').then((m) => m.VoiceCommandWeb),
})

function isNative(): boolean {
  const cap = (window as any).Capacitor
  return Boolean(cap?.isNativePlatform?.())
}

/** 是否运行在 Android App 里（设置页用来提示按键控制只在 App 生效） */
export function isNativeApp(): boolean {
  return isNative()
}

export interface VoiceProbe {
  ok: boolean
  reason?: 'web' | 'unavailable' | 'error'
}

/** 探测当前设备是否有可用的语音识别服务 */
export async function probeVoiceControl(): Promise<VoiceProbe> {
  if (!isNative()) return { ok: false, reason: 'web' }
  try {
    const r = await VoiceCommand.isAvailable()
    return r.available ? { ok: true } : { ok: false, reason: 'unavailable' }
  } catch {
    return { ok: false, reason: 'error' }
  }
}

/** 申请麦克风权限（首次会弹系统授权框） */
export async function ensureVoicePermission(): Promise<boolean> {
  if (!isNative()) return false
  try {
    const r = await VoiceCommand.requestMic()
    return Boolean(r?.granted)
  } catch {
    return false
  }
}

/** 订阅识别文本（kind: kws 离线关键词 / key 音量键）；返回取消订阅函数 */
export async function subscribeVoice(
  onText: (text: string, kind: string) => void,
  onError?: (code: string) => void,
): Promise<() => void> {
  if (!isNative()) return () => {}
  try {
    const h1 = await VoiceCommand.addListener('text', (d) => onText(d.text, d.kind))
    const h2 = await VoiceCommand.addListener('error', (d) => onError?.(d.code))
    return () => {
      void h1.remove()
      void h2.remove()
    }
  } catch {
    return () => {}
  }
}

/** 开始监听；已在监听时重复调用也无妨（原生侧幂等） */
export async function startVoiceListening(): Promise<boolean> {
  if (!isNative()) return false
  try {
    await VoiceCommand.start()
    return true
  } catch {
    return false
  }
}

export async function stopVoiceListening(): Promise<void> {
  if (!isNative()) return
  try {
    await VoiceCommand.stop()
  } catch {
    /* noop */
  }
}

/** 开关音量键 / 耳机键捕获（仅训练中可推进的阶段打开，其余时候音量键照常调音量） */
export async function setKeyCapture(enabled: boolean): Promise<void> {
  if (!isNative()) return
  try {
    await VoiceCommand.setKeyCapture({ enabled })
  } catch {
    /* noop */
  }
}
