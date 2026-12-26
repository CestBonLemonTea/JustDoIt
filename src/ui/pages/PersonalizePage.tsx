import React, { useRef, useState } from 'react'
import { useApp } from '../../data/store'
import { MAX_BG_BYTES, MAX_GIF_BYTES, mbLabel } from '../../data/store'
import { Slider, Toggle, BackFab, Modal } from '../components'
import { THEME_PRESETS, accentOf, bgOf, mix, rgba } from '../../theme/theme'

export function PersonalizePage({ onBack }: { onBack: () => void }) {
  const { data, updatePersonalization, uploadAsset, clearAsset, recoverAsset, bgUrl, gifUrl, showToast } = useApp()
  const p = data.settings.personalization
  const bgInput = useRef<HTMLInputElement>(null)
  // 图片加载失败时只自愈一次，成功后复位，避免死循环
  const triedRef = useRef<Record<string, boolean>>({})
  /** 正在裁切的目标：bg 或 gif */
  const [cropKind, setCropKind] = useState<'bg' | 'gif' | null>(null)
  const onImgError = (kind: 'bg' | 'gif') => {
    if (triedRef.current[kind]) return
    triedRef.current[kind] = true
    void recoverAsset(kind)
  }
  const gifInput = useRef<HTMLInputElement>(null)

  const accent = accentOf(p)
  const bgColor = bgOf(p)
  const surfaceAlpha = Math.max(0.06, Math.min(1, p.surfaceOpacity / 100))
  const btnAlpha = Math.max(0.4, Math.min(1, p.buttonOpacity / 100))

  const cropUrl = cropKind === 'bg' ? bgUrl : cropKind === 'gif' ? gifUrl : null
  const cropX = cropKind === 'gif' ? p.gifPosX : p.bgPosX
  const cropY = cropKind === 'gif' ? p.gifPosY : p.bgPosY

  return (
    <div className="screen">
      <BackFab onClick={onBack} />
      <div className="topbar with-fab">
        <div>
          <div className="sub">外观</div>
          <h1>个性化</h1>
        </div>
      </div>

      {/* 实时预览 */}
      <div className="preview-card" style={{ background: bgColor }}>
        {bgUrl && (
          <div
            className="preview-bg"
            style={{
              backgroundImage: `url("${bgUrl}")`,
              opacity: p.bgOpacity / 100,
              filter: `blur(${p.bgBlur}px)`,
            }}
          />
        )}
        <div className="preview-inner">
          <div className="preview-panel" style={{ background: rgba('#141417', surfaceAlpha) }}>
            <div className="preview-row1">
              <span className="preview-tag" style={{ color: accent, background: rgba(accent, 0.14) }}>
                💪 训练
              </span>
              <span className="preview-set">第 1 / 3 组</span>
            </div>
            <div className="preview-title">平板支撑</div>
            {gifUrl && p.gifMode ? (
              <img className="preview-gif" src={gifUrl} alt="" style={{ opacity: p.gifOpacity / 100 }} />
            ) : (
              <div className="preview-num" style={{ color: accent }}>
                30<span>秒</span>
              </div>
            )}
            <div
              className="preview-btn"
              style={{
                background: `linear-gradient(180deg, ${rgba(mix(accent, '#ffffff', 0.16), btnAlpha)}, ${rgba(accent, btnAlpha)})`,
              }}
            >
              开 始
            </div>
            <div className="preview-note">本周 12月21日 – 12月28日 · 弱化小字预览</div>
          </div>
        </div>
      </div>

      <div className="section-title">主题</div>
      <div className="setting-group">
        <div className="theme-grid">
          {THEME_PRESETS.map((t) => (
            <button
              key={t.id}
              className={`theme-swatch ${p.themeId === t.id ? 'active' : ''}`}
              onClick={() => void updatePersonalization({ themeId: t.id })}
            >
              <span className="dot" style={{ background: t.accent }} />
              {t.name}
            </button>
          ))}
          <button
            className={`theme-swatch ${p.themeId === 'custom' ? 'active' : ''}`}
            onClick={() => void updatePersonalization({ themeId: 'custom' })}
          >
            <span
              className="dot"
              style={{ background: 'conic-gradient(#ff6a2b,#f472b6,#4f8dff,#34d399,#ff6a2b)' }}
            />
            自定义
          </button>
        </div>
        {p.themeId === 'custom' && (
          <div className="setting-item" style={{ borderTop: '1px solid var(--line)' }}>
            <div>
              <div className="label">主色</div>
              <div className="desc">按钮、进度、高亮都跟随这个颜色</div>
            </div>
            <input
              type="color"
              value={p.accent}
              onChange={(e) => void updatePersonalization({ accent: e.target.value })}
              style={{ width: 52, height: 38, padding: 2, borderRadius: 10 }}
            />
          </div>
        )}
      </div>

      <div className="section-title">背景底图</div>
      <div className="setting-group">
        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <div className="row">
            <div>
              <div className="label">自定义底图</div>
              <div className="desc">仅支持静态图片（JPG / PNG / WebP），≤{mbLabel(MAX_BG_BYTES)}。图片保存在本机</div>
            </div>
            {bgUrl && (
              <button
                className="pill"
                onClick={() => void clearAsset('bg')}
                style={{ color: 'var(--red)' }}
              >
                移除
              </button>
            )}
          </div>
          <div className="thumb">
            {bgUrl ? (
              <img
                src={bgUrl}
                alt="底图预览"
                onError={() => onImgError('bg')}
                onLoad={() => {
                  triedRef.current.bg = false
                }}
              />
            ) : (
              '还没有底图'
            )}
          </div>
          <div className="upload-row">
            <button className="btn secondary" onClick={() => bgInput.current?.click()}>
              {bgUrl ? '更换图片' : '上传图片'}
            </button>
            {bgUrl && (
              <button className="btn ghost" onClick={() => setCropKind('bg')}>
                调整显示区域
              </button>
            )}
          </div>
          <input
            ref={bgInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              if (f.size > MAX_BG_BYTES) {
                showToast('图片超过 8MB，先压缩一下', 'error')
                return
              }
              await uploadAsset('bg', f)
            }}
          />
        </div>

        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div className="row">
            <span className="label" style={{ marginBottom: 0 }}>
              底图不透明度
            </span>
          </div>
          <Slider
            label="底图不透明度"
            value={p.bgOpacity}
            onChange={(v) => void updatePersonalization({ bgOpacity: v })}
          />
        </div>

        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div className="row">
            <span className="label" style={{ marginBottom: 0 }}>
              底图模糊
            </span>
          </div>
          <Slider
            label="底图模糊"
            value={p.bgBlur}
            min={0}
            max={24}
            suffix="px"
            onChange={(v) => void updatePersonalization({ bgBlur: v })}
          />
        </div>
      </div>

      <div className="section-title">组件透明度</div>
      <div className="setting-group">
        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div className="row">
            <div>
              <div className="label">卡片 / 面板</div>
              <div className="desc">越低越透，能看见底图</div>
            </div>
          </div>
          <Slider
            label="卡片透明度"
            value={p.surfaceOpacity}
            min={0}
            onChange={(v) => void updatePersonalization({ surfaceOpacity: v })}
          />
        </div>
        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div className="row">
            <div>
              <div className="label">主按钮</div>
              <div className="desc">只影响按钮底色，文字始终清晰</div>
            </div>
          </div>
          <Slider
            label="主按钮透明度"
            value={p.buttonOpacity}
            min={40}
            onChange={(v) => void updatePersonalization({ buttonOpacity: v })}
          />
        </div>
      </div>

      <div className="section-title">文字可读性</div>
      <div className="setting-group">
        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div className="row">
            <div>
              <div className="label">次要文字亮度</div>
              <div className="desc">
                统一调亮整个应用里的弱化小字并加暗影：顶栏副标题、日期范围、底部提示与链接、训练页的「已完成 X
                组 / 跳过 X 组」、休息与结果说明、设置描述等；底图较花时往右拉更清楚（0 = 原色，默认 50）
              </div>
            </div>
          </div>
          <Slider
            label="次要文字亮度"
            value={p.mutedBrightness ?? 0}
            min={0}
            onChange={(v) => void updatePersonalization({ mutedBrightness: v })}
          />
        </div>
      </div>

      <div className="section-title">训练动图（GIF）</div>
      <div className="setting-group">
        <div className="setting-item">
          <div>
            <div className="label">GIF 训练界面</div>
            <div className="desc">
              开启后训练页中间换成你的动图，倒计时与组数移到右上角
            </div>
          </div>
          <Toggle
            checked={p.gifMode && !!gifUrl}
            onChange={(v) => {
              if (v && !gifUrl) {
                showToast('先上传一个 GIF', 'error')
                gifInput.current?.click()
                return
              }
              void updatePersonalization({ gifMode: v })
            }}
          />
        </div>

        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <div className="row">
            <div>
              <div className="label">动图文件</div>
              <div className="desc">支持 .gif，≤{mbLabel(MAX_GIF_BYTES)}。文件越大越吃内存</div>
            </div>
            {gifUrl && (
              <button className="pill" onClick={() => void clearAsset('gif')} style={{ color: 'var(--red)' }}>
                移除
              </button>
            )}
          </div>
          <div className="thumb">
            {gifUrl ? (
              <img
                src={gifUrl}
                alt="GIF 预览"
                onError={() => onImgError('gif')}
                onLoad={() => {
                  triedRef.current.gif = false
                }}
              />
            ) : (
              '还没有 GIF'
            )}
          </div>
          <div className="upload-row">
            <button className="btn secondary" onClick={() => gifInput.current?.click()}>
              {gifUrl ? '更换 GIF' : '上传 GIF'}
            </button>
            {gifUrl && (
              <button className="btn ghost" onClick={() => setCropKind('gif')}>
                调整显示区域
              </button>
            )}
          </div>
          <input
            ref={gifInput}
            type="file"
            accept="image/gif"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              if (f.size > MAX_GIF_BYTES) {
                showToast(`GIF 超过 ${mbLabel(MAX_GIF_BYTES)}，先压缩一下`, 'error')
                return
              }
              const ok = await uploadAsset('gif', f)
              if (ok) void updatePersonalization({ gifMode: true })
            }}
          />
        </div>

        <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div className="row">
            <span className="label" style={{ marginBottom: 0 }}>
              动图不透明度
            </span>
          </div>
          <Slider
            label="动图不透明度"
            value={p.gifOpacity}
            min={30}
            onChange={(v) => void updatePersonalization({ gifOpacity: v })}
          />
        </div>
      </div>

      <div className="hint">
        个性化只影响外观，不改动训练数据。
        <br />
        底图与 GIF 存在本机 IndexedDB，清空数据时一并删除。
      </div>
      <CropModal
        open={cropKind !== null}
        kind={cropKind ?? 'bg'}
        url={cropUrl ?? null}
        x={cropX ?? 50}
        y={cropY ?? 50}
        zoom={cropKind === 'gif' ? p.gifZoom : p.bgZoom}
        onClose={() => setCropKind(null)}
        onSave={(nx, ny, nz) => {
          void updatePersonalization(
            cropKind === 'gif'
              ? { gifPosX: nx, gifPosY: ny, gifZoom: nz }
              : { bgPosX: nx, bgPosY: ny, bgZoom: nz },
          )
          setCropKind(null)
          showToast('显示区域已保存', 'success')
        }}
      />
    </div>
  )
}

/** 拖动选取显示区域：用 object-position 的百分比实现，不用真的裁图 */
function CropModal({
  open,
  kind,
  url,
  x,
  y,
  zoom,
  onClose,
  onSave,
}: {
  open: boolean
  /** 底图铺满全屏，GIF 是训练页中间的正方形舞台，两者裁切比例不同 */
  kind: 'bg' | 'gif'
  url: string | null
  x: number
  y: number
  zoom: number
  onClose: () => void
  onSave: (x: number, y: number, zoom: number) => void
}) {
  const [px, setPx] = useState(x)
  const [py, setPy] = useState(y)
  const [z, setZ] = useState(zoom)
  const [nat, setNat] = useState({ w: 0, h: 0 })
  const frameRef = useRef<HTMLDivElement>(null)
  /** 按下的手指：单指拖动、双指缩放 */
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map())
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number; rx: number; ry: number } | null>(null)
  const pinchRef = useRef<{
    dist: number
    zoom: number
    mx: number
    my: number
    ox: number
    oy: number
  } | null>(null)

  React.useEffect(() => {
    if (open) {
      setPx(x)
      setPy(y)
      setZ(zoom)
      pointers.current.clear()
      panRef.current = null
      pinchRef.current = null
    }
  }, [open, x, y, zoom])

  if (!open || !url) return null

  const clamp = (v: number) => Math.max(0, Math.min(100, v))
  const clampZ = (v: number) => Math.max(1, Math.min(3, v))

  /** cover 后图片的实际可平移范围（像素） */
  const ranges = (rect: DOMRect, zoomLevel: number) => {
    if (!nat.w || !nat.h) return { rx: 1, ry: 1 }
    const base = Math.max(rect.width / nat.w, rect.height / nat.h) * zoomLevel
    return {
      rx: Math.max(1, nat.w * base - rect.width),
      ry: Math.max(1, nat.h * base - rect.height),
    }
  }

  const two = () => Array.from(pointers.current.values())

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId)
    } catch {
      /* 某些环境不支持捕获，忽略即可 */
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    const pts = two()
    if (pts.length === 1) {
      const rect = e.currentTarget.getBoundingClientRect()
      const { rx, ry } = ranges(rect, z)
      panRef.current = { sx: e.clientX, sy: e.clientY, ox: px, oy: py, rx, ry }
    } else if (pts.length === 2) {
      panRef.current = null
      const [a, b] = pts
      pinchRef.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        zoom: z,
        mx: (a.x + b.x) / 2,
        my: (a.y + b.y) / 2,
        ox: px,
        oy: py,
      }
    }
  }

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const pts = two()

    // 双指：缩放 + 跟着两指中点平移
    if (pts.length >= 2 && pinchRef.current) {
      const [a, b] = pts
      const g = pinchRef.current
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1
      const nextZ = clampZ(g.zoom * (dist / g.dist))
      const rect = e.currentTarget.getBoundingClientRect()
      const { rx, ry } = ranges(rect, nextZ)
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      setZ(nextZ)
      setPx(clamp(g.ox - ((mx - g.mx) / rx) * 100))
      setPy(clamp(g.oy - ((my - g.my) / ry) * 100))
      return
    }

    // 单指：拖动
    const d = panRef.current
    if (!d) return
    setPx(clamp(d.ox - ((e.clientX - d.sx) / d.rx) * 100))
    setPy(clamp(d.oy - ((e.clientY - d.sy) / d.ry) * 100))
  }

  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinchRef.current = null
    if (pointers.current.size === 0) panRef.current = null
    else if (pointers.current.size === 1) {
      // 双指变单指：用剩下那根手指重新起一次拖动基准
      const [only] = two()
      const rect = e.currentTarget.getBoundingClientRect()
      const { rx, ry } = ranges(rect, z)
      panRef.current = { sx: only.x, sy: only.y, ox: px, oy: py, rx, ry }
    }
  }

  return (
    <Modal open title="调整显示区域" onClose={onClose}>
      <div className="body">单指拖动、双指缩放，选好点保存</div>
          <div
            className={`crop-frame${kind === 'gif' ? ' is-gif' : ''}`}
            ref={frameRef}
            /*
             * 底图铺满全屏，所以按视口比例裁；GIF 是训练页中间那块正方形舞台，
             * 必须按 1:1 裁 —— 否则「框里看着合适，练起来被裁掉一截」。
             */
            style={{
              aspectRatio:
                kind === 'gif' ? '1 / 1' : `${window.innerWidth} / ${window.innerHeight}`,
            }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <img
              src={url}
              alt=""
              draggable={false}
              onLoad={(e) => {
                const img = e.currentTarget
                setNat({ w: img.naturalWidth, h: img.naturalHeight })
              }}
              style={{
                objectPosition: `${px}% ${py}%`,
                transform: `scale(${z})`,
                transformOrigin: `${px}% ${py}%`,
              }}
            />
            <div className="crop-badge">{Math.round(z * 100)}%</div>
          </div>
          <div className="crop-actions">
            <button
              className="btn secondary"
              onClick={() => {
                setPx(50)
                setPy(50)
                setZ(1)
              }}
            >
              居中还原
            </button>
            <button
              className="btn primary"
              onClick={() => onSave(Math.round(px), Math.round(py), Math.round(z * 100) / 100)}
            >
              保存
            </button>
      </div>
    </Modal>
  )
}
