import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NavBar from '@/components/shell/NavBar.vue'
import { useAlarmStore } from '@/stores/alarm'
import { useAuthStore } from '@/stores/auth'
import { useMsgStore } from '@/stores/msg'
import { useShellStore } from '@/stores/shell'
import { useSubpageStore } from '@/stores/subpage'
import MsgPage from '@/views/MsgPage.vue'
import InspectList from '@/views/sub/InspectList.vue'
import { camAlarmFixtures } from '../fixtures/camAlarms'

/**
 * 消息页：监控预警分类卡
 *
 * 消息页是分类汇总而不是「一条报警一条消息」：
 *   · 只有一张「监控预警」卡（视频报警 `:8085`）；
 *   · 卡片报「今日待处理」：今日 `handleStatus !== 1` 的条数，底栏角标同源；
 *     状态只读，App 内不提供任何变更操作；
 *   · 条数取不到时写「—」，不写 0；
 *   · 点卡片进今日巡检预警列表。
 * （原「无人机预警」卡已随 keehang 审核中心工单整体下线。）
 */

function signIn(): void {
  const auth = useAuthStore()
  auth.token = 'test-token'
  auth.expiresAt = Date.now() + 3_600_000
}

/** `:8085` 的空信封（报警同步用 text() 解析，不是 json()） */
function emptyAlarms(): { ok: boolean; status: number; text: () => Promise<string> } {
  return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { list: [], total: 0 } }) }
}

/** 挂载前把监控预警摆成「已有一批」，避免 onMounted 又去打首屏 */
function seedAlarms(count = 3): void {
  const alarm = useAlarmStore()
  alarm.liveAlarms = camAlarmFixtures().slice(0, count)
  alarm.liveState = 'ok'
}

describe('消息页 · 监控预警分类卡', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn(async () => emptyAlarms()))
    // 这些用例只看「渲染口径」，不看同步过程：拦掉 onMounted 的首屏同步，
    // 免得它在断言之间把 liveState 改掉。同步本身由 alarm store 的 spec 覆盖。
    vi.spyOn(useAlarmStore(), 'syncFromVideo').mockResolvedValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('只有一张监控预警卡（不再一条报警一条消息）', async () => {
    seedAlarms(3)
    signIn()
    const w = mount(MsgPage)
    await nextTick()

    const cards = w.findAll('.msg-item')
    expect(cards).toHaveLength(1)
    expect(cards[0].attributes('data-kind')).toBe('monitor')
    expect(cards[0].find('h4').text()).toBe('监控预警')
    // 副标题说清数据来源
    expect(cards[0].find('p').text()).toContain('视频监控')
    w.unmount()
  })

  it('卡片报今日待处理；底栏角标同源', async () => {
    const feed = camAlarmFixtures().slice(0, 3)
    feed[1].handleStatus = 1 // 这条已完成
    const alarm = useAlarmStore()
    alarm.liveAlarms = feed
    alarm.liveState = 'ok'
    signIn()

    const msg = useMsgStore()
    expect(msg.monitorPending).toBe(2) // 3 条里 1 条已完成
    expect(msg.pendingTotal).toBe(2)
    expect(msg.categories).toHaveLength(1)
    expect(msg.categories[0].count).toBe(2)
    expect(msg.categories[0].hint).toBe('今日待处理')

    const w = mount(MsgPage)
    await nextTick()
    const cards = w.findAll('.msg-item')
    expect(cards[0].find('.msg-badge').text()).toBe('2')
    expect(cards[0].find('.msg-hint').text()).toBe('今日待处理')
    w.unmount()
  })

  it('最新时间来自最新一条报警', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 21, 10, 0, 0))
    const alarm = useAlarmStore()
    const feed = camAlarmFixtures().slice(0, 2)
    feed[0].at = '2026-12-21 10:00:00' // 刚刚
    alarm.liveAlarms = feed
    alarm.liveState = 'ok'

    const msg = useMsgStore()
    const cat = msg.categories[0]
    expect(cat.title).toBe('监控预警')
    expect(cat.known).toBe(true)
    expect(cat.time).toBe('刚刚')
  })

  it('条数还没拿到时写「—」，不写 0（0 是个结论）', async () => {
    const alarm = useAlarmStore()
    alarm.liveState = 'ok' // 拉过了但一条都没有
    alarm.liveAlarms = []

    const msg = useMsgStore()
    expect(msg.categories[0].known).toBe(true)

    // 未成功同步前：known 为 false，卡片右下写「—」
    alarm.liveState = 'idle'
    signIn()
    const w = mount(MsgPage)
    await nextTick()
    expect(w.find('.msg-item .msg-unknown').text()).toBe('—')
    expect(w.find('.msg-item .msg-badge').exists()).toBe(false)
    w.unmount()
  })

  it('没有数据时说「暂无预警消息」；有数据就不说', async () => {
    const alarm = useAlarmStore()
    alarm.liveState = 'ok'
    alarm.liveAlarms = []
    signIn()

    expect(useMsgStore().isEmpty).toBe(true)
    const empty = mount(MsgPage)
    await nextTick()
    expect(empty.find('.msg-empty-note').text()).toBe('暂无预警消息')
    expect(empty.findAll('.msg-item')).toHaveLength(1)
    empty.unmount()

    seedAlarms(1)
    expect(useMsgStore().isEmpty).toBe(false)
    const one = mount(MsgPage)
    await nextTick()
    expect(one.find('.msg-empty-note').exists()).toBe(false)
    one.unmount()
  })

  it('点「监控预警」进今日巡检预警列表', async () => {
    seedAlarms(2)
    signIn()
    const w = mount(MsgPage)
    const sub = useSubpageStore()

    await w.find('[data-kind="monitor"]').trigger('click')
    expect(sub.view).toEqual({ kind: 'inspect-list' })
    expect(useAlarmStore().inspTab).toBe('today')
    w.unmount()
  })

  it('未登录：只说一句 + 去登录，不发任何请求', async () => {
    const w = mount(MsgPage)

    expect(w.find('[data-empty="msg"]').text()).toContain('登录后可查看现场预警消息')
    expect(w.find('.msg-item').exists()).toBe(false)

    await w.find('.data-empty-btn').trigger('click')
    const sub = useSubpageStore()
    expect(sub.view).toEqual({ kind: 'login' })
    expect(sub.loginNotice).toContain('登录后可查看现场预警消息')
    expect(fetch).not.toHaveBeenCalled()
    w.unmount()
  })
})

describe('消息页 · 首屏骨架不提前下结论', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn(async () => emptyAlarms()))
    vi.spyOn(useAlarmStore(), 'syncFromVideo').mockResolvedValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('同步越过 280ms 灰条才淡入，数据到了立刻撤', async () => {
    vi.useFakeTimers()
    signIn()
    const alarm = useAlarmStore()
    alarm.liveState = 'loading'

    const w = mount(MsgPage)
    await nextTick()
    const skel = () => w.find('[data-skel="msg"]')
    // 灰条位先占着（避免先出内容再换成灰条），但前 280ms 是隐形的
    expect(skel().exists()).toBe(true)
    expect(skel().classes()).not.toContain('is-on')
    expect(w.find('.msg-empty-note').exists()).toBe(false)

    vi.advanceTimersByTime(279)
    await nextTick()
    expect(skel().classes()).not.toContain('is-on')

    vi.advanceTimersByTime(2)
    await nextTick()
    expect(skel().classes()).toContain('is-on')

    // 数据到了：撤灰条不等延迟
    alarm.liveState = 'ok'
    await nextTick()
    expect(skel().exists()).toBe(false)
    w.unmount()
  })
})

/**
 * 状态只读
 *
 * 「一键已读」整体下线，进详情也不再顺手置状态。这一组钉的是：
 *   ① 消息页顶栏没有任何动作按钮；
 *   ② 点开监控预警只进详情，一个 PATCH 都不发，待处理数不变；
 *   ③ 列表状态徽标只读 `handleStatus`（待处理 / 已完成）。
 */
describe('消息页 · 状态只读', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn(async () => emptyAlarms()))
    vi.spyOn(useAlarmStore(), 'syncFromVideo').mockResolvedValue(true)
    useShellStore().activeTab = 'msg'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('顶栏没有任何动作按钮（一键已读已下线）', () => {
    signIn()
    const alarm = useAlarmStore()
    alarm.liveAlarms = camAlarmFixtures().slice(0, 3)
    alarm.liveState = 'ok'

    const w = mount(NavBar)
    expect(w.find('[data-read-all]').exists()).toBe(false)
    expect(w.find('.nav-action').exists()).toBe(false)
    expect(w.findAll('button')).toHaveLength(0)
    w.unmount()
  })

  it('点开监控预警：只进详情，不发 PATCH、待处理数不变', async () => {
    signIn()
    const alarm = useAlarmStore()
    alarm.liveAlarms = camAlarmFixtures().slice(0, 3)
    alarm.liveState = 'ok'

    const w = mount(InspectList)
    const items = w.findAll('.insp-pane:not(.insp-hist) .insp-item')
    await items[0].trigger('click')
    await flushPromises()

    const asMock = fetch as unknown as ReturnType<typeof vi.fn>
    expect(asMock.mock.calls.filter((c) => String(c[1]?.method) === 'PATCH')).toHaveLength(0)
    expect(alarm.liveAlarms[0].handleStatus).not.toBe(1)
    expect(useSubpageStore().view.kind).toBe('alarm-detail')
    // 待处理是事实状态，不会因为「看过」减少
    expect(useMsgStore().monitorPending).toBe(3)
    w.unmount()
  })

  it('列表徽标：待处理 / 已完成 来自 handleStatus', () => {
    signIn()
    const feed = camAlarmFixtures().slice(0, 2)
    feed[1].handleStatus = 1
    const alarm = useAlarmStore()
    alarm.liveAlarms = feed
    alarm.liveState = 'ok'

    const w = mount(InspectList)
    const items = w.findAll('.insp-pane:not(.insp-hist) .insp-item')
    expect(items[0].find('.alarm-src-todo').text()).toBe('待处理')
    expect(items[1].find('.alarm-src-done').text()).toBe('已完成')
    w.unmount()
  })
})
