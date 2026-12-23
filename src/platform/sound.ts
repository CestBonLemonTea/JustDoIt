/**
 * 提示音：全部用 WebAudio 合成，不打包音频文件。
 *
 * 响度设计（v1.1.3 重做）：
 * - 纯正弦 + 0.2 增益在手机小喇叭上几乎听不见，所以加了「基频 + 八度泛音」两层
 * - 主增益可调（设置里的音量滑杆），默认 80
 * - 串一个压缩器兜底，避免拉满时削波破音
 */
export type SoundStyle = 'beep' | 'wood' | 'bell' | 'digital' | 'soft'

export const SOUND_STYLES: Array<{ id: SoundStyle; name: string; desc: string }> = [
  { id: 'beep', name: '经典滴声', desc: '短促清晰，最不容易漏听' },
  { id: 'wood', name: '木鱼', desc: '闷一点，夜里不刺耳' },
  { id: 'bell', name: '清脆铃', desc: '带尾音，像健身房的计时器' },
  { id: 'digital', name: '电子音', desc: '方波，老式秒表的感觉' },
  { id: 'soft', name: '轻提示', desc: '音量最低，戴耳机时用' },
]

let ctx: AudioContext | null = null
let master: GainNode | null = null
let comp: DynamicsCompressorNode | null = null
let volume = 0.8

/* 语音专用链路：低切 → tanh 软削波 → 主增益 */
let speechIn: BiquadFilterNode | null = null
let speechShaper: WaveShaperNode | null = null
let speechVolume = 3.9

/** 设置页的音量滑杆调用；0–100 */
export function setSoundVolume(v: number): void {
  volume = Math.max(0, Math.min(1, v / 100))
  if (master) master.gain.value = volume * 2
}

/**
 * 语音播报音量；0–100 映射到 0–6 倍的「驱动量」。
 *
 * 为什么需要单独一档，而且不能简单乘增益：
 * 提示音是单一频率的正弦，峰值因子只有 6dB；语音是宽频信号，峰值因子有 15–20dB。
 * 同样峰值下语音的 RMS 低 14dB —— 实测提示音 RMS 0.475、语音 0.095。
 * 单纯乘增益会把峰值顶穿，靠限幅器硬削反而破音。
 *
 * 所以这里用 tanh 软削波：小信号（语音的主体能量）被放大约 3 倍，
 * 峰值则被平滑地压到满幅以内。听感是「变响变厚」，不是「破音」。
 */
export function setSpeechVolume(v: number): void {
  const t = Math.max(0, Math.min(1, v / 100))
  speechVolume = t * 6
  if (speechShaper) speechShaper.curve = speechCurve(speechVolume)
}

/**
 * tanh 软削波曲线。
 *
 * 端点除以 tanh(drive) 归一化，保证满幅输入仍输出满幅 ——
 * 否则 drive 越大整体反而越小，和直觉相反。
 */
export function speechCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 4096
  // 显式用 ArrayBuffer 构造：TS 5.7 起 WaveShaperNode.curve 只接受非共享缓冲
  const curve = new Float32Array(new ArrayBuffer(n * 4))
  if (drive <= 0.001) return curve // 全 0 = 静音
  const k = Math.tanh(drive)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    curve[i] = Math.tanh(drive * x) / k
  }
  return curve
}

function getCtx(): AudioContext | null {
  try {
    if (!ctx) {
      const Ctor = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctor) return null
      ctx = new Ctor()
    }
    if (ctx.state === 'suspended') void ctx.resume()
    if (!master) {
      master = ctx.createGain()
      // 主增益允许超过 1：手机小喇叭本来就不够响，靠后面的限幅兜底
      master.gain.value = volume * 2
      // 压缩器只做「限幅」：阈值接近 0dB，只有冲顶时才压，不牺牲日常响度
      comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -2
      comp.knee.value = 2
      comp.ratio.value = 4
      comp.attack.value = 0.001
      comp.release.value = 0.08
      master.connect(comp)
      comp.connect(ctx.destination)

      /**
       * 语音专用链路：低切 → tanh 软削波 → 主增益
       *
       * 语音的峰值因子约 20dB（峰值 0.95 时 RMS 只有 0.095），
       * 而提示音是正弦，峰值因子只有 6dB。同样峰值下语音的 RMS 低 14dB，
       * 所以「音量拉满」也没用。
       *
       * 试过 DynamicsCompressorNode：语音峰值太密集，release 期间增益恢复不过来，
       * 实测 RMS 反而下降 0.1dB。换成 tanh 软削波后小信号能放大 3 倍、峰值不涨。
       */
      const hp = ctx.createBiquadFilter()
      hp.type = 'highpass'
      hp.frequency.value = 85 // 去掉低频隆隆声，把功率让给语音频段
      hp.Q.value = 0.7

      /**
       * 2.8kHz 提升 4dB：手机小喇叭在这个频段最敏感，
       * 而语音的清晰度（辅音、齿音）几乎全在这里。
       * 抬这一段不增加峰值，但感知响度明显上去 —— 广播和手机铃声都用这招。
       */
      const presence = ctx.createBiquadFilter()
      presence.type = 'peaking'
      presence.frequency.value = 2800
      presence.Q.value = 0.9
      presence.gain.value = 4

      speechShaper = ctx.createWaveShaper()
      speechShaper.curve = speechCurve(speechVolume)
      speechShaper.oversample = '4x' // 过采样降低削波产生的混叠

      hp.connect(presence)
      presence.connect(speechShaper)
      speechShaper.connect(master)
      speechIn = hp
    }
    return ctx
  } catch {
    return null
  }
}

/**
 * 用提示音同一条增益链播放一段音频。
 * 语音播报走这里，才能和提示音响度一致（提示音是 2 倍推力 + 限幅）。
 */
export function playBuffer(buffer: AudioBuffer): boolean {
  const ac = getCtx()
  if (!ac || !master) return false
  try {
    const src = ac.createBufferSource()
    src.buffer = buffer
    src.connect(master)
    src.start()
    return true
  } catch {
    return false
  }
}

/**
 * 播放语音：走语音专用链路（增益 + 低切 + 峰值压缩）。
 * 和 playBuffer 分开，是因为语音需要额外把峰值因子压下来，提示音不需要。
 */
export function playSpeech(buffer: AudioBuffer, onEnded?: () => void): boolean {
  const ac = getCtx()
  if (!ac || !speechIn) return false
  try {
    const src = ac.createBufferSource()
    src.buffer = buffer
    src.connect(speechIn)
    if (onEnded) src.onended = onEnded
    src.start()
    return true
  } catch {
    return false
  }
}

/**
 * 峰值归一化：把解码出来的语音缩放到目标峰值。
 *
 * 系统 TTS 引擎输出的电平因机型差异很大（实测有的只有峰值的 60%），
 * 不归一化就等于白白丢掉几个 dB。只放大不衰减 —— 本来就够响的不要再削。
 */
export function gainForPeak(peak: number, target = 0.95): number {
  if (!Number.isFinite(peak) || peak <= 0.001) return 1
  const g = target / peak
  return g > 1 ? Math.min(g, 8) : 1
}

/** 扫一遍缓冲区找峰值，返回放大倍数 */
export function normalizeBuffer(buffer: AudioBuffer, target = 0.95): AudioBuffer {
  let peak = 0
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i])
      if (a > peak) peak = a
    }
  }
  const g = gainForPeak(peak, target)
  if (g === 1) return buffer
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < data.length; i++) data[i] *= g
  }
  return buffer
}

/** 供语音模块解码用 */
export function audioContext(): AudioContext | null {
  return getCtx()
}

/** 移动端要求首次发声必须在用户手势里，训练页点「开始」时调一下 */
export function primeAudio(): void {
  getCtx()
}

type Wave = OscillatorType

function tone(
  ac: AudioContext,
  opts: {
    freq: number
    to?: number
    dur: number
    type: Wave
    gain: number
    at?: number
  },
): void {
  const t0 = ac.currentTime + (opts.at ?? 0)
  const osc = ac.createOscillator()
  const g = ac.createGain()
  osc.type = opts.type
  osc.frequency.setValueAtTime(opts.freq, t0)
  if (opts.to) osc.frequency.exponentialRampToValueAtTime(Math.max(40, opts.to), t0 + opts.dur)

  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, opts.gain), t0 + 0.006)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur)

  osc.connect(g)
  g.connect(master as GainNode)
  osc.start(t0)
  osc.stop(t0 + opts.dur + 0.03)
}

/** 主音 + 高八度泛音：手机小喇叭上更亮、更抓耳 */
function voice(
  ac: AudioContext,
  opts: { freq: number; to?: number; dur: number; type: Wave; gain: number; at?: number },
): void {
  tone(ac, opts)
  // 高八度 + 十二度泛音：手机小喇叭对 2~4kHz 最敏感，纯正弦听起来很"闷"
  tone(ac, { ...opts, freq: opts.freq * 2, gain: opts.gain * 0.5 })
  tone(ac, { ...opts, freq: opts.freq * 3, gain: opts.gain * 0.22 })
}

/** 倒计时最后一秒的「嘟」 */
export function playTick(style: SoundStyle): void {
  const ac = getCtx()
  if (!ac || volume <= 0) return
  switch (style) {
    case 'wood':
      tone(ac, { freq: 560, to: 220, dur: 0.11, type: 'triangle', gain: 1 })
      break
    case 'bell':
      voice(ac, { freq: 1180, dur: 0.3, type: 'sine', gain: 0.85 })
      break
    case 'digital':
      tone(ac, { freq: 1200, dur: 0.07, type: 'square', gain: 0.7 })
      break
    case 'soft':
      tone(ac, { freq: 660, dur: 0.15, type: 'sine', gain: 0.6 })
      break
    case 'beep':
    default:
      voice(ac, { freq: 880, dur: 0.12, type: 'sine', gain: 0.95 })
      break
  }
}

/** 到点 / 休息结束的连响 */
export function playAlarm(style: SoundStyle, times = 3): void {
  const ac = getCtx()
  if (!ac || volume <= 0) return
  for (let i = 0; i < times; i++) {
    const at = i * 0.24
    switch (style) {
      case 'wood':
        tone(ac, { freq: 520, to: 210, dur: 0.12, type: 'triangle', gain: 1, at })
        break
      case 'bell':
        voice(ac, { freq: 1180, dur: 0.36, type: 'sine', gain: 0.9, at })
        break
      case 'digital':
        tone(ac, { freq: 1240, dur: 0.08, type: 'square', gain: 0.75, at })
        tone(ac, { freq: 930, dur: 0.08, type: 'square', gain: 0.75, at: at + 0.09 })
        break
      case 'soft':
        tone(ac, { freq: 660, dur: 0.17, type: 'sine', gain: 0.65, at })
        break
      case 'beep':
      default:
        voice(ac, { freq: 880, dur: 0.13, type: 'sine', gain: 1, at })
        break
    }
  }
}

/** 设置页试听：放一遍「最后 5 秒」的节奏 */
export function previewSound(style: SoundStyle): void {
  const ac = getCtx()
  if (!ac) return
  for (let i = 0; i < 3; i++) {
    window.setTimeout(() => playTick(style), i * 350)
  }
  window.setTimeout(() => playAlarm(style, 2), 1100)
}
