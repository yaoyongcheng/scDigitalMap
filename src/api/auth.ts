import { request } from './http'
import { AUTH_PREFIX } from './config'
import { encryptLoginPayload } from './crypto'

/**
 * 登录域接口（对齐参考项目 ShiChuan_v1.0 · HotUpdate.dll LoginViewModel）
 *
 * 参考项目反编译结论（2026-12-21 复核）：
 *   ① GET  http://115.159.67.12:8081/api/user/auth/public-key  → { public_key: PEM }
 *   ② POST http://115.159.67.12:8081/api/user/auth/login        → body { encrypted_data: "..." }
 *      encrypted_data = RSA_PKCS1(JSON.stringify({ username, password }))
 *   ③ 响应 → { access_token, token_type, expires_in, user? }
 *
 * 服务端明确拒绝明文登录（返回「为了安全起见，登录请求必须加密」），所以这一步
 * 不能省。字段名 encrypted_data 来自 Unity 端 `{"encrypted_data":"..."}` 拼接，
 * 与普通登录接口常见的 username/password 完全不同。
 *
 * 登出：参考项目 `OnExitBtnClick` 只调用 `Application.Quit()`，未发服务端请求；
 * 本项目沿用服务端实测可用的 `POST /api/user/auth/logout`（同前缀，Bearer 鉴权，
 * 已用 cqscazf 账号验证：登出后原 token 再访问 /me 返回 401 令牌已失效）。
 */

/** 公钥接口的返回 */
interface PublicKeyData {
  public_key: string
}

/** 角色条目（服务端既可能给字符串，也可能给对象） */
interface RoleItem {
  role_name?: string
  roleName?: string
  name?: string
}

/** 用户对象（/login 的 data.user 与 /me 的 data 同构，字段名按实测兜底） */
interface RawUser {
  username?: string
  account?: string
  name?: string
  realName?: string
  real_name?: string
  nickname?: string
  nickName?: string
  roleName?: string
  role_name?: string
  role?: string | { name?: string }
  roles?: (string | RoleItem)[]
  organization?: string
}

/** 登录接口的返回 */
export interface LoginData {
  access_token: string
  token_type?: string
  /** 有效期（秒）。服务端若返回时间戳也兼容，见 toExpiresAt */
  expires_in?: number
  /** 服务端顺带返回的账号信息（参考项目只取 access_token，这里用来即时补全展示名/角色） */
  user?: RawUser
}

/** 本地会话 */
export interface Session {
  token: string
  /** 过期时间戳（ms），0 表示服务端没给有效期 */
  expiresAt: number
  /** 登录响应自带的账号信息（没有时为 undefined，由后续 /me 补全） */
  profile?: Profile
}

/** 账号信息（/me 的字段名没有文档，按常见命名兜底解析） */
export interface Profile {
  username: string
  /** 展示名（姓名/昵称），取不到时回落到账号 */
  displayName: string
  /** 角色名（服务端给了才显示） */
  role: string
}

/** expires_in 既可能是「多少秒」，也可能是时间戳，统一成毫秒时间戳 */
function toExpiresAt(expiresIn?: number): number {
  if (!expiresIn || !Number.isFinite(expiresIn)) return 0
  if (expiresIn > 1e12) return expiresIn // 毫秒时间戳
  if (expiresIn > 1e9) return expiresIn * 1000 // 秒时间戳
  return Date.now() + expiresIn * 1000 // 相对秒数（当前服务端行为）
}

/** 从任意用户响应解析出统一的 Profile（/login 的 user 与 /me 的 data 共用） */
function profileOf(raw: RawUser | null | undefined, fallbackName: string): Profile {
  const username = raw?.username || raw?.account || fallbackName
  const list = Array.isArray(raw?.roles)
    ? raw!.roles
        .map((r) => (typeof r === 'string' ? r : r?.role_name || r?.roleName || r?.name || ''))
        .filter(Boolean)
    : []
  const role =
    list.length > 0
      ? list.join(' / ')
      : typeof raw?.role === 'string'
        ? raw.role
        : (raw?.role?.name ?? raw?.roleName ?? raw?.role_name ?? '')
  return {
    username,
    displayName:
      raw?.realName || raw?.real_name || raw?.name || raw?.nickname || raw?.nickName || username,
    role,
  }
}

/** 取公钥 → 加密 → 登录，成功返回本地会话 */
export async function login(username: string, password: string): Promise<Session> {
  const { public_key: pem } = await request<PublicKeyData>(`${AUTH_PREFIX}/public-key`, {
    auth: false,
  })
  const encrypted = encryptLoginPayload(pem, { username, password })
  const data = await request<LoginData>(`${AUTH_PREFIX}/login`, {
    method: 'POST',
    auth: false,
    body: { encrypted_data: encrypted },
  })
  if (!data?.access_token) {
    throw new Error('登录响应缺少 access_token')
  }
  return {
    token: data.access_token,
    expiresAt: toExpiresAt(data.expires_in),
    profile: data.user ? profileOf(data.user, username) : undefined,
  }
}

/**
 * 登出。
 *
 * 路径与鉴权都以**现场实测**为准，不是反编译结论：
 *   · `POST /api/user/auth/logout`（`:8081`，与登录同前缀）→ `{"code":200,"message":"登出成功"}`；
 *   · 反编译里 `LoginRequestHelper.LoginOut` 拼的 `/v1/auth/logout` +
 *     不带端口的 `ServerUrl` 实测全 404（nginx 与本服务的 404 都不是同一层），
 *     详见 config.ts 的说明。以实测为准。
 *   · body 为空，只带 `Authorization: Bearer {token}`。
 *
 * 这里不吞异常：由 store 决定「服务端失败也要本地退出」。
 */
export async function logout(token: string): Promise<void> {
  await request<null>(`${AUTH_PREFIX}/logout`, { method: 'POST', token })
}

interface MeData extends RawUser {}

/**
 * 拉当前账号信息（带 token 的真实业务请求，用来验证登录态是否仍然有效）。
 *
 * 字段名以服务端实测为准（2026-12-21：cqscazf 返回
 * `{ username:"cqscazf", nickname:"重庆石船安置房", roles:["普通用户"], organization:"..." }`），
 * 同时保留常见命名兜底；全都取不到就回落到登录账号。
 * 调用方应把它当作「锦上添花」：失败不影响已登录状态，除非是 401。
 */
export async function fetchProfile(fallbackName: string): Promise<Profile> {
  const me = await request<MeData>(`${AUTH_PREFIX}/me`)
  return profileOf(me, fallbackName)
}
