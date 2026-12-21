import { axisLabel, axisStep, type Bin } from '@/utils/craneReport'

/**
 * 作业报表 → **A4 PDF**（2026-11-30 由「PNG 长图」改版）
 *
 * ## 为什么还是自绘 canvas
 *
 * 项目没有 PDF / 截图库，也不该为一张报表引 200KB 级依赖（PWA 要预缓存）。
 * 报表内容是结构化的（6 格数字 + 3 张风险卡 + 3 张柱状图），按同一套版式
 * 画到 canvas 上再嵌进 PDF，比「DOM 截图 → PDF」更干净：没有滚动条、没有
 * 亚像素、不依赖当前字号，也不会截到动画中间态。
 *
 * ## 为什么文字是「画进图里」而不是 PDF 文本对象
 *
 * 中文要作为 PDF 文本，必须内嵌一份 CJK 字体（子集化后仍有几百 KB），
 * 而现场要的是「打开就能看、微信能发」。所以每页先按 750×1061 的版面
 * 画成位图（A4 等比），再以 JPEG 嵌入 PDF —— 版式与页面逐像素一致，
 * 任何阅读器、微信文件预览都不会跑版。代价是文字不可选中/检索。
 *
 * ## 分页规则（这是本次改版的重点）
 *
 * 内容先拆成「块」，再按 A4 可用高度装箱：
 *   · 第一页页眉 168，续页用 84 的窄页眉（报表名 + 区间 + 「续」）；
 *   · 段标题（数据统计 / 作业风险分析 / 分布可视化）绝不落在页底——
 *     放不下时连标题一起挪到下一页，避免「标题孤零零挂在页尾」；
 *   · 卡片、柱图整块搬移，**不跨页切**（切一半的柱图比换页更难读）；
 *   · 每页右下角有 `1 / 3` 页码，页脚（生成时间 / 数据来源）只出现在末页。
 *
 * ## 对外只给一个函数
 *
 * `reportPdfFile(data, name)` → `File{ type: 'application/pdf' }`（A4 多页，不落盘）。
 * 保存 / 分享见 `utils/reportShare.ts`。
 */

/** 报表数据形状（页面算好再传进来，绘制层不碰业务） */
export interface ReportDocData {
  /** `塔机周报` */
  title: string
  /** `2026-11-10 至 11-16` */
  range: string
  /** `全场 3 台` / `2#楼-智能塔机2` */
  scope: string
  /** 6 格：`{ label: '累计吊次', value: '6次' }` */
  kpis: { label: string; value: string }[]
  /** 3 张风险卡 */
  risks: { label: string; text: string; value: string; alert?: boolean }[]
  /** 3 张柱状图 */
  charts: { title: string; note: string; bins: Bin[]; tone: Tone }[]
  /**
   * 该机组没有工作循环数据时，两段各一句说明。
   *
   * 页面上此时不画卡、只写一句「这台机组未取到工作循环数据…」，PDF 必须
   * 跟着一样 —— 否则会导出三张全是「—」的卡，看着像「导出错了」。
   */
  emptyRisk?: string
  emptyChart?: string
  /** 页脚副行（生成时间） */
  stamp: string
}

type Tone = 'blue' | 'warn' | 'ok'

/* ---------------- 版面常量（设计单位 = 750 宽，与页面同一套比例） ---------------- */

const W = 750
/** A4 竖向 210×297 → 750 × 1060.7 */
const PAGE_H = 1061
const PAD = 40
const INNER = W - PAD * 2

const H_HEAD = 168
/** 续页窄页眉 */
const H_RUN = 84
const H_PART = 52
const H_KPI = 116
const H_RISK = 112
const H_CHART = 344
const H_FOOT = 96
/** 空态那句话占的高度（与页面上的一行说明同量级） */
const H_NOTE = 52
const GAP = 16

/** 页底留给页码的高度 */
const FOOT_RESERVE = 40
/** 单页最多 40 页：再多就不是报表了，宁可报错让上层提示 */
const MAX_PAGES = 40

const KPI_COLS = 3
const KPI_GAP = 14
const KPI_W = (INNER - KPI_GAP * (KPI_COLS - 1)) / KPI_COLS

const RISK_LINE = 27
const NOTE_LINE = 26

/** 位图渲染倍率：750 → 1500，A4 上约 180dpi，手机上放大也清楚 */
const RENDER_SCALE = 2
const JPEG_Q = 0.9

/* ---------------- 画布配色（读 CSS 令牌，读不到时用同值兜底） ---------------- */

function cssVar(name: string, fallback: string): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    return v || fallback
  } catch {
    return fallback
  }
}

interface Palette {
  bg: string
  card: string
  line: string
  text: string
  sub: string
  blue: string
  warn: string
  ok: string
  danger: string
  violet: string
}

function palette(): Palette {
  return {
    bg: cssVar('--bg-2', '#0B1626'),
    card: cssVar('--bg-3', '#132033'),
    line: 'rgba(255,255,255,0.07)',
    text: cssVar('--ink-1-dark', '#F2F6FB'),
    sub: cssVar('--ink-3-dark', '#8A9BB0'),
    blue: cssVar('--blue-dark', '#4C9FFF'),
    warn: cssVar('--warn-dark', '#F5C14A'),
    ok: cssVar('--ok-dark', '#2EE6A6'),
    danger: cssVar('--danger-dark', '#FF6B6B'),
    violet: '#C4B5FD',
  }
}

const FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif'
const F_RISK_TEXT = `400 21px ${FONT}`
const F_RISK_VAL = `700 38px ${FONT}`
const F_NOTE = `400 20px ${FONT}`

/* ---------------- 文字测量 ---------------- */

let mctx: CanvasRenderingContext2D | null | undefined

function measurer(): CanvasRenderingContext2D | null {
  if (mctx !== undefined) return mctx
  try {
    mctx = document.createElement('canvas').getContext('2d')
  } catch {
    mctx = null
  }
  return mctx
}

function textWidth(text: string, font: string): number {
  const ctx = measurer()
  if (!ctx) return 0
  ctx.font = font
  return ctx.measureText(text).width
}

/**
 * 按宽度折行（中文没有空格可切，逐字累积）。
 *
 * 最多 3 行：再长就不是「说明」而是段落了，卡面会被撑得离谱。
 */
function wrapText(text: string, font: string, maxWidth: number): string[] {
  const ctx = measurer()
  if (!ctx) return [text]
  ctx.font = font
  if (ctx.measureText(text).width <= maxWidth) return [text]
  const out: string[] = []
  let line = ''
  for (const ch of text) {
    if (line && ctx.measureText(line + ch).width > maxWidth) {
      out.push(line)
      line = ch
    } else {
      line += ch
    }
  }
  if (line) out.push(line)
  if (out.length > 3) {
    let third = out[2]
    while (third.length > 1 && ctx.measureText(`${third}…`).width > maxWidth) third = third.slice(0, -1)
    return [out[0], out[1], `${third}…`]
  }
  return out
}

/** 长数字降一档字号，而不是截断成「1234…」 */
function fitFont(text: string, sizes: number[], weight: number, maxWidth: number): number {
  for (const s of sizes) {
    if (textWidth(text, `${weight} ${s}px ${FONT}`) <= maxWidth) return s
  }
  return sizes[sizes.length - 1]
}

/* ---------------- 量高 ---------------- */

/*
 * 下面四个函数（planOf / atomsOf / paginate / buildPdf）除 `reportPdfFile` 自己用，
 * 也直接对外：版面出问题时可以在控制台/单测里只跑「量高 + 装箱」看分页，
 * 不必真的画图；`buildPdf` 单独暴露则便于核对 PDF 结构。
 */

interface Plan {
  risks: { h: number; lines: string[] }[]
  charts: { h: number; lines: string[] }[]
  kpiFonts: number[]
}

export function planOf(data: ReportDocData): Plan {
  const risks = data.risks.map((r) => {
    // 右侧数值占的宽度先让出来，否则第二行会被数字压住
    const room = INNER - 100 - textWidth(r.value, F_RISK_VAL) - 26
    const lines = wrapText(r.text, F_RISK_TEXT, Math.max(96, room))
    return { h: Math.max(H_RISK, 84 + lines.length * RISK_LINE), lines }
  })
  const charts = data.charts.map((c) => {
    const lines = wrapText(c.note, F_NOTE, INNER - 44)
    return { h: H_CHART + (lines.length - 1) * NOTE_LINE, lines }
  })
  const kpiFonts = data.kpis.map((k) => fitFont(k.value, [34, 30, 26, 22], 700, KPI_W - 18))
  return { risks, charts, kpiFonts }
}

/* ---------------- 绘制工具 ---------------- */

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

function card(ctx: CanvasRenderingContext2D, p: Palette, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = p.card
  roundRect(ctx, x, y, w, h, 16)
  ctx.fill()
  ctx.strokeStyle = p.line
  ctx.lineWidth = 1
  ctx.stroke()
}

function clampText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let out = text
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1)
  return `${out}…`
}

/** 段标题：左侧 6×26 色条 + 27px 粗体 */
function partTitle(
  ctx: CanvasRenderingContext2D,
  p: Palette,
  x: number,
  y: number,
  text: string,
  color: string,
): void {
  ctx.fillStyle = color
  roundRect(ctx, x, y + 2, 6, 26, 3)
  ctx.fill()
  ctx.fillStyle = p.text
  ctx.font = `700 27px ${FONT}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText(text, x + 18, y)
}

function toneColor(p: Palette, tone: Tone): string {
  if (tone === 'warn') return p.warn
  if (tone === 'ok') return p.ok
  return p.blue
}

/**
 * 柱状图。几何与 `components/ui/BarChart.vue` 同一套（4 条网格、柱顶标值、
 * 刻度抽稀），只是画在 670×300 的版面区域里。
 */
function drawBars(
  ctx: CanvasRenderingContext2D,
  p: Palette,
  x: number,
  y: number,
  w: number,
  h: number,
  bins: Bin[],
  color: string,
): void {
  const pl = 46
  const pr = 12
  const pt = 26
  const pb = 34
  const plotW = w - pl - pr
  const plotH = h - pt - pb
  const dense = bins.length > 16
  const maxV = Math.max(1, ...bins.map((b) => b.value))
  const step = maxV <= 20 ? 4 : maxV <= 80 ? 10 : 20
  const top = Math.max(step, Math.ceil(maxV / step) * step)
  const yAt = (v: number): number => y + pt + (1 - v / top) * plotH

  ctx.font = `400 19px ${FONT}`
  ctx.textBaseline = 'middle'
  for (let i = 0; i <= 4; i++) {
    const value = Math.round((top * i) / 4)
    const gy = Math.round(yAt(value)) + 0.5
    ctx.strokeStyle = p.line
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x + pl, gy)
    ctx.lineTo(x + w - pr, gy)
    ctx.stroke()
    ctx.fillStyle = p.sub
    ctx.textAlign = 'right'
    ctx.fillText(String(value), x + pl - 8, gy)
  }

  const n = bins.length
  const gap = dense ? 2 : 6
  const tickStep = axisStep(n)
  const bw = (plotW - gap * (n - 1)) / n
  const base = yAt(0)
  ctx.textAlign = 'center'
  for (let i = 0; i < n; i++) {
    const b = bins[i]
    const bx = x + pl + i * (bw + gap)
    if (b.value > 0) {
      const bh = Math.max(2, base - yAt(b.value))
      ctx.fillStyle = color
      roundRect(ctx, bx, base - bh, Math.max(bw, 1.5), bh, 2)
      ctx.fill()
      ctx.fillStyle = color
      ctx.font = `700 ${dense ? 15 : 18}px ${FONT}`
      ctx.textBaseline = 'bottom'
      ctx.fillText(String(b.value), bx + bw / 2, base - bh - 3)
    }
    ctx.fillStyle = p.sub
    ctx.font = `400 ${dense ? 15 : 18}px ${FONT}`
    ctx.textBaseline = 'middle'
    // 与页面同一套刻度规则：看到的图与导出的图不能对不上
    if (i % tickStep === 0) ctx.fillText(axisLabel(b.label), bx + bw / 2, base + 18)
  }
}

/* ---------------- 分页：先拆块，再装箱 ---------------- */

type Atom =
  | { k: 'head'; h: number }
  | { k: 'part'; h: number; title: string; color: 'sub' | 'warn' | 'ok' }
  | { k: 'kpi'; h: number; from: number }
  | { k: 'risk'; h: number; i: number }
  | { k: 'chart'; h: number; i: number }
  | { k: 'note'; h: number; text: string }
  | { k: 'foot'; h: number }

export function atomsOf(data: ReportDocData, plan: Plan): Atom[] {
  const out: Atom[] = [{ k: 'head', h: H_HEAD }]
  out.push({ k: 'part', h: H_PART, title: '数据统计', color: 'sub' })
  for (let i = 0; i < data.kpis.length; i += KPI_COLS) {
    out.push({ k: 'kpi', h: H_KPI + GAP, from: i })
  }
  if (data.risks.length || data.emptyRisk) {
    out.push({ k: 'part', h: H_PART, title: '作业风险分析', color: 'warn' })
    if (data.emptyRisk) out.push({ k: 'note', h: H_NOTE, text: data.emptyRisk })
    else data.risks.forEach((_, i) => out.push({ k: 'risk', h: plan.risks[i].h + 10, i }))
  }
  if (data.charts.length || data.emptyChart) {
    out.push({ k: 'part', h: H_PART, title: '分布可视化', color: 'ok' })
    if (data.emptyChart) out.push({ k: 'note', h: H_NOTE, text: data.emptyChart })
    else data.charts.forEach((_, i) => out.push({ k: 'chart', h: plan.charts[i].h + GAP, i }))
  }
  out.push({ k: 'foot', h: H_FOOT })
  return out
}

/** 每页的可用高度：首屏页眉高、续页窄页眉，页底留页码 */
function limits(page: number): { top: number; room: number } {
  const top = page === 0 ? PAD : H_RUN
  return { top, room: PAGE_H - FOOT_RESERVE - top }
}

export function paginate(atoms: Atom[]): Atom[][] {
  const pages: Atom[][] = []
  let cur: Atom[] = []
  let used = 0

  const flush = (): void => {
    if (cur.length) pages.push(cur)
    cur = []
    used = 0
  }

  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i]
    const room = limits(pages.length).room
    // 段标题要有「下一个内容块」陪着，否则孤零零挂在页尾
    const need = a.k === 'part' && atoms[i + 1] ? a.h + atoms[i + 1].h : a.h
    if (cur.length && used + need > room) flush()
    cur.push(a)
    used += a.h
  }
  flush()
  if (!pages.length) pages.push([{ k: 'foot', h: H_FOOT }])
  if (pages.length > MAX_PAGES) throw new Error('too-many-pages')
  return pages
}

/* ---------------- 绘制：单页 ---------------- */

function drawHead(ctx: CanvasRenderingContext2D, p: Palette, data: ReportDocData, y: number): void {
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = p.sub
  ctx.font = `400 22px ${FONT}`
  ctx.fillText('石船安置房项目数字地图管理平台', PAD, y + 4)
  ctx.fillStyle = p.text
  ctx.font = `700 40px ${FONT}`
  ctx.fillText(data.title, PAD, y + 40)
  ctx.fillStyle = p.blue
  ctx.font = `600 24px ${FONT}`
  ctx.fillText(data.range, PAD, y + 96)
  // 右侧机组名与左侧区间同一行：先量区间占宽，剩下的才给机组名
  const rangeW = ctx.measureText(data.range).width
  ctx.textAlign = 'right'
  ctx.fillStyle = p.sub
  ctx.font = `400 22px ${FONT}`
  ctx.fillText(clampText(ctx, data.scope, Math.max(72, W - PAD * 2 - rangeW - 16)), W - PAD, y + 96)
  ctx.strokeStyle = p.line
  ctx.beginPath()
  ctx.moveTo(PAD, y + H_HEAD - 24.5)
  ctx.lineTo(W - PAD, y + H_HEAD - 24.5)
  ctx.stroke()
}

/** 续页窄页眉：报表名 + 区间 + 「续」，压在两行之内 */
function drawRunHead(ctx: CanvasRenderingContext2D, p: Palette, data: ReportDocData): void {
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = p.text
  ctx.font = `700 26px ${FONT}`
  ctx.fillText(data.title, PAD, 22)
  ctx.fillStyle = p.sub
  ctx.font = `400 20px ${FONT}`
  const tw = textWidth(data.title, `700 26px ${FONT}`)
  ctx.fillText(clampText(ctx, data.range, W - PAD * 2 - tw - 52), PAD + tw + 16, 28)
  ctx.textAlign = 'right'
  ctx.fillText('续', W - PAD, 28)
  ctx.strokeStyle = p.line
  ctx.beginPath()
  ctx.moveTo(PAD, 68.5)
  ctx.lineTo(W - PAD, 68.5)
  ctx.stroke()
}

function drawRisk(
  ctx: CanvasRenderingContext2D,
  p: Palette,
  data: ReportDocData,
  plan: Plan,
  i: number,
  y: number,
): void {
  const r = data.risks[i]
  const cell = plan.risks[i]
  card(ctx, p, PAD, y, INNER, cell.h)
  const accent = r.alert ? p.danger : i === 1 ? p.violet : p.warn
  ctx.fillStyle = r.alert
    ? 'rgba(255,107,107,0.18)'
    : i === 1
      ? 'rgba(196,181,253,0.18)'
      : 'rgba(245,193,74,0.16)'
  roundRect(ctx, PAD + 18, y + 24, 64, 64, 16)
  ctx.fill()
  // 图标：三角（峰值/超重）/ 月亮（夜间）——纯几何，不依赖字体
  ctx.strokeStyle = accent
  ctx.lineWidth = 3
  ctx.beginPath()
  if (i === 1) {
    ctx.arc(PAD + 50, y + 56, 16, Math.PI * 0.35, Math.PI * 1.65)
  } else {
    ctx.moveTo(PAD + 50, y + 40)
    ctx.lineTo(PAD + 34, y + 72)
    ctx.lineTo(PAD + 66, y + 72)
    ctx.closePath()
  }
  ctx.stroke()

  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = p.text
  ctx.font = `700 26px ${FONT}`
  ctx.fillText(r.label, PAD + 100, y + 24)
  ctx.fillStyle = p.sub
  ctx.font = F_RISK_TEXT
  cell.lines.forEach((line, li) => {
    ctx.fillText(line, PAD + 100, y + 62 + li * RISK_LINE)
  })
  ctx.textAlign = 'right'
  ctx.fillStyle = accent
  ctx.font = F_RISK_VAL
  ctx.fillText(r.value, PAD + INNER - 22, y + 32)
}

function drawChartCard(
  ctx: CanvasRenderingContext2D,
  p: Palette,
  data: ReportDocData,
  plan: Plan,
  i: number,
  y: number,
): void {
  const c = data.charts[i]
  const cell = plan.charts[i]
  card(ctx, p, PAD, y, INNER, cell.h)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = p.text
  ctx.font = `700 25px ${FONT}`
  ctx.fillText(c.title, PAD + 20, y + 18)
  ctx.fillStyle = p.sub
  ctx.font = F_NOTE
  cell.lines.forEach((line, li) => {
    ctx.fillText(line, PAD + 20, y + 50 + li * NOTE_LINE)
  })
  // 说明折了几行，图就整体下移几行，绘图区高度同步收一点
  const drop = (cell.lines.length - 1) * NOTE_LINE
  drawBars(ctx, p, PAD + 10, y + 82 + drop, INNER - 20, cell.h - 92 - drop, c.bins, toneColor(p, c.tone))
}

function drawFoot(ctx: CanvasRenderingContext2D, p: Palette, data: ReportDocData, y: number): void {
  ctx.strokeStyle = p.line
  ctx.beginPath()
  ctx.moveTo(PAD, y + 0.5)
  ctx.lineTo(W - PAD, y + 0.5)
  ctx.stroke()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = p.sub
  ctx.font = `400 20px ${FONT}`
  ctx.fillText(clampText(ctx, data.stamp, INNER / 2), PAD, y + 24)
  ctx.textAlign = 'right'
  ctx.fillText('数据来源：塔机工作循环接口', W - PAD, y + 24)
}

/** 画一页（返回 canvas；页码由调用方给，避免首页/末页规则分叉） */
function drawPage(
  data: ReportDocData,
  plan: Plan,
  atoms: Atom[],
  page: number,
  total: number,
): HTMLCanvasElement {
  const p = palette()
  const canvas = document.createElement('canvas')
  canvas.width = W * RENDER_SCALE
  canvas.height = PAGE_H * RENDER_SCALE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas')
  ctx.scale(RENDER_SCALE, RENDER_SCALE)

  ctx.fillStyle = p.bg
  ctx.fillRect(0, 0, W, PAGE_H)

  let y = page === 0 ? PAD : H_RUN
  if (page > 0) drawRunHead(ctx, p, data)

  for (const a of atoms) {
    switch (a.k) {
      case 'head':
        drawHead(ctx, p, data, y)
        break
      case 'part': {
        const color = a.color === 'warn' ? p.warn : a.color === 'ok' ? p.ok : p.sub
        partTitle(ctx, p, PAD, y + 6, a.title, color)
        break
      }
      case 'kpi': {
        for (let i = a.from; i < Math.min(a.from + KPI_COLS, data.kpis.length); i++) {
          const k = data.kpis[i]
          const x = PAD + (i - a.from) * (KPI_W + KPI_GAP)
          card(ctx, p, x, y, KPI_W, H_KPI)
          ctx.textAlign = 'center'
          ctx.textBaseline = 'top'
          ctx.fillStyle = p.sub
          ctx.font = `400 21px ${FONT}`
          ctx.fillText(k.label, x + KPI_W / 2, y + 24)
          ctx.fillStyle = k.value === '—' ? p.sub : p.text
          ctx.font = `700 ${plan.kpiFonts[i]}px ${FONT}`
          ctx.fillText(k.value, x + KPI_W / 2, y + 58)
        }
        break
      }
      case 'risk':
        drawRisk(ctx, p, data, plan, a.i, y)
        break
      case 'chart':
        drawChartCard(ctx, p, data, plan, a.i, y)
        break
      case 'note':
        ctx.textAlign = 'left'
        ctx.textBaseline = 'top'
        ctx.fillStyle = p.sub
        ctx.font = `400 21px ${FONT}`
        ctx.fillText(clampText(ctx, a.text, INNER - 36), PAD + 18, y + 12)
        break
      case 'foot':
        // 页脚前面留一口气，别贴着上一张卡
        drawFoot(ctx, p, data, y + 18)
        break
    }
    y += a.h
  }

  // 页码：右下角，全页统一（首页也标，便于对页）
  ctx.textAlign = 'right'
  ctx.textBaseline = 'bottom'
  ctx.fillStyle = p.sub
  ctx.font = `400 19px ${FONT}`
  ctx.fillText(`${page + 1} / ${total}`, W - PAD, PAGE_H - 18)

  return canvas
}

/* ---------------- PDF：最小实现（DCTDecode 嵌 JPEG） ---------------- */

interface PdfPage {
  jpeg: Uint8Array
  w: number
  h: number
}

/** PDF 字符串：ASCII 直写，非 ASCII 用 UTF-16BE + BOM 的十六进制串（阅读器都能认） */
function pdfText(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/([()\\])/g, '\\$1')})`
  let hex = 'FEFF'
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    if (code > 0xffff) {
      const v = code - 0x10000
      const hi = 0xd800 + (v >> 10)
      const lo = 0xdc00 + (v & 0x3ff)
      hex += hi.toString(16).padStart(4, '0') + lo.toString(16).padStart(4, '0')
    } else {
      hex += code.toString(16).padStart(4, '0')
    }
  }
  return `<${hex.toUpperCase()}>`
}

function pdfDate(d: Date): string {
  const p2 = (n: number): string => String(n).padStart(2, '0')
  return `D:${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}+08'00'`
}

/** A4 点数 */
const PT_W = 595.28
const PT_H = 841.89

/**
 * 拼 PDF 字节。
 *
 * 只用到最朴素的特性：Catalog / Pages / Page / XObject(Image) / Contents，
 * 每页一张整幅 JPEG。不压缩内容流（内容流只有几行），不嵌字体（文字在图里）。
 */
export function buildPdf(pages: PdfPage[], title: string): Blob {
  const enc = new TextEncoder()
  const chunks: Uint8Array[] = []
  let len = 0

  const push = (part: string | Uint8Array): void => {
    const b = typeof part === 'string' ? enc.encode(part) : part
    chunks.push(b)
    len += b.byteLength
  }

  const offsets: number[] = []
  const startObj = (id: number): void => {
    offsets[id] = len
  }

  push('%PDF-1.4\n')
  // 二进制标记：告诉工具这不是纯文本
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]))

  const n = pages.length
  const infoId = 3 + n * 3

  startObj(1)
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')

  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')
  startObj(2)
  push(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${n} >>\nendobj\n`)

  pages.forEach((pg, i) => {
    const pageId = 3 + i * 3
    const contentId = pageId + 1
    const imageId = pageId + 2
    const content = `q\n${PT_W} 0 0 ${PT_H} 0 0 cm\n/Im0 Do\nQ\n`
    const contentBytes = enc.encode(content)

    startObj(pageId)
    push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PT_W} ${PT_H}] ` +
        `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    )

    startObj(contentId)
    push(`${contentId} 0 obj\n<< /Length ${contentBytes.byteLength} >>\nstream\n`)
    push(contentBytes)
    push('endstream\nendobj\n')

    startObj(imageId)
    push(
      `${imageId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.byteLength} >>\nstream\n`,
    )
    push(pg.jpeg)
    push('\nendstream\nendobj\n')
  })

  startObj(infoId)
  push(
    `${infoId} 0 obj\n<< /Title ${pdfText(title)} /Producer ${pdfText('石船安置房项目数字地图管理平台')} ` +
      `/CreationDate (${pdfDate(new Date())}) >>\nendobj\n`,
  )

  const total = infoId + 1
  const xrefAt = len
  push(`xref\n0 ${total}\n`)
  push('0000000000 65535 f \n')
  for (let id = 1; id < total; id++) {
    push(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`)
  }
  push(`trailer\n<< /Size ${total} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`)

  return new Blob(chunks as BlobPart[], { type: 'application/pdf' })
}

/** canvas → JPEG 字节（PDF 里直接 DCTDecode，不再转码） */
async function jpegOf(canvas: HTMLCanvasElement): Promise<PdfPage> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_Q))
  if (!blob) throw new Error('encode')
  const buf = new Uint8Array(await blob.arrayBuffer())
  return { jpeg: buf, w: canvas.width, h: canvas.height }
}

/* ---------------- 对外 ---------------- */

/**
 * 当前报表 → A4 PDF 文件（不落盘，交给调用方保存 / 分享）。
 *
 * 2026-11-30 现场改定：不再产出「每页图片」。那一版是为了应用内的分享页预览，
 * 而分享页已被要求去掉（点「导出分享」直接进系统文件页），图片就成了纯开销。
 */
export async function reportPdfFile(data: ReportDocData, name: string): Promise<File> {
  const plan = planOf(data)
  const paged = paginate(atomsOf(data, plan))
  const imgs: PdfPage[] = []
  for (let i = 0; i < paged.length; i++) {
    imgs.push(await jpegOf(drawPage(data, plan, paged[i], i, paged.length)))
  }
  const blob = buildPdf(imgs, name)
  return new File([blob], `${name}.pdf`, { type: 'application/pdf' })
}
