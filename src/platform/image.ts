/**
 * 图片降采样
 *
 * 背景：底图允许到 8MB，但显示区域最宽也就 560px（甚至还要按 devicePixelRatio
 * 再乘 2）。把一张 4000×3000 的原图整张塞进 `background-image` 再叠 `filter: blur()`
 * 和 `backdrop-filter`，在低端安卓上会明显掉帧，还会占掉几十 MB 的位图内存。
 *
 * 做法：上传时就等比缩到长边 1600px 并转成 WebP。
 *   - 1600 足够覆盖 3 倍屏的 560px 容器（560×3=1680），肉眼无差；
 *   - WebP 比同质量 JPEG 小 25%~35%，解码也更快；
 *   - 只有「确实变小」才替换原图，避免小图重编码后反而变大。
 *
 * 任何一步失败都返回原文件 —— 压缩是优化，不是功能，不能因为优化失败就传不了图。
 */

const MAX_EDGE = 1600
const QUALITY = 0.82
/** 小于这个体积的图没必要重编码 */
const SKIP_BELOW_BYTES = 900 * 1024

type Drawable = {
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}

async function openImage(file: File): Promise<Drawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file)
      return {
        source: bmp,
        width: bmp.width,
        height: bmp.height,
        release: () => bmp.close(),
      }
    } catch {
      /* HEIC / 特殊编码在部分 WebView 里解不了，退回 <img> 解码 */
    }
  }
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  try {
    await img.decode()
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
  return {
    source: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    release: () => URL.revokeObjectURL(url),
  }
}

export async function downscaleImage(
  file: File,
  { maxEdge = MAX_EDGE, quality = QUALITY }: { maxEdge?: number; quality?: number } = {},
): Promise<Blob> {
  if (!/^image\//i.test(file.type) || file.type === 'image/svg+xml') return file

  let opened: Drawable | null = null
  try {
    opened = await openImage(file)
    const { width, height } = opened
    if (!width || !height) return file

    const scale = Math.min(1, maxEdge / Math.max(width, height))
    if (scale >= 1 && file.size <= SKIP_BELOW_BYTES) return file

    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(opened.source, 0, 0, w, h)

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/webp', quality)
    })
    if (!blob) return file
    // 转完反而更大（比如本来就是高质量小图）就保留原图
    return blob.size < file.size ? blob : file
  } catch {
    return file
  } finally {
    opened?.release()
  }
}
