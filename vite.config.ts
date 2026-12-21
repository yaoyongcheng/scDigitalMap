import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Connect, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * 构建标识 —— 让**每一次构建的所有产物文件名都唯一**。
 *
 * ## 为什么需要它（2026-12-03 线上事故的直接原因）
 *
 * Rollup 的 chunk hash **不包含它所 import 的 entry 文件名**。于是主包名从
 * `index-msFJq8tN.js` 变成 `index-7M7ZJyJN.js` 之后，懒加载的
 * `mpegts-BtwphDNW.js` **仍然叫这个名字**，但内容里 import 的却是新主包；
 * 更糟的是两个主包名长度相同（都是 19 字符），所以**新旧 chunk 的字节数一模一样**。
 *
 * 服务器按大小 / 时间戳同步（FTP 覆盖、rsync --size-only、面板「跳过已存在」）时
 * 就会漏掉这个同名文件，最终线上出现：
 *
 *   index.html  → 新主包 7M7ZJyJN          ✓
 *   新主包       → 期望 mpegts-BtwphDNW.js  ✓
 *   服务器上的 mpegts-BtwphDNW.js → import 旧主包 msFJq8tN   ✗
 *
 * 点开视频监控才懒加载 mpegts，于是**旧主包被当作依赖又执行了一遍**，
 * `createApp().mount('#app')` 把已经渲染好的整屏（连同监控层）替换掉 ——
 * 现场看到的「点视频监控回弹到工作台初始页」就是这么来的；第二次不复发是因为
 * ESM 模块已进缓存，不会再执行一次。
 *
 * 把 BUILD_ID 写进**所有 chunk / entry 的文件名**后，这种「同名不同内容」在
 * 物理上不可能再出现：任何一次构建的产物名都与上一版不同，漏传会直接 404 暴露，
 * 而不是静默跑起一份旧代码。
 *
 * 取 git 短 sha：同一 commit 重复构建产物名一致（保持可复现）；工作区有改动时
 * 追加时间戳，避免「同一 sha、不同代码」再次撞名。无 git 环境退回时间戳。
 */
const BUILD_ID = (() => {
  const run = (cmd: string): string =>
    execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const sha = run('git rev-parse --short HEAD')
    const dirty = run('git status --porcelain').length > 0
    return dirty ? `${sha}d${Date.now().toString(36)}` : sha
  } catch {
    return `t${Date.now().toString(36)}`
  }
})()

// 塔机实时推送的 MQTT↔WebSocket 桥（dev / preview / serve.mjs 共用）
import { attachMqttBridge } from './server/mqttBridge.mjs'
// 报警撒点的标定数据：构建时原样产出到 dist/config/，部署后可直接改
import mapCalibration from './src/data/map-calibration.json'

/**
 * 塔机数据服务反代（仅开发期）
 *
 * `tciccs:30400` **不放行任何跨域来源** —— 带 `Origin` 的预检 `OPTIONS` 一律
 * `403 Invalid CORS request`，正常 POST 的响应里也没有 `Access-Control-Allow-Origin`。
 * 浏览器因此读不到响应体，而 Postman / curl 不执行同源策略，看上去就成了
 * 「Postman 能调、页面调不通」。开发期用这个中间件把它挂到同源的 `/crane-api` 下。
 *
 * 为什么不用 `server.proxy`：Vite 8（rolldown）的代理是原生实现，走自己的
 * 网络栈，对这类非常规端口（:30400）在本机直接 ECONNREFUSED；
 * 用 Node 的 `fetch` 手写一层更可控，也能在 `server/serve.mjs` 里复用同一套逻辑。
 *
 * 只转发这一个前缀、只接受 POST、请求体上限 64KB —— 它不是通用代理。
 */
const CRANE_PREFIX = '/crane-api'
const CRANE_UPSTREAM = 'https://tciccs.cscec3bxjy.cn:30400'

/**
 * 物联网网关的反代前缀（`/iot-api/*` → `iot.cscec3b-iti.com`）
 *
 * 与塔机是同一个病，但**病灶更窄**，这点值得记清楚：
 *
 * | 接口 | 预检 OPTIONS | 实际响应 ACAO | 浏览器能直连吗 |
 * |---|---|---|---|
 * | `/api/data/v1/tsdb/*` | 200 + `allow-origin/headers/methods` | 有（回显 origin） | **能** |
 * | `/api/webgateway/v1/access/token` | **403，无任何 CORS 头** | **无** | **不能** |
 *
 * 也就是说数据接口本身是好的，唯独**换令牌那个接口没进 CORS 过滤链**。
 * 浏览器带 `Content-Type: application/json` 发 POST 必然先打预检，预检 403 →
 * 请求根本出不去，`fetch` 抛 TypeError。于是 `ensureToken()` 永远失败，
 * 三个取数函数统统拿到 null，页面四格全「—」——**且不显示「重新登录」提示条**，
 * 因为那提示只认 401，而这里连 HTTP 状态码都没拿到。
 *
 * 这正是「V2 有数据、我们没有」的真正原因：V2 是 Unity 客户端走原生 socket，
 * 不受同源策略约束；我们是浏览器，绕不过预检。拿 curl / node 直连都能成功，
 * 所以历史上一直误判成「参数不对」「权限被收回」。
 *
 * 试过且不通的路（别再试）：
 *   · `Content-Type: text/plain` 绕预检 → 服务端 415，该接口只吃 application/json
 *   · `application/x-www-form-urlencoded` → 同样 415
 *   · 换 Origin 求进白名单 → localhost / *.github.io / null 全部 403
 *   · `mode: 'no-cors'` → 请求能发出但响应是 opaque，读不到 token
 *
 * 唯一可行的就是同源反代。**注意它有部署前提**：`npm run dev` / `preview` 与
 * `npm run deploy:http`（server/serve.mjs）都有这层；GitHub Pages 是纯静态托管，
 * 没有反代 —— 那种部署下电梯数据必然拿不到，除非原厂把 token 接口的 CORS 补上。
 */
const IOT_PREFIX = '/iot-api'
const IOT_UPSTREAM = 'https://iot.cscec3b-iti.com'

/**
 * 设备数据服务反代前缀（`/device-api/*` → `115.159.67.12:8090`）
 *
 * 监控预警（`POST /api/device/query-exec?id=xyc-yz`）挂在 `:8090`，而该服务的
 * CORS 白名单**只放行 `http://localhost:5173` 与 `http://127.0.0.1:5173`**
 * （2026-12-21 实测）：局域网访问 `http://192.168.8.54:5173` 时，带 `Origin`
 * 的预检 `OPTIONS` 直接 `403 CORS origin denied`，正常 POST 也 403 且没有任何
 * `Access-Control-*` 头 —— 浏览器在预检阶段就拦掉，fetch 抛 TypeError。
 * 参考项目是 Unity 客户端，走原生请求不受同源策略约束，所以从没暴露这个问题。
 *
 * 和 `/crane-api`、`/iot-api` 一样挂到同源下；这层代理只转发 POST、请求体上限
 * 64KB，且需要透传 `Authorization`（:8090 要 Bearer token，无 token 返回 HTTP 200
 * 但业务码 `{"code":401,"msg":"未授权"}`）。`server/serve.mjs` 有同款反代。
 */
const DEVICE_PREFIX = '/device-api'
const DEVICE_UPSTREAM = 'http://115.159.67.12:8090'

const PROXY_MAX_BODY = 64 * 1024

/**
 * 反代处理器工厂：dev server 与 preview server 共用一份。
 *
 * connect 的挂载会把 `req.url` 截成前缀之后的部分（`/crane-api/x` → `/x`），
 * 正好原样拼到上游主机名上，不用自己剥前缀。
 *
 * `maxBody` 限的是**请求体**（查询条件，几 KB）；响应不设上限 ——
 * 电梯工况一次能回 658 帧、几百 KB，卡住就把数据截断了。
 */
function postProxy(
  upstream: string,
  timeoutMs = 20_000,
  opts: { forwardAuth?: boolean } = {},
): Connect.NextHandleFunction {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.statusCode = 405
      res.setHeader('Allow', 'POST')
      res.end('Method Not Allowed')
      return
    }

    const chunks: Buffer[] = []
    let size = 0
    try {
      await new Promise<void>((resolve, reject) => {
        req.on('data', (c: Buffer) => {
          size += c.length
          if (size > PROXY_MAX_BODY) {
            req.destroy()
            reject(new Error('too large'))
            return
          }
          chunks.push(c)
        })
        req.on('end', () => resolve())
        req.on('error', reject)
      })
    } catch {
      res.statusCode = 413
      res.end('Payload Too Large')
      return
    }

    try {
      const up = await fetch(`${upstream}${req.url ?? ''}`, {
        method: 'POST',
        headers: {
          'Content-Type': req.headers['content-type'] ?? 'application/json; charset=UTF-8',
          Accept: 'application/json',
          ...(opts.forwardAuth && req.headers.authorization
            ? { Authorization: req.headers.authorization }
            : {}),
        },
        body: Buffer.concat(chunks),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await up.text()
      res.statusCode = up.status
      res.setHeader('Content-Type', up.headers.get('content-type') ?? 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(text)
    } catch (e) {
      res.statusCode = 502
      res.end(`Bad Gateway: ${(e as Error)?.message ?? e}`)
    }
  }
}

/**
 * 报警撒点标定的静态产物（`config/map-calibration.json`）
 *
 * 标定是「会变的数据」，不是代码：换一张场景截图、加一台相机、微调一个点位，
 * 都不该逼着重新打包。这里把它从 `src/data/map-calibration.json` 原样发射到
 * 产物根目录，前端运行时 fetch 这份（见 `data/mapCalibration.ts`）——
 * 部署后直接改服务器上的 JSON、刷新即生效。
 *
 * 开发期也要能取到：dev 不走构建，单独挂一条中间件返回同一份内容，
 * 否则本地永远只在测「打包默认值」这条兜底路径。
 */
function mapCalibrationAsset(): Plugin {
  let base = '/'
  return {
    name: 'sc-map-calibration',
    configResolved(config) {
      base = config.base.endsWith('/') ? config.base : `${config.base}/`
    },
    configureServer(server) {
      const url = `${base}config/map-calibration.json`
      // 每次请求现读磁盘：dev 下改完 JSON 刷新就生效，不用重启 vite
      const file = fileURLToPath(new URL('./src/data/map-calibration.json', import.meta.url))
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] !== url) {
          next()
          return
        }
        try {
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-cache')
          res.end(readFileSync(file, 'utf8'))
        } catch {
          res.statusCode = 500
          res.end('calibration file unreadable')
        }
      })
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'config/map-calibration.json',
        source: JSON.stringify(mapCalibration, null, 2),
      })
    },
  }
}

function craneProxy(): Plugin {
  const handler = postProxy(CRANE_UPSTREAM)
  return {
    name: 'sc-crane-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(CRANE_PREFIX, handler)
    },
    /**
     * `vite preview` 用的是 preview server，**不共享** `configureServer` 挂的中间件。
     * 不挂这一份的话，用 `npm run preview` 验证 `dist` 产物时 `/crane-api` 会 404，
     * 看着像「反代白写了」—— 其实只是挂错了服务器。
     */
    configurePreviewServer(server) {
      server.middlewares.use(CRANE_PREFIX, handler)
    },
  }
}

/**
 * 物联网网关反代（`/iot-api`）—— 动机见上方 `IOT_PREFIX` 的说明。
 *
 * 超时给 25s：换令牌 + 一次 6 小时工况窗可能回几百 KB，比塔机慢。
 */
function iotProxy(): Plugin {
  const handler = postProxy(IOT_UPSTREAM, 25_000)
  return {
    name: 'sc-iot-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(IOT_PREFIX, handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(IOT_PREFIX, handler)
    },
  }
}

/**
 * 设备数据服务反代（`/device-api`）—— 动机见上方 `DEVICE_PREFIX` 的说明。
 * 需要透传 Authorization（:8090 的 query-exec 要 Bearer token）。
 */
function deviceProxy(): Plugin {
  const handler = postProxy(DEVICE_UPSTREAM, 20_000, { forwardAuth: true })
  return {
    name: 'sc-device-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(DEVICE_PREFIX, handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(DEVICE_PREFIX, handler)
    },
  }
}

/**
 * 塔机实时推送的同源桥（`/mqtt`）
 *
 * 浏览器碰不到原始 TCP 1883，所以历史上是转发到厂商的 WS 网关
 * `ws://115.159.67.12:8084/mqtt`。但那条网关路由 2026-11-12 傍晚起持续
 * 502/404（同一时刻 1883 完全正常、订阅立刻收到三台车推送）—— 坏的是 WS 包装，
 * 不是数据。现在改为**本机直连 1883，自己对外提供 WebSocket**，
 * 实现见 `server/mqttBridge.mjs`（dev / preview / serve.mjs 共用一份）。
 *
 * 前端零改动：照旧连同源 `/mqtt` 说 MQTT-over-WS。
 */
type UpgradeServer = { httpServer?: import('node:http').Server | null }

function attachMqttUpgrade(server: UpgradeServer): void {
  const httpServer = server.httpServer
  if (!httpServer) return
  attachMqttBridge(httpServer)
}

function mqttWsProxy(): Plugin {
  return {
    name: 'sc-mqtt-ws-proxy',
    apply: 'serve',
    configureServer(server) {
      attachMqttUpgrade(server)
    },
    // 同 craneProxy：preview server 不共享 configureServer 挂的东西
    configurePreviewServer(server) {
      attachMqttUpgrade(server)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  // 子路径部署：新项目 scDigitalMap 挂在 `/scDigitalMap/` 下（2026-12-20 从 xycDigitalMap 复制并改名）。
  // 注意它不是「随手改的名字」：下面 manifest 的 id / start_url / scope 与
  // workbox 的 navigateFallback 都写死了同一前缀，四处必须一起改，否则 PWA
  // 会被系统当成另一个应用（桌面出现第二个图标）、SW 的导航回退也会 404。
  // 若改为根路径部署，把这四处一起换成 '/'。
  base: '/scDigitalMap/',

  plugins: [
    vue(),

    // 开发期把塔机数据服务挂到同源下（CORS 白名单不含本站，直连必被拦）
    craneProxy(),

    // 物联网网关：换令牌接口预检 403 且无 ACAO，浏览器直连必失败（数据接口本身没问题）
    iotProxy(),

    // 设备数据服务：:8090 的 CORS 白名单只放行 localhost:5173，局域网访问必被拦
    deviceProxy(),

    // 塔机实时推送：broker 的 MQTT-over-WS 挂到同源 /mqtt
    mqttWsProxy(),

    // 撒点标定：把 src/data/map-calibration.json 发到产物根目录，可在服务器直接改
    mapCalibrationAsset(),

    VitePWA({
      // 现场用户不会手动刷新，用 autoUpdate 让新版本静默生效
      registerType: 'autoUpdate',

      // 这些图标同时用于 <link rel="icon">，需一并纳入预缓存清单
      includeAssets: ['favicon-64.png', 'apple-touch-icon.png'],

      /**
       * 关闭自动注入注册脚本，改为 src/utils/pwa.ts 手动注册。
       *
       * 动因：注入的 registerSW.js 是写死的 register(url, { scope })，
       * 没有任何回调入口，无法挂「回到前台/定时主动检查更新」，也无法显式
       * 声明 updateViaCache（详见 pwa.ts 顶部注释与实测说明）。
       *
       * 影响面（实测）：
       *   构建产物不再有 dist/registerSW.js；index.html 不再注入该 script；
       *   预缓存清单从 9 条降到 8 条。
       *   注册逻辑全部由 pwa.ts 接管，且只在生产构建下执行。
       *
       * 顺带：dev 下也不再注入（插件据此判断，见 chunk-I2Z7IWCN.js:656），
       * 此前 dev 的 SW 会缓存旧外壳、干扰本地调试。
       * 注：devOptions 仍保留 enabled —— 开发期还要靠它注入 manifest 调试；
       * 已注册过 dev SW 的浏览器需清除一次站点数据。
       */
      injectRegister: null,

      /**
       * manifest（2026-11-19 补全主屏安装字段）
       *
       * 这次补的都是「能安装」与「装完打开是对的」所必需、但原来缺的：
       *   · `id`        —— PWA 的身份。不写则由 `start_url` 推导，将来一旦改
       *                    start_url（比如加统计参数），系统会当成另一个应用，
       *                    桌面上出现第二个图标。写死成站点根。
       *   · `start_url` —— 从主屏打开时进哪个地址。不写就沿用「添加时的当前页」，
       *                    用户在监控页添加到桌面，以后点开就直接落在监控层，
       *                    而不是首页。统一进首页，`?from=homescreen` 供埋点/引导识别。
       *   · `scope`     —— 独立窗口的边界。站内跳转留在应用内，出站才开浏览器。
       *   · `display_override` —— Chromium 系（小米 / OPPO / vivo / 华为的 WebView
       *                    与 Chrome）按这个顺序挑显示模式，排在前面不被支持时
       *                    自动降级，避免个别内核不认识 standalone 就退回带地址栏。
       *   · maskable 专用图 —— 原先把 512 同时当 any 与 maskable 用，但那张图的
       *                    主体贴边（约占 76% 宽），安卓自适应图标会把两端柱子裁掉。
       *                    现在换成主体缩进中心安全区的 pwa-maskable-512.png。
       *   · 名称与图标（2026-11-24）—— 应用名统一为「数字地图」，`name` 与
       *                    `short_name` 取同一个短名，安装弹窗与主屏标签都显示它。
       *                    图标换成本次提供的「云构智策」标识：7 张 PNG 全部按同一张
       *                    母图重出（`docs/assets/app-icon-1024.png` 是母图，不进产物）。
       *                    母图已去掉原图右下角的水印；白色留边不要，直接内缩裁到
       *                    圆角之内，做成满幅方形，系统自己的圆角/圆形遮罩才不会露白边。
       *                    maskable 那版单独把主体缩到 80% 安全区，四周用边缘中位色
       *                    拉伸补满 —— 底部文字靠近下沿，不缩进去会被圆形遮罩切掉。
       *
       * 刻意不写 `shortcuts`：那需要 `?open=cam` 这类深链支持，当前应用没有
       * 查询参数路由，写了只会点到首页 —— 宁可不写，也不放死链接。
       */
      manifest: {
        id: '/scDigitalMap/',
        name: '数字地图',
        short_name: '数字地图',
        description: '石船安置房项目数字地图管理平台 · 移动端',
        lang: 'zh-CN',
        dir: 'ltr',
        start_url: '/scDigitalMap/?from=homescreen',
        scope: '/scDigitalMap/',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui', 'browser'],
        orientation: 'any',
        /**
         * theme_color 决定系统状态栏区域底色，也是 iOS 判断状态栏文字颜色的依据
         * （深底配白字、浅底配黑字）。取浅色与导航栏 #fff 一致，避免工作台等
         * 浅色页面顶部出现一条黑带；首页与横屏覆盖层运行时会由
         * src/utils/themeColor.ts 动态改回深色。
         */
        theme_color: '#ffffff',
        /**
         * background_color 有两处用途：安卓 12+ 的启动画面底色，以及部分内核
         * 在应用首帧前铺的底。与 index.html 内联的 #boot 骨架同色，启动全程
         * 不出现白闪。
         */
        background_color: '#0b1a2b',
        categories: ['business', 'productivity'],
        prefer_related_applications: false,
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          // maskable：主体缩进中心 80% 安全区，安卓自适应图标（圆形/方圆/水滴）不裁主体
          { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          // 部分安卓内核取 manifest 里的图标做主屏图标，带上 180 与 iPad 尺寸更稳
          { src: 'apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
          { src: 'pwa-152x152.png', sizes: '152x152', type: 'image/png', purpose: 'any' },
          { src: 'pwa-167x167.png', sizes: '167x167', type: 'image/png', purpose: 'any' },
        ],
      },

      workbox: {
        /**
         * 预缓存 = 应用外壳，只含构建产物。
         * 图标不在此列，由上面的 includeAssets 负责 —— 两处都写会导致
         * 同一个图标在预缓存清单里出现两次（实测 13 条中有 4 条是重复项）。
         *
         * 刻意排除 img/ 下的业务图片（8 张 / 1.1 MB）—— 进预缓存会让首次安装
         * 流量暴涨，且这些图并非每次都需要。
         * 2026-10：业务图已由 jpg/png 统一转为 WebP（原 1.8 MB → 1.1 MB）；
         * 原先两张零引用的 cam-kitchen.png / cam-frame.png（共 1.5 MB）已移出
         * public/，不再进发布产物。
         */
        globPatterns: ['**/*.{js,css,html,woff2}'],

        // 预缓存体积上限（默认 2 MB），留出余量
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,

        // 单页应用：所有导航请求回退到 index.html（必须与 base 同前缀）
        navigateFallback: '/scDigitalMap/index.html',

        runtimeCaching: [
          {
            // 业务图片全部走运行时缓存：首次访问后长期可用
            urlPattern: /\/img\/.*\.(?:png|jpg|jpeg|webp|svg)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'sc-img',
              expiration: {
                maxEntries: 60,
                maxAgeSeconds: 60 * 60 * 24 * 30, // 30 天
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },

      // 让 dev 环境下也能看到 manifest 与 SW，便于调试
      devOptions: { enabled: true },
    }),
  ],

  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },

  build: {
    // 与 PWA 预缓存策略配套：图片不进预缓存，靠运行时缓存兜底
    chunkSizeWarningLimit: 800,

    /**
     * 产物文件名统一带 BUILD_ID（原因见文件顶部 BUILD_ID 注释）。
     *
     * 只改 js：css 与图片由 `assetFileNames` 管，它们的 hash 如实反映内容，
     * 没有「引用别人却不进 hash」的问题。
     */
    rollupOptions: {
      output: {
        entryFileNames: `assets/[name]-[hash]-${BUILD_ID}.js`,
        chunkFileNames: `assets/[name]-[hash]-${BUILD_ID}.js`,
      },
    },

    // 关键：禁止 esbuild 把 @media (max-width: 480px) 改写成 Media Queries Level 4
    // 的范围语法 (width<=480px)。该语法需 Chrome 104+ / Safari 16.4+，
    // 而这条媒体查询正是手机全屏显示的关键 —— 在不支持的设备上会静默失效，
    // 导致小屏仍渲染成 390px 手机壳。固定保守目标以保证传统写法原样输出。
    cssTarget: ['chrome87', 'safari14', 'firefox78', 'edge88'],
  },
})
