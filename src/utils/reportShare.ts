/**
 * 报表 PDF 的交付：系统分享（微信优先）/ 下载 / 微信内置浏览器引导
 *
 * ## 为什么「直接调起微信好友」在浏览器里做不到
 *
 * 微信好友选择器不对网页开放。网页能做的只有三条路，本项目按顺序用前两条：
 *
 *   1. **Web Share Level 2**（`navigator.share({ files })`）：手机浏览器把 PDF
 *      交给系统面板，面板里微信是首位目标，点一下**直接进微信的会话选择**，
 *      再点好友即发送。这是浏览器内唯一能走到「选微信好友」的正规通道 ——
 *      中间那层系统面板是操作系统画的，网页无法跳过（`navigator.share` 没有
 *      「指定目标 App」的参数）。
 *   2. **微信内置浏览器**（`MicroMessenger`）：webview 既不支持文件分享，也不吃
 *      `a[download]`（iOS）。这里只能给引导（右上角「…」→ 在浏览器中打开）。
 *      若要在这里一键转发，必须有公众号 JS-SDK 签名 + `updateAppMessageShareData`，
 *      而那只能发**链接卡片**、不能发文件，且需要服务端签名，本端不具备。
 *   3. **原生壳 / 小程序**（`wx.shareFileMessage`）才能做到「选好友发文件」。
 *      当前是纯 H5/PWA，没有这层。
 *
 * 所以代码里的「微信优先」= 优先走 ①；① 不成立时明确告诉用户怎么走，而不是
 * 停在一个点了没反应的面板上。
 *
 * ## 2026-11-30 现场「iPhone 点了不弹微信」的结论：这条路被 http 掐死了
 *
 * Web Share 是**安全上下文限定**的能力：http 页面里 iOS Safari 的
 * `navigator.share` 根本不存在（不是抛错，是 undefined）。本项目线上是
 * `http://115.159.67.12:8080`、现场调试是 `http://192.168.x.x:5173`，两者都不是
 * 安全上下文，于是 ① 永远走不到，每次点击都静默落到 ③ 下载 —— 用户看到的就是
 * 「按钮点了没反应、微信没出来」。
 *
 * 因此现在的口径：
 *   · {@link shareDiag} 先把「卡在哪一环」判出来（insecure / no-api / no-files）；
 *   · `insecure` 时界面必须说「当前是 http，iOS 不给网页调系统分享」，并给出
 *     「存文件 → 微信里选文件」这条在 http 下确实能走通的路；
 *   · 根治只能给站点配 HTTPS —— 同一份前端代码，不用改。
 *
 * 注意 **微信唤起（`weixin://`）不受安全上下文限制**，http 下照样能拉起 App，
 * 只是拉起来也带不过去文件，用户还得自己在微信里挑文件。
 *
 * ## 2026-11-30 第二轮现场：`weixin://` 紧跟下载 = 两件事一起黄
 *
 * 上一版 `guide` 路径是「点『保存并打开微信』→ `downloadPdf()` → 立刻 `weixin://`」，
 * 结果两条都办不成：
 *
 *   1. iOS 一切到微信，本页的 blob 下载随即被取消 —— 文件根本没落进「文件」App，
 *      用户到微信里「+ → 文件」自然找不到；
 *   2. `weixin://` 只能把微信**首页**拉起来，没有任何 scheme 能在唤起时携带文件
 *      （`weixin://dl/business/...` 是开放平台用的，需要 appid 且只带链接）。
 *
 * 所以现在的口径变了：**保存与唤起彻底分开**，且唤起必须由用户自己点第二下 ——
 * 那一下才是合法手势，文件也早已落盘。
 *
 * ## 2026-11-30 第三轮现场：不要中间页，点一下就给文件
 *
 * 应用内那层「分享页」（逐页预览 + 发送 / 保存 / 返回）被要求去掉。现在的交付只有
 * 两条路，都不经过任何页面：
 *
 *   · 能用 Web Share（https）→ {@link sharePdf} 直接弹系统面板；
 *   · 其余 → {@link downloadPdf} 落文件。iOS 下载完会自己弹文件页，那一页底部的 ⬆
 *     是系统分享面板，微信在那儿（「更多…」是「用其他应用打开」，微信不在那儿）。
 *
 * 曾经有过一个「把 PDF 交给系统查看器、借它的分享按钮」的入口（`openPdfPreview`），
 * 随分享页一起去掉了 —— 落文件之后 iOS 弹的就是同一个查看器，不必多开一个标签。
 *
 * ## 未安装微信怎么判
 *
 * 网页读不到「装没装微信」——`navigator.share` 的面板里没有微信只是不显示。
 * 唯一能探的是 `weixin://` 这个 scheme：唤起后 1.8s 内页面若被切到后台
 * （`visibilitychange` / `blur` / `pagehide`）就算「打开了」，否则判「没装/被拦」。
 * 这是个启发式，桌面浏览器可能因为「是否允许打开外部应用」的弹窗误报，
 * 所以只移动端提供这个入口。
 */

/** 系统面板的三种结果 + 环境不支持 */
export type ShareOutcome = 'shared' | 'cancel' | 'failed' | 'unsupported'

interface FileShareData {
  files: File[]
  title?: string
  text?: string
}

type ShareCapable = Navigator & {
  canShare?: (data?: FileShareData) => boolean
  share?: (data?: FileShareData) => Promise<void>
}

/* ---------------- 能力诊断 ---------------- */

/** 为什么用不了系统分享面板（`ok` = 能用，其余都是拦路的那一条） */
export type ShareBlock =
  /** 能用 */
  | 'ok'
  /** 页面不是安全上下文（http）—— iOS 直接不提供 `navigator.share` */
  | 'insecure'
  /** 浏览器根本没有 Web Share（老 iOS / 部分厂商 WebView） */
  | 'no-api'
  /** 有 Web Share，但不支持分享**文件**（iOS 15 以下只认文本链接） */
  | 'no-files'

export interface ShareDiag {
  /** `window.isSecureContext`：https 或 localhost 才为 true */
  secure: boolean
  hasShare: boolean
  hasCanShare: boolean
  /** `canShare({files})` 的结果（没有 `canShare` 时为 false） */
  canShareFiles: boolean
  /** 微信 / 企业微信内置浏览器 */
  inWeChat: boolean
  /** 加到主屏后以独立窗口运行（PWA standalone） */
  standalone: boolean
  block: ShareBlock
}

function inWeChatUa(): boolean {
  if (typeof navigator === 'undefined') return false
  return /MicroMessenger/i.test(navigator.userAgent)
}

/**
 * 当前环境到底卡在哪一环。
 *
 * 判这条的意义：iOS 在 **http 页面里根本不定义** `navigator.share`，代码里看到的
 * 只是「不支持」，用户看到的只是「点了没反应」。把 `secure` 单独拎出来，界面才能
 * 说人话（「当前是 http，iPhone 不让网页调系统分享」），而不是含糊一句「不支持」。
 */
export function shareDiag(file?: File): ShareDiag {
  const secure = typeof window !== 'undefined' && window.isSecureContext === true
  const nav = (typeof navigator === 'undefined' ? {} : navigator) as ShareCapable
  const hasShare = typeof nav.share === 'function'
  const hasCanShare = typeof nav.canShare === 'function'
  let canShareFiles = false
  if (hasShare && hasCanShare) {
    try {
      canShareFiles = nav.canShare!(file ? { files: [file] } : undefined) === true
    } catch {
      canShareFiles = false
    }
  }
  let standalone = false
  try {
    const navAny = navigator as Navigator & { standalone?: boolean }
    standalone =
      navAny.standalone === true ||
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(display-mode: standalone)').matches)
  } catch {
    standalone = false
  }
  const block: ShareBlock = !secure ? 'insecure' : !hasShare ? 'no-api' : file && !canShareFiles ? 'no-files' : 'ok'
  return { secure, hasShare, hasCanShare, canShareFiles, inWeChat: inWeChatUa(), standalone, block }
}

/** 一行可读的诊断（贴在提示面板底部，让现场能截图回传） */
export function shareDiagText(d: ShareDiag): string {
  const bits: string[] = [
    d.secure ? 'https' : 'http（非安全上下文）',
    d.hasShare ? 'share ✓' : 'share ✗',
    d.hasCanShare ? (d.canShareFiles ? 'canShare(files) ✓' : 'canShare(files) ✗') : 'canShare ✗',
  ]
  if (d.inWeChat) bits.push('微信内置浏览器')
  if (d.standalone) bits.push('主屏独立窗口')
  return `诊断：${bits.join(' · ')}`
}

/**
 * 这份 PDF 能不能交给系统分享面板。
 *
 * 判不出来（老浏览器没有 `canShare` / 抛错）一律当不支持 —— 宁可下载，
 * 也不要点了按钮什么都不发生。**非安全上下文也直接判不支持**：那本来就没有
 * `navigator.share`，提前说清楚比让它 `undefined` 更早给出正确提示。
 */
export function canSharePdf(file: File): boolean {
  return shareDiag(file).block === 'ok'
}

/**
 * 交给系统面板。
 *
 * **调用即发**：`share()` 在第一个 `await` 之前同步发出，所以从点击处理里
 * 直接调（哪怕函数是 async）也不会丢用户手势。反过来，若先 `await` 生成
 * 文件再调，iOS 会报 NotAllowedError —— 那就退回下载。
 */
export async function sharePdf(file: File, title: string): Promise<ShareOutcome> {
  if (!canSharePdf(file)) return 'unsupported'
  try {
    await (navigator as ShareCapable).share!({ files: [file], title })
    return 'shared'
  } catch (err) {
    if ((err as DOMException | undefined)?.name === 'AbortError') return 'cancel'
    return 'failed'
  }
}

/**
 * 落成 PDF 文件 —— **iOS 上这是唯一能带对文件名的路**（2026-11-30 第十一轮）。
 *
 * ## 现场：发到微信成了 `Unknown.pdf`
 *
 * 上一版在 iOS 用 `window.open(blobUrl)` 开新标签页（为的是不顶掉本页）。那一页
 * 右上 ⬆ → 微信，好友收到的文件名是 `Unknown.pdf`。原因不在微信，也不在 PDF
 * 内容：**`blob:` 地址里没有文件名**，WebKit 只能给文档一个占位名；PDF 内部的
 * `/Title` 写得再对也不作数 —— 系统分享面板读的是 URL 上的名字。
 *
 * `a[download]` 的 `download="塔机周报_20261124-20261130.pdf"` 才是 Safari 认的
 * 名字来源：它会把这一串带到「存储到文件」和分享面板，微信收到的就是它。
 *
 * ## 代价，写清楚
 *
 * iOS 上这一下会把**当前页面**交给 PDF 阅读页 —— 用户点「完成 / 返回」回来是
 * 一次重新执行。这一步的观感由 `utils/viewRestore.ts` 定：先显示启动页
 * （`index.html` 的 `#boot`），加载完直接是作业报表，中间没有首页、也没有第二张
 * 加载页；快照在首帧之前铺好，所以那一屏连请求都不发。
 *
 * **http + iOS 上「本页不被顶掉」与「文件名正确」不可兼得**，这里选后者：
 * 用户要的是发出去的文件名。要两者兼得只能上 https 走 `navigator.share`
 * （`File.name` 就是文件名，且零导航）。
 *
 * `revokeObjectURL` 从 1.5s 放到 60s —— 手机上下载一个多页 PDF 常常要好几秒，
 * 地址被提前撤掉时 Safari 会拿到一个已失效的 blob（下载中断 / 文件打不开）。
 */
export function downloadPdf(file: File, name: string): void {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = `${name}.pdf`
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** 是否移动端（决定要不要给「打开微信」这个入口） */
export function isMobile(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Android|iPhone|iPad|iPod|HarmonyOS|Mobile/i.test(navigator.userAgent)
}

/**
 * 是否 iOS / iPadOS。
 *
 * 用来决定「保存之后还要不要给一颗『打开微信』」：iOS 下载完会自己弹文件页，
 * 那一页底部就有系统分享 ⬆（微信在里面），再摆一个只会跳到微信首页的按钮反而
 * 把人带偏；安卓没有这一页，落盘后还需要一句「去『文件 → 下载』取」+ 微信入口。
 *
 * iPadOS 13+ 的 UA 伪装成 macOS，靠触点数补判（`maxTouchPoints > 1`）。
 */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  return /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1
}

export type WeChatOpen = 'opened' | 'missing'

/**
 * 用 `weixin://` 唤起微信。
 *
 * 返回 `opened` 只代表「页面切走了」，不代表微信真的把文件带过去了 ——
 * 网页无法把 Blob 塞进微信，用户仍需在微信里从「文件」选中刚保存的 PDF。
 * 这就是这条路的天花板，界面上要把话说清楚，不要让人以为「点了就发出去了」。
 */
export function openWeChat(): Promise<WeChatOpen> {
  return new Promise((resolve) => {
    let settled = false
    let timer = 0

    const cleanup = (): void => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('blur', onHide)
      window.clearTimeout(timer)
    }
    const done = (v: WeChatOpen): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(v)
    }
    function onVis(): void {
      if (document.visibilityState === 'hidden') done('opened')
    }
    function onHide(): void {
      done('opened')
    }

    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', onHide)
    window.addEventListener('blur', onHide)

    // 用 a[href] 点一下：iOS 上直接改 location 会弹「无法打开网页」，
    // a 标签找不到处理程序时是静默失败，正好留给超时判定
    const a = document.createElement('a')
    a.href = 'weixin://'
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()

    timer = window.setTimeout(() => done('missing'), 1800)
  })
}
