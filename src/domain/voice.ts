/**
 * 语音控制：固定命令 + 阶段门控（v1.16）。
 *
 * 纯函数，不碰原生插件也不碰状态机，方便单测。
 * 设计原则：语音只是「另一种按按钮」，只在对应阶段生效，绝不开放破坏性操作
 * （跳过动作 / 结束训练），误识别最多提前换一边或完成一组，手动就能修正。
 */
import type { Phase } from './machine'

export type VoiceCommand = 'swap' | 'next'
export type VoiceAction = 'switch-side' | 'complete' | 'begin' | 'close-alarm'

/** 去掉空白与常见标点，识别结果里经常夹空格/逗号 */
function normalize(text: string): string {
  return (text || '').replace(/[\s，。,.!！?？、;；:：]/g, '')
}

/**
 * 从识别文本里匹配固定命令。
 * 只认「换边」和「下一组」两类，同义说法尽量少而明确。
 */
export function matchVoiceCommand(text: string): VoiceCommand | null {
  const t = normalize(text)
  if (!t) return null
  if (/换边|换一边|换到另一边|换另一边|换到另一侧|换另一侧/.test(t)) return 'swap'
  if (/下一组|下一个|完成/.test(t)) return 'next'
  return null
}

/** 当前阶段要不要开着麦克风监听 */
export function shouldListenForVoice(phase: Phase): boolean {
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
 * - 下一组：就绪态 → 开始；进行中/时间到 → 完成；休息结束页 → 开始下一组。
 *   休息倒计时进行中不响应，避免音乐里蹦出「下一组」把休息跳掉。
 */
export function voiceActionFor(
  cmd: VoiceCommand,
  phase: Phase,
  opts: { perSide: boolean; side: 0 | 1 },
): VoiceAction | null {
  if (cmd === 'swap') {
    if (!opts.perSide || opts.side !== 0) return null
    return ACTIVE_PHASES.includes(phase) ? 'switch-side' : null
  }
  if (phase === 'SET_READY') return 'begin'
  if (ACTIVE_PHASES.includes(phase)) return 'complete'
  if (phase === 'REST_ALARM') return 'close-alarm'
  return null
}
