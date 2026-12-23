/**
 * 语音控制：固定命令 + 阶段门控（v1.16.2）。
 *
 * 纯函数，不碰原生插件也不碰状态机，方便单测。
 * 设计原则：语音只是「另一种按按钮」，命令直接对应界面按钮文案
 * （开始 / 下一组 / 完成 / 换边 / 跳过休息 / 暂停 / 继续），只在对应阶段生效。
 * 仍不开放跳过本组 / 跳过动作 / 结束训练，误识别最多提前换边、完成一组或跳过休息，
 * 手动就能修正。
 */
import type { Phase } from './machine'

export type VoiceCommand = 'swap' | 'next' | 'begin' | 'skip-rest' | 'pause' | 'resume'
export type VoiceAction =
  | 'switch-side'
  | 'complete'
  | 'begin'
  | 'close-alarm'
  | 'skip-rest'
  | 'pause'
  | 'resume'

/** 去掉空白与常见标点，识别结果里经常夹空格/逗号 */
function normalize(text: string): string {
  return (text || '').replace(/[\s，。,.!！?？、;；:：]/g, '')
}

/**
 * 从识别文本里匹配固定命令。
 *
 * 顺序有讲究：先匹配「跳过休息 / 继续拉伸」这类长词，再匹配「暂停 / 继续」，
 * 最后才是「下一组 / 开始」——否则「开始下一组」会被拆成「开始」。
 */
export function matchVoiceCommand(text: string): VoiceCommand | null {
  const t = normalize(text)
  if (!t) return null
  if (/跳过休息|开始正式训练|继续拉伸/.test(t)) return 'skip-rest'
  if (/暂停/.test(t)) return 'pause'
  if (/继续/.test(t)) return 'resume'
  if (/换边|换一边|换到另一边|换另一边|换到另一侧|换另一侧/.test(t)) return 'swap'
  if (/下一组|下一个|完成/.test(t)) return 'next'
  if (/开始/.test(t)) return 'begin'
  return null
}

/**
 * 当前阶段要不要开着麦克风监听。
 * 休息阶段也听：按钮上写着「跳过休息 / 继续拉伸」，用户会说这句。
 */
export function shouldListenForVoice(phase: Phase): boolean {
  return (
    phase === 'SET_READY' ||
    phase === 'SET_ACTIVE' ||
    phase === 'SET_TIMING' ||
    phase === 'SET_TIMEUP' ||
    phase === 'REST' ||
    phase === 'TRANSITION_REST' ||
    phase === 'REST_ALARM'
  )
}

/**
 * 音量键只在「动作推进」阶段接管。
 * 休息时用户可能正拿手机调音量/切歌，音量键要留给系统。
 */
export function shouldCaptureKeys(phase: Phase): boolean {
  return (
    phase === 'SET_READY' ||
    phase === 'SET_ACTIVE' ||
    phase === 'SET_TIMING' ||
    phase === 'SET_TIMEUP' ||
    phase === 'REST_ALARM'
  )
}

const ACTIVE_PHASES: Phase[] = ['SET_ACTIVE', 'SET_TIMING', 'SET_TIMEUP']

/**
 * 命令在当前阶段对应哪个操作；返回 null 表示这一下不该响应。
 *
 * - 换边：只在每侧动作的左侧、且已经开始做之后（ACTIVE/TIMING/TIMEUP）生效，
 *   就绪态说「换边」不响应，避免还没做左侧就跳过。
 * - 下一组 / 完成：就绪态 → 开始；进行中/时间到 → 完成；休息结束页 → 开始下一组。
 *   休息倒计时进行中不响应，避免音乐里蹦出「下一组」把休息跳掉。
 * - 开始：就绪态 → 开始；休息结束页 → 开始下一组；过渡休息页（按钮写着「开始正式训练」）→ 跳过过渡。
 * - 跳过休息：只在休息 / 过渡休息阶段生效。
 * - 暂停 / 继续：只在计时动作（SET_TIMING）生效；「继续」在过渡休息页等同「继续拉伸」。
 */
export function voiceActionFor(
  cmd: VoiceCommand,
  phase: Phase,
  opts: { perSide: boolean; side: 0 | 1; paused?: boolean },
): VoiceAction | null {
  if (cmd === 'swap') {
    if (!opts.perSide || opts.side !== 0) return null
    return ACTIVE_PHASES.includes(phase) ? 'switch-side' : null
  }
  if (cmd === 'pause') {
    return phase === 'SET_TIMING' && !opts.paused ? 'pause' : null
  }
  if (cmd === 'resume') {
    if (phase === 'SET_TIMING') return opts.paused ? 'resume' : null
    if (phase === 'TRANSITION_REST') return 'skip-rest'
    return null
  }
  if (cmd === 'skip-rest') {
    return phase === 'REST' || phase === 'TRANSITION_REST' ? 'skip-rest' : null
  }
  if (cmd === 'begin') {
    if (phase === 'SET_READY') return 'begin'
    if (phase === 'REST_ALARM') return 'close-alarm'
    if (phase === 'TRANSITION_REST') return 'skip-rest'
    return null
  }
  // next
  if (phase === 'SET_READY') return 'begin'
  if (ACTIVE_PHASES.includes(phase)) return 'complete'
  if (phase === 'REST_ALARM') return 'close-alarm'
  return null
}
