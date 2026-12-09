import { useEffect } from 'react'

/**
 * 软键盘高度 → CSS 变量 --kb
 *
 * 背景：设置页 / 编辑器里有一堆输入框，键盘弹起后原来只有浏览器自己滚动页面，
 * 结果「输入框被键盘盖住、光标看不见」在 Android WebView 上非常常见。
 *
 * 做法：用 visualViewport 算出「布局视口 - 可视视口」的差值写到 html 上，
 * 由 adaptive.css 把它加到 .screen / .train 的 padding-bottom 里。
 * 这样不用监听具体是哪个输入框，也不用改变页面结构。
 *
 * 说明：差值小于 80px 视为噪声（地址栏收缩、缩放抖动），直接归零，
 * 否则页面会莫名其妙地上下跳。
 */
export function useKeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const root = document.documentElement

    const apply = () => {
      const inset = window.innerHeight - vv.height - vv.offsetTop
      const next = inset > 80 ? Math.round(inset) : 0
      if (root.style.getPropertyValue('--kb') !== `${next}px`) {
        root.style.setProperty('--kb', `${next}px`)
      }
    }

    apply()
    vv.addEventListener('resize', apply)
    vv.addEventListener('scroll', apply)
    return () => {
      vv.removeEventListener('resize', apply)
      vv.removeEventListener('scroll', apply)
      root.style.removeProperty('--kb')
    }
  }, [])
}
