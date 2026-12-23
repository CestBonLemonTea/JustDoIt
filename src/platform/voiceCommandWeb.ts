/**
 * VoiceCommand 的 Web 实现：只用于浏览器里开发 / 端到端测试。
 *
 * 真机走原生插件 VoiceCommandPlugin.java。这里默认 available=false，
 * 设置页在网页里打开开关会直接提示不可用；本地开发时通过 window.__voiceMock
 * 模拟识别文本，验证训练页的命令门控。
 */
type TextCb = (d: { text: string; kind: string }) => void

const textCbs = new Set<TextCb>()
let available = false
let listening = false

export const VoiceCommandWeb = {
  async isAvailable() {
    return { available }
  },
  async requestMic() {
    return { granted: true }
  },
  async start() {
    listening = true
  },
  async stop() {
    listening = false
  },
  async addListener(eventName: string, listener: any) {
    if (eventName === 'text') textCbs.add(listener)
    return {
      remove: async () => {
        textCbs.delete(listener)
      },
    }
  },
}

const devHost =
  typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)

if (devHost) {
  ;(window as any).__voiceMock = {
    setAvailable(v: boolean) {
      available = v
    },
    emit(text: string) {
      if (!listening) return
      textCbs.forEach((cb) => cb({ text, kind: 'partial' }))
    },
    isListening() {
      return listening
    },
  }
}
