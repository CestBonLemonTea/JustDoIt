/**
 * 主题引擎（v0.8 个性化）
 * 把 Personalization 翻译成一组 CSS 变量，挂在 <html> 上，
 * 这样 modal / sheet 这些挂在外层的元素也能继承。
 */
import type { Personalization } from '../domain/types'

export interface ThemePreset {
  id: string
  name: string
  accent: string
  bg: string
}

export const THEME_PRESETS: ThemePreset[] = [
  { id: 'lava', name: '熔岩橙', accent: '#ff6a2b', bg: '#0b0b0d' },
  { id: 'forest', name: '森野绿', accent: '#34d399', bg: '#080f0c' },
  { id: 'ocean', name: '深海蓝', accent: '#4f8dff', bg: '#080c14' },
  { id: 'violet', name: '暮光紫', accent: '#a78bfa', bg: '#0c0a14' },
  { id: 'sakura', name: '樱花粉', accent: '#f472b6', bg: '#120a10' },
  { id: 'sand', name: '暖沙棕', accent: '#e0a458', bg: '#100d0a' },
]

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  let h = hex.replace('#', '').trim()
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  const n = parseInt(h || 'ff6a2b', 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

export function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`
}

export function mix(hex: string, target: string, ratio: number): string {
  const a = hexToRgb(hex)
  const b = hexToRgb(target)
  const f = (x: number, y: number) => Math.round(x + (y - x) * ratio)
  return `#${[f(a.r, b.r), f(a.g, b.g), f(a.b, b.b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`
}

export function accentOf(p: Personalization): string {
  if (p.themeId === 'custom') return p.accent || '#ff6a2b'
  return THEME_PRESETS.find((t) => t.id === p.themeId)?.accent ?? p.accent ?? '#ff6a2b'
}

export function bgOf(p: Personalization): string {
  if (p.themeId === 'custom') return p.bgColor || '#0b0b0d'
  return THEME_PRESETS.find((t) => t.id === p.themeId)?.bg ?? p.bgColor ?? '#0b0b0d'
}

/** 供 UI 预览用 */
export function themeVars(p: Personalization) {
  const accent = accentOf(p)
  const accent2 = mix(accent, '#ffffff', 0.16)
  return {
    accent,
    accent2,
    accentSoft: rgba(accent, 0.14),
    accentShadow: rgba(accent, 0.32),
    bg: bgOf(p),
  }
}

export function applyTheme(p: Personalization): void {
  const root = document.documentElement.style
  const accent = accentOf(p)
  const accent2 = mix(accent, '#ffffff', 0.16)
  // 下限放到 0.06：原来 0.3 时在深色背景上几乎看不出区别
  const s = Math.max(0.06, Math.min(1, p.surfaceOpacity / 100))
  const b = Math.max(0.4, Math.min(1, p.buttonOpacity / 100))

  root.setProperty('--accent', accent)
  root.setProperty('--accent-2', accent2)
  root.setProperty('--accent-soft', rgba(accent, 0.14))
  root.setProperty('--accent-border', rgba(accent, 0.4))
  root.setProperty('--accent-shadow', rgba(accent, 0.32))
  root.setProperty('--accent-glow', rgba(accent, 0.55))
  root.setProperty('--bg', bgOf(p))

  // 卡片/面板：保持色相，只调透明度，让底图能透出来
  root.setProperty('--surface', rgba('#141417', s))
  root.setProperty('--surface-2', rgba('#1b1b21', Math.min(1, s + 0.03)))
  root.setProperty('--surface-3', rgba('#23232b', Math.min(1, s + 0.06)))

  // 主按钮渐变整体透明度
  root.setProperty('--btn-grad', `linear-gradient(180deg, ${rgba(accent2, b)}, ${rgba(accent, b)})`)
  root.setProperty('--btn-text', b < 0.55 ? '#ffffff' : '#ffffff')

  // 次要文字亮度：把 --muted / --muted-2 往白色混，越往右越亮（0 = 原始颜色）
  const mb = Math.max(0, Math.min(100, p.mutedBrightness ?? 50)) / 100
  root.setProperty('--muted', mb > 0 ? mix('#8e8e99', '#ffffff', mb * 0.55) : '#8e8e99')
  root.setProperty('--muted-2', mb > 0 ? mix('#61616c', '#ffffff', mb * 0.65) : '#61616c')
  // 比 --muted 再亮一档的正文小字（动作指导等）
  root.setProperty('--text-soft', mb > 0 ? mix('#b9b9c4', '#ffffff', mb * 0.6) : '#b9b9c4')
  // 调亮后叠一层柔和暗影，底图再花也能压住文字
  root.setProperty(
    '--muted-shadow',
    mb > 0 ? '0 1px 2px rgba(0, 0, 0, 0.9), 0 0 10px rgba(0, 0, 0, 0.55)' : 'none',
  )

  root.setProperty('--bg-opacity', String(Math.max(0, Math.min(1, p.bgOpacity / 100))))
  // 模糊为 0 时必须用 none：blur(0px) 也会创建合成层，部分机型息屏恢复后不重新栅格化
  root.setProperty('--bg-filter', p.bgBlur > 0 ? `blur(${p.bgBlur}px)` : 'none')
  // 横向长图 / 竖向长图：用 background-position 选显示区域
  root.setProperty('--bg-pos', `${p.bgPosX ?? 50}% ${p.bgPosY ?? 50}%`)
  root.setProperty('--bg-zoom', String(p.bgZoom ?? 1))
  root.setProperty('--bg-inset', p.bgBlur > 0 ? `${p.bgBlur * 2}px` : '0px')
}

/** 设置背景图（传 null 清除） */
export function applyBackgroundImage(url: string | null): void {
  const root = document.documentElement.style
  if (url) {
    root.setProperty('--bg-image', `url("${url}")`)
  } else {
    root.removeProperty('--bg-image')
  }
}
