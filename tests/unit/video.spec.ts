/**
 * 监控预警（参考项目 ShiChuan_v1.0 `PersonService.GetAlarmRecordsData` 实现）+
 * 报警 store 换源。
 *
 * 契约（2026-12-21 按参考项目反编译 + 线上实测校准）：
 *   POST /device-api/api/device/query-exec?id=xyc-yz（同源反代 → :8090）
 *   Body `{"key":"alarm_records","params":{}}`
 *   响应 `{code:200, data:{rows:[...], total}}`，失败文案在 `msg`；
 *   HTTP 200 也可能是业务 401（`{"code":401,"msg":"未授权"}`）。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearPictureCache, fetchAlarmPicture, fetchVideoAlarms, parseVideoAlarms } from '@/api/video'
import { camTagOf, placeOf } from '@/utils/videoAlarm'
import { useAlarmStore } from '@/stores/alarm'
import { alarmTone } from '@/utils/alarmTone'
import { normalizeTime, relTime, remoteIdOf, toAlarms } from '@/utils/videoAlarm'

/** video.ts 走 text() 而不是 json()，mock 也要对上 */
function body(body: unknown, status = 200): Response {
  return { ok: status < 300, status, text: async () => JSON.stringify(body) } as unknown as Response
}

/** 一段足够长、以 JPEG 魔数开头的 base64（代码里有 64 字符的下限防呆） */
const B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUf' +
  'GhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgo' +
  'KCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAA' +
  'AAAAAAAK/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/' +
  'AKAAAAM/AP/Z'

const ROW = {
  Id: 1024,
  CaptureTime: '2026-11-11 08:12:30',
  AlertName: '未戴安全帽',
  AlertType: 3,
  HandleStatus: 0,
  ChannelNo: 7,
}

describe('parseVideoAlarms', () => {
  it('参考项目信封：列表在 data.rows（data.list 旧形状也兼容）', () => {
    const p = parseVideoAlarms({ code: 200, data: { rows: [ROW], total: 37 } })
    expect(p.total).toBe(37)
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]).toEqual({
      id: '1024',
      alertName: '未戴安全帽',
      alertType: 3,
      captureTime: '2026-11-11 08:12:30',
      handleStatus: 0,
      channelNo: 7,
      deviceNo: '',
    })
    expect(parseVideoAlarms({ code: 200, data: { list: [ROW], total: 1 } }).rows).toHaveLength(1)
  })

  it('data 直接是数组也认', () => {
    expect(parseVideoAlarms({ data: [ROW] }).rows).toHaveLength(1)
    expect(parseVideoAlarms([ROW]).rows).toHaveLength(1)
  })

  it('缺 Id 的行丢掉（点不进详情），但空报警名必须保留', () => {
    const p = parseVideoAlarms({
      data: { rows: [{ ...ROW, Id: undefined }, { ...ROW, AlertName: '' }, ROW] },
    })
    // alertName 常为空串，名字由 alertType 还原 —— 「没名就丢」会丢掉整页
    expect(p.rows).toHaveLength(2)
    expect(p.rows[0].alertName).toBe('')
  })

  it('接口返回异常形状时给空结果，不抛错', () => {
    expect(parseVideoAlarms(null).rows).toEqual([])
    expect(parseVideoAlarms({ code: 200, data: null }).rows).toEqual([])
    expect(parseVideoAlarms({ code: 200, data: 'boom' }).rows).toEqual([])
  })

  it('total 缺省时按本页条数', () => {
    expect(parseVideoAlarms({ data: { rows: [ROW, ROW] } }).total).toBe(2)
  })

  it('snake_case / 中文类型 / 中文状态 / 行内图片都能收敛', () => {
    const raw = {
      alarm_id: 85994,
      device_no: '06d0680610086',
      channel_no: '3',
      alarm_type: '未戴安全帽',
      alarm_name: '',
      alarm_time: '2026-11-11 08:37:00',
      handle_status: '已处理',
      picture_data: B64,
    }
    const p = parseVideoAlarms({ code: 200, data: { rows: [raw], total: 1 } })
    expect(p.rows[0]).toEqual({
      id: '85994',
      alertName: '未戴安全帽',
      alertType: 0,
      captureTime: '2026-11-11 08:37:00',
      handleStatus: 1,
      channelNo: 3,
      deviceNo: '06d0680610086',
      picture: `data:image/jpeg;base64,${B64}`,
    })
  })

  it('绝对地址的图片原样保留，相对地址/对象不产生破图', () => {
    const p = parseVideoAlarms({
      data: {
        rows: [
          { id: 1, alertName: 'A', captureTime: '2026-11-11 08:00:00', imageUrl: 'https://x.test/a.jpg' },
          { id: 2, alertName: 'B', captureTime: '2026-11-11 08:00:00', image: { url: 'x' } },
        ],
      },
    })
    expect(p.rows[0].picture).toBe('https://x.test/a.jpg')
    expect(p.rows[1].picture).toBeUndefined()
  })

  it('旧 8085 原始行（camelCase + 字符串数字 + 空名）仍能收敛', () => {
    const raw = {
      type: 'alert',
      id: 85994,
      deviceNo: '06d0680610086',
      channelNo: '3',
      boxNo: '1',
      alertType: '12',
      alertName: '',
      captureTime: '2026-11-11 08:37:00',
      sceneCode: 'P000000076',
      plateNo: '',
      createTime: '2026-11-11T08:37:00.849494473+08:00',
      timestamp: 1794357420,
      extInfo: {},
      handleStatus: 0,
    }
    const p = parseVideoAlarms({ code: 200, message: 'success', data: { list: [raw], total: 1807 } })
    expect(p.total).toBe(1807)
    expect(p.rows[0]).toEqual({
      id: '85994',
      alertName: '',
      alertType: 12,
      captureTime: '2026-11-11 08:37:00',
      handleStatus: 0,
      channelNo: 3,
      deviceNo: '06d0680610086',
    })
  })
})

describe('normalizeTime', () => {
  it('标准格式原样归一（补秒）', () => {
    expect(normalizeTime('2026-11-11 08:12:30')).toBe('2026-11-11 08:12:30')
    expect(normalizeTime('2026-11-11 08:12')).toBe('2026-11-11 08:12:00')
  })

  it('ISO 带 T 与时区也认', () => {
    expect(normalizeTime('2026-11-11T08:12:30+08:00')).toBe('2026-11-11 08:12:30')
  })

  it('解析不出来给空串（调用方据此丢弃，不能编一个时间）', () => {
    expect(normalizeTime('')).toBe('')
    expect(normalizeTime('刚刚')).toBe('')
    expect(normalizeTime('2026/11/11 08:12')).toBe('')
  })
})

describe('relTime', () => {
  const now = new Date(2026, 10, 11, 10, 0)

  it('一分钟内算「刚刚」', () => {
    expect(relTime('2026-11-11 09:59:40', now)).toBe('刚刚')
  })

  it('一小时内按分钟', () => {
    expect(relTime('2026-11-11 09:24:00', now)).toBe('36分钟前')
  })

  it('同日更早按「今天 HH:mm」，跨日按昨天 / MM/DD', () => {
    expect(relTime('2026-11-11 07:05:00', now)).toBe('今天 07:05')
    expect(relTime('2026-11-10 21:30:00', now)).toBe('昨天 21:30')
    expect(relTime('2026-11-08 16:40:00', now)).toBe('11/08 16:40')
  })
})

describe('toAlarms', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 10, 11, 10, 0))
  })
  afterEach(() => vi.useRealTimers())

  const mk = (id: number, name: string, time: string) => ({
    id: String(id),
    alertName: name,
    alertType: 1,
    captureTime: time,
    handleStatus: 0,
    channelNo: 3,
    deviceNo: '06d0680610086',
  })

  it('按时间倒序，并区分今日 / 历史', () => {
    const rows = toAlarms([
      mk(1, '未戴安全帽', '2026-11-09 09:00:00'),
      mk(2, '道路垃圾', '2026-11-11 09:30:00'),
      mk(3, '电缆拖地', '2026-11-11 08:00:00'),
    ])
    expect(rows.map((r) => r.at)).toEqual([
      '2026-11-11 09:30:00',
      '2026-11-11 08:00:00',
      '2026-11-09 09:00:00',
    ])
    expect(rows.map((r) => r.day)).toEqual(['today', 'today', 'hist'])
  })

  it('报警名进 type（详情页标题要用原话），分类名进 title', () => {
    const [a] = toAlarms([mk(1, '裸土未覆盖', '2026-11-11 09:00:00')])
    expect(a.type).toBe('裸土未覆盖')
    expect(a.title).toBe('扬尘报警')
    expect(a.src).toBe('cam')
  })

  it('alertName 为空串时用 alertType 还原（现场最常见的形状）', () => {
    const [a] = toAlarms([
      { ...mk(1, '', '2026-11-11 08:37:00'), alertType: 12, channelNo: 3 },
    ])
    expect(a.type).toBe('反光衣检测')
    // 反光衣 → 防护类标题
    expect(a.title).toBe('防护报警')
    // 通道 3 有点位名（安全讲台），副标题用点位名而不是「3号通道」
    expect(a.desc).toBe('反光衣检测 · 安全讲台抓拍')
  })

  /*
   * 报警地点（2026-11 字段收口）：服务端只给通道号，点位名来自 CAM_PLACE。
   * 有映射时列表副标题与详情页都用点位名，没有映射不能编 —— 退到通道号。
   */
  it('通道 2 的报警地点是「材料堆场」，副标题同步换成点位名', () => {
    const [a] = toAlarms([{ ...mk(1, '', '2026-11-11 08:37:00'), alertType: 11, channelNo: 2 }])
    expect(a.place).toBe('材料堆场')
    expect(a.desc).toBe('安全帽检测 · 材料堆场抓拍')
    expect(placeOf(a)).toBe('材料堆场')
    expect(camTagOf(a)).toBe('CAM-2#材料堆场')
  })

  it('没有点位映射的通道：地点退到「N号通道」，角标只写 CAM-N', () => {
    const [a] = toAlarms([{ ...mk(1, '', '2026-11-11 08:37:00'), alertType: 11, channelNo: 9 }])
    expect(a.place).toBe('')
    expect(placeOf(a)).toBe('9号通道')
    expect(camTagOf(a)).toBe('CAM-9')
  })

  it('完全没有通道号时地点给「—」，角标给中性文案', () => {
    expect(placeOf({})).toBe('—')
    expect(camTagOf({})).toBe('现场摄像头')
  })

  it('名与类型码都取不到时给中性名，不丢行也不留空', () => {
    const rows = toAlarms([{ ...mk(1, '', '2026-11-11 09:00:00'), alertType: 9999 }])
    expect(rows).toHaveLength(1)
    expect(rows[0].type).toBe('AI 识别报警')
    expect(rows[0].title).toBe('防护报警')
  })

  it('多个常见类型码都能还原成可读名称', () => {
    const cases: [number, string][] = [
      [11, '安全帽检测'],
      [18, '车辆拥堵检测'],
      [30, '摔倒检测'],
      [56, '区域入侵检测'],
      [75, '工服检测'],
    ]
    for (const [code, name] of cases) {
      const [a] = toAlarms([{ ...mk(1, '', '2026-11-11 09:00:00'), alertType: code }])
      expect(a.type).toBe(name)
    }
  })

  it('按关键词归到四类标题，归不进去的按防护类', () => {
    const titles = toAlarms([
      mk(1, '道路垃圾', '2026-11-11 09:00:00'),
      mk(2, '电缆拖地', '2026-11-11 09:00:00'),
      mk(3, '临边防护缺失', '2026-11-11 09:00:00'),
      mk(4, '渣土未覆盖', '2026-11-11 09:00:00'),
      mk(5, '火星识别', '2026-11-11 09:00:00'),
    ]).map((a) => a.title)
    expect(titles).toEqual([
      '环境报警',
      '用电报警',
      '防护报警',
      '扬尘报警',
      '防护报警',
    ])
  })

  it('没有坐标就不给 pin/flat（不撒假点）', () => {
    const [a] = toAlarms([mk(1, '未戴安全帽', '2026-11-11 09:00:00')])
    expect(a.pin).toBeUndefined()
    expect(a.flat).toBeUndefined()
    expect(a.geo).toBe('')
  })

  it('时间解析不出来的记录被丢弃', () => {
    expect(toAlarms([{ ...mk(1, '未戴安全帽', ''), captureTime: '' }])).toEqual([])
  })

  it('本地 id 加 va- 前缀，截图时能还原服务端 Id', () => {
    const [a] = toAlarms([mk(1024, '未戴安全帽', '2026-11-11 09:00:00')])
    expect(a.id).toBe('va-1024')
    expect(remoteIdOf(a)).toBe('1024')
    // 演示数据的 id 不该被截断成乱码
    expect(remoteIdOf({ ...a, id: 'trash' })).toBe('')
  })
})

describe('fetchVideoAlarms / fetchAlarmPicture', () => {
  // 抓拍图缓存是模块级 Map，用例之间必须清，否则「行内图片缓存」会跨用例串味
  beforeEach(() => clearPictureCache())
  afterEach(() => vi.unstubAllGlobals())

  it('经同源反代 /device-api 打到 query-exec?id=xyc-yz，POST alarm_records 并带 Bearer', async () => {
    const f = vi.fn(async () => body({ code: 200, data: { rows: [ROW], total: 1 } }))
    vi.stubGlobal('fetch', f)
    const page = await fetchVideoAlarms('tok-1')
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    // :8090 的 CORS 白名单只放行 localhost:5173，浏览器必须走同源反代
    expect(url).toBe('/device-api/api/device/query-exec?id=xyc-yz')
    expect(init.method).toBe('POST')
    const headers = init.headers as Record<string, string>
    expect(headers['Content-Type']).toBe('application/json')
    expect(headers.Authorization).toBe('Bearer tok-1')
    expect(JSON.parse(String(init.body))).toEqual({ key: 'alarm_records', params: {} })
    expect(page.rows).toHaveLength(1)
    expect(page.total).toBe(1)
  })

  it('成功但空 rows（参考接口当前常态）按空结果返回，不抛错', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => body({ code: 200, data: { rows: [], total: 0 } })))
    await expect(fetchVideoAlarms('t')).resolves.toEqual({ rows: [], total: 0 })
  })

  it('业务码不是 200 时抛错并带上服务端 msg 文案', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => body({ code: 500, msg: '查询执行失败: 查询配置不存在: alarm_records' })),
    )
    await expect(fetchVideoAlarms('t')).rejects.toThrow('查询配置不存在: alarm_records')
  })

  it('HTTP 200 但业务码 401（服务端未授权形状）也按登录过期处理', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => body({ code: 401, msg: '未授权' })))
    await expect(fetchVideoAlarms('t')).rejects.toMatchObject({ code: 401 })
  })

  it('连不上时给可读文案，而不是 undici 的 TypeError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    await expect(fetchVideoAlarms('t')).rejects.toThrow('监控预警服务不可达')
  })

  it('行内 base64 图片可直接取到（参考项目没有独立抓拍图接口）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => body({ code: 200, data: { rows: [{ ...ROW, pictureData: B64 }], total: 1 } })),
    )
    await fetchVideoAlarms('t')
    await expect(fetchAlarmPicture('t', '1024')).resolves.toBe(`data:image/jpeg;base64,${B64}`)
  })

  it('行内图片地址（http 绝对地址）原样返回', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        body({ code: 200, data: { rows: [{ ...ROW, imageUrl: 'https://x.test/a.jpg' }], total: 1 } }),
      ),
    )
    await fetchVideoAlarms('t')
    await expect(fetchAlarmPicture('t', '1024')).resolves.toBe('https://x.test/a.jpg')
  })

  it('没有行内图片时明确报错，不拼必然加载失败的 src', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => body({ code: 200, data: { rows: [ROW], total: 1 } })))
    await fetchVideoAlarms('t')
    await expect(fetchAlarmPicture('t', '1024')).rejects.toThrow('没有可用的抓拍图')
    await expect(fetchAlarmPicture('t', 'unknown')).rejects.toThrow('没有可用的抓拍图')
  })

  it('清空缓存后行内图片不再命中（登出不能留下上一个人的现场照片）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => body({ code: 200, data: { rows: [{ ...ROW, pictureData: B64 }], total: 1 } })),
    )
    await fetchVideoAlarms('t')
    await expect(fetchAlarmPicture('t', '1024')).resolves.toContain('data:image/jpeg')
    clearPictureCache()
    await expect(fetchAlarmPicture('t', '1024')).rejects.toThrow('没有可用的抓拍图')
  })
})

describe('alarm store 换源', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 10, 11, 10, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const listOf = (...names: string[]) =>
    body({
      code: 200,
      data: {
        rows: names.map((n, i) => ({ ...ROW, Id: i + 1, AlertName: n, CaptureTime: `2026-11-11 0${9 - i}:00:00` })),
        total: names.length,
      },
    })

  it('未登录直接返回，不打接口（必然 401，没必要浪费一趟）', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    const s = useAlarmStore()
    expect(await s.syncFromVideo('')).toBe(false)
    expect(f).not.toHaveBeenCalled()
    expect(s.hasLive).toBe(false)
  })

  it('拉到真数据后，今日预警数与轮播换成真数据', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => listOf('未戴安全帽', '道路垃圾')))
    const s = useAlarmStore()
    expect(await s.syncFromVideo('tok')).toBe(true)
    expect(s.hasLive).toBe(true)
    expect(s.latest).toHaveLength(2)
    expect(s.latest[0].type).toBe('未戴安全帽')
    // 详情页要能按 live 的 id 找到记录
    expect(s.byId('va-1')?.type).toBe('未戴安全帽')
    expect(s.liveError).toBe('')
  })

  it('失败时保持空数据并记录错误（不再退回演示数据）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const s = useAlarmStore()
    expect(await s.syncFromVideo('tok')).toBe(false)
    expect(s.hasLive).toBe(false)
    expect(s.latest).toHaveLength(0)
    expect(s.liveError).toBe('监控预警服务不可达')
    expect(s.liveState).toBe('error')
  })

  it('失败后 60s 内不再重试，force 可绕过', async () => {
    const f = vi.fn(async () => { throw new TypeError('fetch failed') })
    vi.stubGlobal('fetch', f)
    const s = useAlarmStore()
    // 参考接口一次性返回全量：一趟同步只打一个请求
    await s.syncFromVideo('tok')
    await s.syncFromVideo('tok')
    expect(f).toHaveBeenCalledTimes(1)

    await s.syncFromVideo('tok', true)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('接口成功但空列表：不覆盖已有真数据，状态标成 ok 而不是 error', async () => {
    const withRow = listOf('未戴安全帽')
    const empty = body({ code: 200, data: { rows: [], total: 0 } })
    const f = vi
      .fn()
      .mockResolvedValueOnce(withRow)
      .mockResolvedValueOnce(withRow)
      .mockResolvedValue(empty)
    vi.stubGlobal('fetch', f)
    const s = useAlarmStore()
    await s.syncFromVideo('tok')
    // 返回值是「同步后有没有数据」：空结果不清空已有数据，所以仍是 true
    expect(await s.syncFromVideo('tok', true)).toBe(true)
    expect(s.hasLive).toBe(true)
    expect(s.latest).toHaveLength(1)
    expect(s.liveState).toBe('ok')
  })

  it('退出登录清空真实报警，避免下一个人看到上一个人的现场', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => listOf('未戴安全帽')))
    const s = useAlarmStore()
    await s.syncFromVideo('tok')
    s.clearLive()
    expect(s.hasLive).toBe(false)
    expect(s.liveState).toBe('idle')
    // 清空就是真的空，不再退回演示数据
    expect(s.latest).toHaveLength(0)
    expect(s.pagesLoaded).toBe(0)
  })
})

/**
 * 真实报警名的风险分档（alarmTone）
 *
 * 原先只有演示数据那 4 个名字走精确匹配，接口下发的「反光衣检测」这类名字
 * 全部落到最低档蓝色 —— 管理员扫一眼分不出哪条该先处理。
 */
describe('alarmTone 覆盖真实报警名', () => {
  it('演示数据四个名字不变档（精确表优先）', () => {
    expect(alarmTone('安全网缺失')).toBe('guard')
    expect(alarmTone('电缆拖地')).toBe('power')
    expect(alarmTone('裸土未覆盖')).toBe('dust')
    expect(alarmTone('道路垃圾')).toBe('env')
  })

  it('人身防护 / 暴力 / 火灾 → guard', () => {
    for (const n of ['安全帽检测', '反光衣检测', '工服检测', '人员打架', '区域入侵检测', '摔倒检测', '烟火检测']) {
      expect(alarmTone(n)).toBe('guard')
    }
  })

  it('用电 / 消防设施 / 岗位失守 → power', () => {
    for (const n of ['消防车通道占用', '监控电缆破损', '离岗检测', '睡岗检测', '摄像头遮挡检测']) {
      expect(alarmTone(n)).toBe('power')
    }
  })

  it('环境扬尘 / 排污 → dust；统计与交通 → env', () => {
    expect(alarmTone('道路抛洒物检测')).toBe('dust')
    expect(alarmTone('排污口水质检测')).toBe('dust')
    expect(alarmTone('客流统计')).toBe('env')
    expect(alarmTone('车辆拥堵检测')).toBe('env')
  })

  it('真的不认识的，仍然按最低档，不误报成最高警报色', () => {
    expect(alarmTone('某种全新算法')).toBe('env')
    expect(alarmTone('')).toBe('env')
  })
})
