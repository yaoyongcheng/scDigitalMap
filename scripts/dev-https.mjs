#!/usr/bin/env node
/**
 * 起一个 **https** 的开发服务器（手机验证「分享到微信」用）
 *
 * 前置：`npm run cert` 生成 `deploy/certs/dev.key|dev.crt`。
 *
 * ## 为什么单开一个脚本，而不是改 `npm run dev`
 *
 * https 只对「手机验证 Web Share」这一件事有意义，日常调试仍是 http（证书要装一次、
 * PWA 的 SW 在 https 下会真的注册，容易把调试搞乱）。所以这里用 Vite 的 JS API 就地
 * 覆盖 `server.https` 与端口，**不动 vite.config.ts** —— 也就不会触发正在跑着的那个
 * dev server 重启。端口固定 5174，可以和 5173 的 http 版本并存对照。
 *
 * ## 为什么还要把后端代理一遍
 *
 * 页面一旦是 https，浏览器就会按「混合内容」拦掉所有 http 接口（登录 :8081、
 * 台账 :8084、报警 :8085、天气 :8088、CDN :9689）—— 登录都过不去，页面等于空壳。
 * `deploy/README.md` 的硬约束 1 讲的就是这件事，它是「整站上 https」真正的门槛。
 *
 * 这里给每条后端挂一个同源前缀（`/p8081` → `http://115.159.67.12:8081`），并把
 * `VITE_API_BASE` 等环境变量指过去。于是浏览器看到的是同源 https，混合内容问题消失，
 * 而**前端代码一行都不用改** —— 这同时也验证了线上该怎么改（nginx 做同样的事）。
 *
 * 注意故意**不代理** `/p9092`（监控 FLV 流）：这里只为验证报表分享，视频那一路
 * 在 https 下仍会被拦，属已知限制。
 */
import { existsSync, readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const DIR = fileURLToPath(new URL('../deploy/certs/', import.meta.url))
const KEY = `${DIR}dev.key`
const CRT = `${DIR}dev.crt`
const CA = `${DIR}ca.crt`

if (!existsSync(KEY) || !existsSync(CRT)) {
  console.error('缺少证书：先跑 `npm run cert`')
  process.exit(1)
}

const PORT = Number(process.env.PORT ?? 5174)
const BASE = '/scDigitalMap/'

function lanIPv4() {
  const out = []
  for (const list of Object.values(networkInterfaces())) {
    for (const it of list ?? []) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address)
    }
  }
  return out
}

const ips = lanIPv4()
const host = ips[0] ?? 'localhost'
const origin = `https://${host}:${PORT}`

/**
 * 同源前缀 → 真实后端。只覆盖报表这条链要用的那几个：
 * 登录换 token（8081）、设备台账（8084）、视频报警（8085，报表页不直接用但首页要）、
 * 天气（8088）、场景图 CDN（9689）。
 */
const PROXIES = [
  ['/p8081', 'http://115.159.67.12:8081'],
  ['/p8084', 'http://115.159.67.12:8084'],
  ['/p8085', 'http://115.159.67.12:8085'],
  ['/p8088', 'http://115.159.67.12:8088'],
  ['/p9689', 'http://120.26.34.95:9689'],
]

// 必须在 createServer 之前设好：Vite 解析 config 时就会读这些 VITE_* 变量
process.env.VITE_API_BASE = `${origin}/p8081`
process.env.VITE_DATA_BASE = `${origin}/p8084`
process.env.VITE_WF_BASE = `${origin}/p8085`
process.env.VITE_WEATHER_BASE = `${origin}/p8088`
process.env.VITE_CDN_ORIGIN = `${origin}/p9689`

/**
 * 一个前缀一条代理。
 *
 * 用 node:http 直接转发而不是先攒请求体：视频以外的响应里也有几 MB 的 JSON，
 * 而且 `req.pipe()` 天然支持长响应（将来若要接流也不用改）。
 * `Origin` / `Referer` 必须去掉 —— 上游会对陌生来源回 403 或回一个不带 ACAO 的响应。
 */
function makeProxy(prefix, target) {
  const u = new URL(target)
  return (req, res, next) => {
    if (!(req.url ?? '').startsWith(prefix)) {
      next()
      return
    }
    const path = (req.url ?? '').slice(prefix.length) || '/'
    const headers = { ...req.headers }
    headers.host = u.host
    delete headers.origin
    delete headers.referer

    const up = httpRequest(
      { hostname: u.hostname, port: u.port || 80, path, method: req.method, headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers)
        r.pipe(res)
      },
    )
    up.on('error', (e) => {
      res.statusCode = 502
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end(`Bad Gateway: ${e.message}`)
    })
    req.pipe(up)
  }
}

/** 把 CA 证书发出去，手机点一下就能下载描述文件 */
function extraRoutes() {
  const proxies = PROXIES.map(([prefix, target]) => makeProxy(prefix, target))
  return {
    name: 'sc-https-extras',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] === '/ca.crt' && existsSync(CA)) {
          res.statusCode = 200
          // 这两个头让 Safari 把它当「描述文件」而不是一段文本
          res.setHeader('Content-Type', 'application/x-x509-ca-cert')
          res.setHeader('Content-Disposition', 'attachment; filename="sc-dev-ca.crt"')
          res.setHeader('Cache-Control', 'no-store')
          res.end(readFileSync(CA))
          return
        }
        next()
      })
      for (const p of proxies) server.middlewares.use(p)
    },
  }
}

const server = await createServer({
  server: {
    host: true,
    port: PORT,
    https: { key: readFileSync(KEY), cert: readFileSync(CRT) },
  },
  plugins: [extraRoutes()],
})

await server.listen()

console.log('')
console.log('  https 开发服务器已启动（手机上 Web Share / 系统分享面板可用）')
console.log('')
console.log(`  应用    ${origin}${BASE}`)
console.log(`  装 CA   ${origin}/ca.crt`)
console.log('')
console.log('  接口已同源代理（否则 https 页面会被混合内容拦死）：')
for (const [prefix, target] of PROXIES) console.log(`    ${prefix}  →  ${target}`)
console.log('  未代理：监控 FLV（:9092）在 https 下仍会被拦，属已知限制')
console.log('')
console.log('  手机首次使用：')
console.log('   1. Safari 打开上面「装 CA」那条 → 允许下载描述文件')
console.log('   2. 设置 → 通用 → VPN与设备管理 → 安装该描述文件')
console.log('   3. 设置 → 通用 → 关于本机 → 证书信任设置 → 打开「完全信任」')
console.log('   4. 回到应用点「导出分享」：此时应直接弹系统分享面板，选微信即带附件')
console.log('')
