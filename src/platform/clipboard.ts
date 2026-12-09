/**
 * 复制文本到剪贴板。
 *
 * 为什么不能只用 navigator.clipboard：
 * Android WebView 在非安全上下文或没有用户手势时会 reject；
 * Capacitor 壳里虽然跑在 https://localhost，但部分 ROM 的 WebView 仍会拦。
 * 所以保留 execCommand('copy') 这条老路子兜底。
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 落到下面的兜底 */
  }

  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    // 放到屏幕外，避免聚焦时页面跳动
    ta.style.position = 'fixed'
    ta.style.top = '-9999px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    ta.setSelectionRange(0, ta.value.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
