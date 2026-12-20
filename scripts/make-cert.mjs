#!/usr/bin/env node
/**
 * 生成本地 HTTPS 证书（一次性，之后可反复用）
 *
 * ## 为什么需要它
 *
 * Web Share（`navigator.share({files})`）是**安全上下文限定**的能力：http 页面里
 * iOS Safari 与 Android Chrome 都不定义它，于是「点一下 → 系统面板 → 微信 → 好友」
 * 这条唯一能带附件进微信的路直接不存在。本项目线上、现场调试都是 http，
 * 所以手机上永远只能退到「存文件」。
 *
 * 这个脚本给局域网调试补一个 https：自己签一个本地 CA，再用它签服务器证书
 * （SAN 里带上本机所有 IPv4），手机装上这个 CA 并完全信任之后，
 * `https://192.168.x.x:5174/` 就是真正的安全上下文，Web Share 立刻可用。
 *
 * ## 注意
 *
 * · 这是**调试用**自签证书。线上（115.159.67.12）要给 nginx 配真证书：有域名就用
 *   Let's Encrypt；只有公网 IP 时商用 CA 基本不签 IP 证书，还是得先有域名。
 * · `deploy/certs/` 整个目录都在 .gitignore 里 —— 私钥不进仓库。
 * · 证书 825 天（iOS 对服务器证书的上限，超过会直接不被信任）。
 *
 * 用法：`npm run cert`（已存在则跳过；`npm run cert -- --force` 重签）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const OUT = fileURLToPath(new URL('../deploy/certs', import.meta.url))
const CA_KEY = join(OUT, 'ca.key')
const CA_CRT = join(OUT, 'ca.crt')
const KEY = join(OUT, 'dev.key')
const CRT = join(OUT, 'dev.crt')
const force = process.argv.includes('--force')

/** 本机所有非内网回环的 IPv4 —— 手机就是从这些地址里的某一个访问的 */
function localIPv4() {
  const out = []
  for (const list of Object.values(networkInterfaces())) {
    for (const it of list ?? []) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address)
    }
  }
  return out
}

const ips = [...new Set(['127.0.0.1', ...localIPv4()])]
const sans = ['DNS:localhost', ...ips.map((ip) => `IP:${ip}`)].join(',')

function openssl(args) {
  return execFileSync('openssl', args, { cwd: OUT, stdio: ['ignore', 'pipe', 'pipe'] })
}

mkdirSync(OUT, { recursive: true })

if (!force && existsSync(CRT) && existsSync(KEY) && existsSync(CA_CRT)) {
  const covered = readFileSync(CRT, 'utf8')
  const missing = ips.filter((ip) => ip !== '127.0.0.1' && !covered.includes(ip))
  if (!missing.length) {
    console.log('证书已存在，跳过。要重签加 --force')
    console.log(`  CA：${CA_CRT}`)
    process.exit(0)
  }
  console.log(`本机出现新地址（${missing.join(', ')}），重签服务器证书…`)
}

if (!existsSync(CA_KEY) || !existsSync(CA_CRT) || force) {
  // 本地 CA：只用来签这台机器的开发证书，装了它的手机才认 https://192.168.x.x
  openssl([
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
    '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '3650',
    '-subj', '/CN=sc-digital-map dev CA/O=scDigitalMap',
    '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
  ])
  console.log(`✓ 本地 CA：${CA_CRT}`)
}

// 服务器证书：CN 用第一个非回环 IP，SAN 覆盖 localhost + 所有 IPv4
const cn = ips.find((ip) => ip !== '127.0.0.1') ?? '127.0.0.1'
openssl([
  'req', '-newkey', 'rsa:2048', '-nodes', '-sha256',
  '-keyout', 'dev.key', '-out', 'dev.csr',
  '-subj', `/CN=${cn}/O=scDigitalMap`,
  '-addext', `subjectAltName=${sans}`,
])

// 用 ext 文件而不是 -addext：x509 -req 不吃 -addext，只吃 -extfile
writeFileSync(
  join(OUT, 'dev.ext'),
  [
    `subjectAltName=${sans}`,
    'basicConstraints=CA:FALSE',
    'keyUsage=critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage=serverAuth',
    '',
  ].join('\n'),
  'utf8',
)

openssl([
  'x509', '-req', '-in', 'dev.csr',
  '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial',
  '-out', 'dev.crt', '-days', '825', '-sha256',
  '-extfile', 'dev.ext',
])

// csr / ext / serial 都是中间产物，留着也没用
for (const junk of ['dev.csr', 'dev.ext', 'ca.srl']) {
  rmSync(join(OUT, junk), { force: true })
}

console.log('✓ 服务器证书')
console.log(`  密钥：${KEY}`)
console.log(`  证书：${CRT}`)
console.log(`  覆盖地址：${ips.join(', ')}, localhost`)
console.log('')
console.log('下一步：npm run dev:https')
console.log('手机首次访问需要装一次 CA（地址在启动输出里给出），装完在')
console.log('「设置 → 通用 → 关于本机 → 证书信任设置」里把它打开「完全信任」。')
