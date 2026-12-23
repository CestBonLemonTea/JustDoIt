/**
 * 语音播报（TTS）。
 *
 * 走系统 TTS 引擎（插件封装 android.speech.tts.TextToSpeech），离线、免费。
 * 中文引擎是否可用因机型而异（ColorOS 一般带讯飞语音引擎，但可能没下中文包），
 * 所以这里一律「失败静默」——播不出来也绝不能打断训练。
 *
 * 踩过的坑：Capacitor 的插件对象是 Proxy，不能从 async 函数里直接 return，
 * 否则 Promise 解析时会把它当 thenable 去调 .then()，报
 * "TextToSpeech.then() is not implemented"。必须用对象包一层。
 */

import { playSpeech, audioContext, normalizeBuffer } from './sound'

let lastText = ''
let lastAt = 0
/** 缓存探测结果，避免每次播报都查一遍引擎 */
let zhOk: boolean | null = null
/** 系统音色列表缓存：插件返回的顺序按 name 排序，索引就是 speak({voice}) 用的索引 */
let voiceCache: VoiceInfo[] | null = null

/* ------------------------- 播报状态（语音控制避让用） ------------------------- */

/**
 * 语音控制不能听见 App 自己的播报 —— 尤其「时间到，换边」里就带着「换边」两个字，
 * 不避让等于自己触发自己。所以这里维护一个「正在说话」状态，播报期间暂停监听。
 *
 * 注意必须在 speak / speakLoud 一进来就同步置位，不能等合成完成，
 * 否则合成那几百毫秒里麦克风已经开着，会录到播报开头。
 */
let speaking = false
let speakToken = 0
let speakTimer: ReturnType<typeof setTimeout> | null = null
const speakingListeners = new Set<(busy: boolean) => void>()

function setSpeaking(busy: boolean): void {
  if (speaking === busy) return
  speaking = busy
  speakingListeners.forEach((fn) => fn(busy))
}

export function isTtsSpeaking(): boolean {
  return speaking
}

export function onTtsSpeakingChange(fn: (busy: boolean) => void): () => void {
  speakingListeners.add(fn)
  return () => {
    speakingListeners.delete(fn)
  }
}

/** 按字数估一个保守的播报时长（毫秒），到点兜底释放 */
function estimateSpeechMs(text: string): number {
  return Math.max(1500, text.length * 280 + 1200)
}

function beginSpeaking(ms: number): number {
  const token = ++speakToken
  setSpeaking(true)
  if (speakTimer) clearTimeout(speakTimer)
  speakTimer = setTimeout(() => {
    if (token === speakToken) {
      speakTimer = null
      setSpeaking(false)
    }
  }, ms)
  return token
}

function endSpeaking(token: number, grace = 250): void {
  if (token !== speakToken) return
  if (speakTimer) clearTimeout(speakTimer)
  speakTimer = setTimeout(() => {
    if (token === speakToken) {
      speakTimer = null
      setSpeaking(false)
    }
  }, grace)
}

export interface VoiceInfo {
  /** 传给 speak 的索引 */
  index: number
  /** 引擎内部名，唯一，用来持久化 */
  uri: string
  /** 展示用短名 */
  label: string
  /** true = 离线音色，false = 需要联网 */
  local: boolean
}

async function getTTS() {
  const mod = await import('@capacitor-community/text-to-speech')
  return { TTS: mod.TextToSpeech }
}

function isNative(): boolean {
  const cap = (window as any).Capacitor
  return Boolean(cap?.isNativePlatform?.())
}

/** 浏览器里退化到 Web Speech API，只为了让开发环境不报错 */
function webSpeak(text: string, rate: number): void {
  try {
    const syn = window.speechSynthesis
    if (!syn) return
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'zh-CN'
    u.rate = rate
    syn.speak(u)
  } catch {
    /* noop */
  }
}

/**
 * 列出中文音色。
 *
 * 插件把系统 voice 按 name 排序后返回，name 只有「Chinese China」这种笼统标签，
 * 真正区分音色的是 voiceURI（如 cmn-cn-x-ccc-local），所以展示用 URI。
 */
export async function listZhVoices(): Promise<VoiceInfo[]> {
  if (!isNative()) return []
  if (voiceCache) return voiceCache
  try {
    const { TTS } = await getTTS()
    const { voices } = await TTS.getSupportedVoices()
    const out: VoiceInfo[] = []
    voices.forEach((v: any, i: number) => {
      const lang: string = v.lang || ''
      if (!/^zh/i.test(lang)) return
      const uri: string = v.voiceURI || v.name || `voice-${i}`
      out.push({
        index: i,
        uri,
        label: uri.replace(/-(local|network)$/i, ''),
        local: v.localService !== false,
      })
    })
    // 离线优先：联网音色断网就播不出来
    out.sort((a, b) => Number(b.local) - Number(a.local) || a.label.localeCompare(b.label))
    voiceCache = out
    return out
  } catch {
    return []
  }
}

/**
 * 探测中文是否可用。设置页的「试听」会先调这个，
 * 不可用时可以直接提示用户去装语音引擎。
 */
export async function probeTts(): Promise<{ native: boolean; zh: boolean; detail: string }> {
  if (!isNative()) {
    const ok = typeof window !== 'undefined' && 'speechSynthesis' in window
    return { native: false, zh: ok, detail: ok ? '浏览器 Web Speech' : '当前环境不支持' }
  }
  try {
    const { TTS } = await getTTS()
    voiceCache = null
    const { languages } = await TTS.getSupportedLanguages()
    const zh = (languages || []).some((l) => /^zh/i.test(l))
    zhOk = zh
    return {
      native: true,
      zh,
      detail: zh
        ? `支持中文 · ${(languages || []).filter((l) => /^zh/i.test(l)).join(' / ')}（点试听确认语音包已下载）`
        : `引擎不支持中文（共 ${(languages || []).length} 种语言）`,
    }
  } catch (e) {
    zhOk = false
    return { native: true, zh: false, detail: `引擎调用失败：${(e as Error)?.message ?? e}` }
  }
}

/**
 * 说一句话。刻意不返回失败原因——调用方都是「说完就完」的场景，
 * 播报失败不该影响训练流程。
 */
export async function speak(
  text: string,
  opts: { rate?: number; voice?: string } = {},
): Promise<boolean> {
  const clean = text.trim()
  if (!clean) return false

  // 同一句话 400ms 内不重复：effect 抖动时会连着触发两次
  const now = Date.now()
  // 换音色试听时会用同一句话，所以去重键要带上音色
  const key = clean + '|' + (opts.voice ?? '')
  if (key === lastText && now - lastAt < 400) return true
  lastText = key
  lastAt = now

  const rate = Math.max(0.5, Math.min(2, opts.rate ?? 1))
  // 语音控制避让：一进来就置忙，按字数估时兜底释放
  const token = beginSpeaking(estimateSpeechMs(clean))

  if (!isNative()) {
    webSpeak(clean, rate)
    return true
  }
  try {
    const { TTS } = await getTTS()
    let voice: number | undefined
    if (opts.voice) {
      const list = await listZhVoices()
      const hit = list.find((v) => v.uri === opts.voice)
      // 音色列表变了（换了引擎）就退回默认，不要报错
      if (hit) voice = hit.index
    }
    await TTS.speak({ text: clean, lang: 'zh-CN', rate, pitch: 1, volume: 1, ...(voice !== undefined ? { voice } : {}) })
    return true
  } catch {
    /**
     * 常见失败：引擎声称支持中文，但语音包没下载（Android 报 -7 Failed to read text）。
     * 训练中一律静默，只有「试听」会把失败暴露给用户。
     */
    endSpeaking(token, 0)
    return false
  }
}

/* ---------------- 大音量播报 ---------------- */

/**
 * 系统 TTS 的播放音量上限是 1.0，而提示音是数字放大 2 倍的，
 * 所以直接播报永远比提示音小一截。
 *
 * 这里改成：原生合成成 WAV → WebAudio 解码 → 峰值归一化 → 语音专用链路播放。
 * 语音链路额外做了「低切 + 峰值压缩」，把 RMS 抬上来 ——
 * 只调增益没用，因为语音的峰值因子有 20dB，能量密度天生比正弦提示音低 14dB。
 */
const loudCache = new Map<string, AudioBuffer>()

function base64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

/** 合成并归一化一段语音，放进缓存。失败返回 null */
async function loadLoud(
  clean: string,
  opts: { rate?: number; voice?: string },
): Promise<AudioBuffer | null> {
  const key = `${clean}|${(opts.rate ?? 1).toFixed(2)}|${opts.voice ?? ''}`
  const hit = loudCache.get(key)
  if (hit) return hit
  try {
    const { registerPlugin } = await import('@capacitor/core')
    const P = registerPlugin<any>('LoudTts')
    const { base64 } = await P.synthesize({
      text: clean,
      rate: opts.rate ?? 1,
      voice: opts.voice ?? '',
    })
    const ac = audioContext()
    if (!ac || !base64) return null
    const audio = normalizeBuffer(await ac.decodeAudioData(base64ToBuffer(base64)))
    if (loudCache.size > 40) loudCache.clear()
    loudCache.set(key, audio)
    return audio
  } catch {
    return null
  }
}

export async function speakLoud(
  text: string,
  opts: { rate?: number; voice?: string } = {},
): Promise<boolean> {
  const clean = text.trim()
  if (!clean) return false
  if (!isNative()) return speak(clean, opts)

  // 同步置忙：不能等合成完，否则这几百毫秒里语音控制还在听
  const token = beginSpeaking(estimateSpeechMs(clean))
  const audio = await loadLoud(clean, opts)
  if (audio) {
    const ok = playSpeech(audio, () => endSpeaking(token, 200))
    if (ok) return true
  }
  // 合成失败（引擎不支持写文件 / 网络音色等）→ 退回系统 TTS
  return speak(clean, opts)
}

/**
 * 预合成：把接下来要说的话提前合成好，避免到点时现合成导致延迟。
 *
 * 3-2-1 报数对时间很敏感，第一次播「三」时如果现合成，
 * 通常会晚 200-500ms，听起来就是「三」落在了不该落的地方。
 */
export async function prewarmLoud(
  texts: string[],
  opts: { rate?: number; voice?: string } = {},
): Promise<void> {
  if (!isNative()) return
  for (const t of texts) {
    const clean = t.trim()
    if (!clean) continue
    await loadLoud(clean, opts)
  }
}

/** 立刻打断当前播报（离开训练页、切换阶段时用） */
export async function stopTts(): Promise<void> {
  // 主动打断：立刻释放「正在说话」，让语音控制可以恢复监听
  speakToken++
  if (speakTimer) {
    clearTimeout(speakTimer)
    speakTimer = null
  }
  setSpeaking(false)
  try {
    if (!isNative()) {
      window.speechSynthesis?.cancel()
      return
    }
    const { TTS } = await getTTS()
    await TTS.stop()
  } catch {
    /* noop */
  }
}

/**
 * 打开系统的「文字转语音输出」设置页。
 *
 * 不能再用插件的 openInstall()：它发 ACTION_CHECK_TTS_DATA（API 23 已废弃），
 * 且先 resolveActivity 再 startActivity，Android 11+ 包可见性下恒为 null，
 * 表现为「点了没反应」或「背景闪一下就没了」。
 * 改走自己的 TtsSettings 插件，直接 startActivity + 多 action 兜底。
 */
export async function openTtsInstall(): Promise<{ ok: boolean; exact: boolean }> {
  if (!isNative()) return { ok: false, exact: false }
  try {
    const { registerPlugin } = await import('@capacitor/core')
    const P = registerPlugin<any>('TtsSettings')
    const r = await P.open()
    return { ok: true, exact: r?.exact !== false }
  } catch {
    return { ok: false, exact: false }
  }
}
