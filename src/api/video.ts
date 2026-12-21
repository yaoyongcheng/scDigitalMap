import { ALARM_DEVICE_ID, DEVICE_BASE } from './config'
import { ApiError, notifyUnauthorized } from './http'

/**
 * 监控预警（按参考项目 ShiChuan_v1.0 实现替换）
 *
 * 参考项目（Unity 端 HotUpdate.dll）的监控预警调用链：
 *   `PersonService.GetAlarmRecordsData()`
 *     → `HttpService.LoadDataByPost(PersonURL, "{\"key\":\"alarm_records\",\"params\":{}}", cb)`
 *     → `PersonService.ExtractLatestRow(text)`：要求 `code == 200`，取 `data.rows`
 *     → 回调 `onAlarmRecordsDataReceived(rows.ToJson())`
 *
 * 据此实现：
 *   ① `PersonURL` 是设备数据服务 `:8090` 的通用查询入口
 *      `POST /api/device/query-exec?id=<设备ID>`（设备 ID 实测为 `xyc-yz`：
 *      该设备是人员服务设备，`personnel_info` / `alarm_records` 等 key 都能查）；
 *   ② 请求体固定为 `{"key":"alarm_records","params":{}}`，Content-Type 为
 *      `application/json`；鉴权沿用登录的 Bearer token（该服务未带 token 返回
 *      `{"code":401,"msg":"未授权"}`，HTTP 状态仍是 200，要按业务码判断）；
 *   ③ 响应信封是 `{code:200, data:{rows:[...], total}}`，失败时业务文案在 `msg`
 *      （不是旧接口的 `message`）；`code != 200` 或 `rows` 为空都按空结果处理。
 *
 * `:8090` 的 CORS 白名单只放行 `localhost:5173` / `127.0.0.1:5173`，局域网页面直连
 * 会在预检被 403 拦掉，因此 `DEVICE_BASE` 默认是同源反代 `/device-api`（见 api/config.ts）。
 *
 * 参考项目没有抓拍图接口，`alarm_records` 行内若带图片字段（base64 或图片 URL）
 * 会在解析时收进缓存，`fetchAlarmPicture` 直接从缓存返回；没有图时明确抛
 * 「没有可用的抓拍图」，由上层退回统一占位图标（不再调用旧的 :8085 接口）。
 */

/** 一条监控预警（已收敛字段，接口原始命名见 parseVideoAlarms） */
export interface VideoAlarm {
  /** 服务端主键 */
  id: string
  /**
   * 报警名称。
   *
   * 参考项目 `alarm_records` 的报警名可能是空串（或只给类型码），此时由上层用
   * 类型码查名兜底 —— 没有名称的行**不能**丢。
   */
  alertName: string
  /** 报警类型码（服务端枚举，见 utils/videoAlarm.ts 的 ALERT_TYPE_NAME） */
  alertType: number
  /** 抓拍时间，'YYYY-MM-DD HH:mm:ss' */
  captureTime: string
  /** 处理状态：0 待处理 / 1 已处理（服务端行为，取不到时按 0） */
  handleStatus: number
  /** 通道号（摄像头），用于「现场快照」定位是哪个点位 */
  channelNo: number
  /** 设备序列号（NVR / 分析盒） */
  deviceNo: string
  /** 行内自带的抓拍图（data URL 或图片 URL，取不到时为空） */
  picture?: string
}

/** 列表结果 */
export interface VideoAlarmPage {
  rows: VideoAlarm[]
  total: number
}

/** 参考项目请求体：`{"key":"alarm_records","params":{}}`（空 params 由服务端返回全量） */
const ALARM_RECORDS_BODY = JSON.stringify({ key: 'alarm_records', params: {} })

/** 大小写不敏感地取一个字段（服务端 Pascal / camel 混用都见过） */
function pick(obj: Record<string, unknown>, ...names: string[]): unknown {
  for (const n of names) {
    if (obj[n] !== undefined && obj[n] !== null) return obj[n]
    const lower = n[0].toLowerCase() + n.slice(1)
    if (obj[lower] !== undefined && obj[lower] !== null) return obj[lower]
  }
  return undefined
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v).trim()
}

/** 状态字段兼容数字与中文/英文文案：已处理类都归一成 1，其余 0 */
function statusNum(v: unknown): number {
  if (typeof v === 'string' && v.trim() && !/^-?\d+(\.\d+)?$/.test(v.trim())) {
    return /已处理|已完成|已整改|已关闭|已读|handled|done|true/i.test(v) ? 1 : 0
  }
  return num(v, 0)
}

/**
 * 行内图片字段归一成可直接塞进 `img.src` 的地址。
 *
 * 支持：`data:image/...`、`http(s)://...`、协议相对 `//...`、裸 base64（≥64 位）。
 * 其它形状（对象、空串、过短文本）一律视为没有图。
 */
function pictureUrlOf(v: unknown): string {
  const s = str(v)
  if (!s) return ''
  if (/^data:image\//i.test(s)) return s
  if (/^https?:\/\//i.test(s)) return s
  if (s.startsWith('//')) return `https:${s}`
  const b64 = s.replace(/\s+/g, '')
  if (b64.length >= 64 && /^[A-Za-z0-9+/=]+$/.test(b64)) return `data:image/jpeg;base64,${b64}`
  return ''
}

/* ---------------- 行内图片缓存 ---------------- */

/**
 * 抓拍图内存缓存（只留最近 6 张）。
 *
 * `PIC_SEED` 存行内自带的图片（解析列表时写入），`PIC_CACHE` 存已取过的图，
 * 避免同一张 base64 反复搬运。登出 / 会话失效时由 auth store 调
 * `clearPictureCache()` 一并清空，避免下一个人看到上一个人的现场照片。
 */
const PIC_CACHE = new Map<string, string>()
const PIC_SEED = new Map<string, string>()
const PIC_CACHE_MAX = 6

export function clearPictureCache(): void {
  PIC_CACHE.clear()
  PIC_SEED.clear()
}

function cachePut(id: string, url: string): void {
  PIC_CACHE.delete(id)
  PIC_CACHE.set(id, url)
  while (PIC_CACHE.size > PIC_CACHE_MAX) {
    const oldest = PIC_CACHE.keys().next().value
    if (oldest === undefined) break
    PIC_CACHE.delete(oldest)
  }
}

function seedPut(id: string, url: string): void {
  PIC_SEED.delete(id)
  PIC_SEED.set(id, url)
  // 行内图片也限长，避免整页列表每行一张 1MB base64 把内存吃满
  while (PIC_SEED.size > 200) {
    const oldest = PIC_SEED.keys().next().value
    if (oldest === undefined) break
    PIC_SEED.delete(oldest)
  }
}

/**
 * 从信封里把列表挖出来。
 *
 * 参考项目 `ExtractLatestRow` 的契约是 `data.rows`；同时兼容 `data.list` /
 * `data.records` / `data` 直接是数组（旧形状与单测桩数据），只按 Id 判有效 ——
 * 没有 Id 点不进详情；但没有名称**不能**丢（名称可由 alertType 还原）。
 */
export function parseVideoAlarms(payload: unknown): VideoAlarmPage {
  const env = (payload ?? {}) as Record<string, unknown>
  const data = (env.data ?? env) as unknown

  let list: unknown = data
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const d = data as Record<string, unknown>
    list = d.rows ?? d.list ?? d.records ?? []
  }
  const arr = Array.isArray(list) ? list : []

  const rows: VideoAlarm[] = []
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>

    const id = str(
      pick(r, 'Id', 'id', 'alarmId', 'alarm_id', 'recordId', 'record_id', 'warningId', 'warning_id', 'eventId', 'event_id'),
    )
    if (!id) continue

    let alertName = str(
      pick(
        r,
        'AlertName', 'alertName', 'alarmName', 'alarm_name', 'alarmTypeName', 'alarm_type_name',
        'warningName', 'warning_name', 'eventName', 'event_name', 'title', 'name', 'typeName', 'type_name',
        'content', 'message',
      ),
    )

    const rawType = pick(r, 'AlertType', 'alertType', 'alarmType', 'alarm_type', 'warningType', 'warning_type', 'eventType', 'event_type', 'type', 'level')
    const alertType = num(rawType, 0)
    // 类型字段是中文名（如「未戴安全帽」）而不是数字时，挪进 alertName 参与识别
    if (!alertName && typeof rawType === 'string' && rawType.trim() && !Number.isFinite(Number(rawType))) {
      alertName = rawType.trim()
    }

    const captureTime = str(
      pick(
        r,
        'CaptureTime', 'captureTime', 'capture_time', 'createTime', 'create_time',
        'createdTime', 'created_time', 'createdAt', 'created_at', 'alarmTime', 'alarm_time',
        'warningTime', 'warning_time', 'happenTime', 'happen_time', 'eventTime', 'event_time',
        'triggerTime', 'trigger_time', 'time',
      ),
    )

    const handleStatus = statusNum(
      pick(r, 'HandleStatus', 'handleStatus', 'handle_status', 'dealStatus', 'deal_status', 'handleState', 'handle_state', 'status'),
    )

    const channelNo = num(
      pick(r, 'ChannelNo', 'channelNo', 'channel_no', 'channel', 'cameraNo', 'camera_no', 'channelId', 'channel_id'),
    )

    const deviceNo = str(
      pick(r, 'DeviceNo', 'deviceNo', 'device_no', 'deviceSn', 'device_sn', 'deviceId', 'device_id', 'sn', 'snCode'),
    )

    const picture = pictureUrlOf(
      pick(
        r,
        'pictureData', 'picture_data', 'pictureUrl', 'picture_url', 'picture', 'picUrl', 'pic_url', 'pic',
        'imageUrl', 'image_url', 'image', 'img', 'snapshotUrl', 'snapshot_url', 'snapshot',
        'photoUrl', 'photo_url', 'photo', 'capPicUrl', 'capPic', 'alarmPicUrl', 'alarmPic',
      ),
    )
    if (picture) seedPut(id, picture)

    rows.push({
      id,
      alertName,
      alertType,
      captureTime,
      handleStatus,
      channelNo,
      deviceNo,
      ...(picture ? { picture } : {}),
    })
  }

  const totalRaw = data && typeof data === 'object' && !Array.isArray(data)
    ? num((data as Record<string, unknown>).total, rows.length)
    : rows.length

  return { rows, total: totalRaw || rows.length }
}

/**
 * 参考项目 `HttpService.LoadDataByPost`：POST JSON，15s 超时（由调用方 signal 控制）；
 * 业务码非 200 时服务端文案在 `msg`。401 可能出现在 HTTP 头，也可能出现在 HTTP 200
 * 的业务码里（`{"code":401,"msg":"未授权"}`），两种都要同步到会话层。
 */
async function postAlarmRecords(token: string, signal?: AbortSignal): Promise<unknown> {
  const url = `${DEVICE_BASE}/api/device/query-exec?id=${encodeURIComponent(ALARM_DEVICE_ID)}`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: ALARM_RECORDS_BODY,
      signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw new ApiError(0, '请求已取消')
    throw new ApiError(0, '监控预警服务不可达')
  }

  let text = ''
  try {
    text = await res.text()
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw new ApiError(0, '请求已取消')
    throw new ApiError(0, '监控预警服务不可达')
  }

  let body: unknown
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    throw new ApiError(res.status || 0, `监控预警服务返回异常（HTTP ${res.status}）`)
  }

  const obj = (body ?? {}) as Record<string, unknown>
  const code = num(obj.code, res.ok ? 200 : res.status)
  if (res.status === 401 || code === 401) {
    notifyUnauthorized()
    throw new ApiError(401, '登录已过期，请重新登录')
  }
  if (!res.ok || code !== 200) {
    const msg = str(obj.msg) || str(obj.message) || `请求失败（HTTP ${res.status}）`
    throw new ApiError(code, msg)
  }
  return body
}

/**
 * 拉取监控预警记录（参考项目 `GetAlarmRecordsData`）。
 *
 * 请求参数保留 `page / pageSize / sceneCode` 只为兼容既有调用方签名：
 * 参考接口的请求体固定 `params: {}`（不分页、不传场景码），一次性返回全量 rows。
 */
export async function fetchVideoAlarms(
  token: string,
  opts: { page?: number; pageSize?: number; sceneCode?: string; signal?: AbortSignal } = {},
): Promise<VideoAlarmPage> {
  return parseVideoAlarms(await postAlarmRecords(token, opts.signal))
}

/**
 * 取一条预警的抓拍图。
 *
 * 参考项目没有独立的抓拍图接口：图片只可能来自 `alarm_records` 行内字段，
 * 解析列表时已写入 `PIC_SEED`。命中就返回（并移入近期内存缓存），否则明确
 * 抛「没有可用的抓拍图」—— 上层据此退回统一占位图标，不拼必然加载失败的 src。
 */
export async function fetchAlarmPicture(
  _token: string,
  id: string,
  _signal?: AbortSignal,
  _onProgress?: (ratio: number) => void,
): Promise<string> {
  const cached = PIC_CACHE.get(id) || PIC_SEED.get(id)
  if (cached) {
    cachePut(id, cached)
    _onProgress?.(1)
    return cached
  }
  throw new ApiError(0, '该报警没有可用的抓拍图')
}
