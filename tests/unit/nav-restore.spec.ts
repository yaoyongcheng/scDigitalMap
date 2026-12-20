import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearOverlay,
  clearRememberedTab,
  rememberOverlay,
  rememberTab,
  restoreTab,
  takeOverlay,
} from '@/utils/navRestore'

/**
 * 「上次停在哪一个一级页面」
 *
 * 钉住四件事：
 *   ① 记了就能读回来，且**读不消费**（同一次会话里再刷新还要用）；
 *   ② 坏记录（坏 JSON / 旧版本 / 非法 tab）一律当没记，绝不把用户带到不存在的页面；
 *   ③ 写入失败（隐私模式、配额满）不影响调用方；
 *   ④ 登出清理之后不再复原。
 */

const KEY = 'sc.nav.tab'

describe('一级页面的跨重载保持', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('没有记录时返回 null（按正常启动回首页）', () => {
    expect(restoreTab()).toBeNull()
  })

  it('记下哪个 tab 就读回哪个', () => {
    rememberTab('work')
    expect(restoreTab()).toBe('work')

    rememberTab('msg')
    expect(restoreTab()).toBe('msg')
  })

  it('读不消费：连着读两次都还在（刷新多次都该站在原地）', () => {
    rememberTab('mine')
    expect(restoreTab()).toBe('mine')
    expect(restoreTab()).toBe('mine')
    expect(sessionStorage.getItem(KEY)).not.toBeNull()
  })

  it('坏 JSON 当没记，且不抛', () => {
    sessionStorage.setItem(KEY, '{"v":1,"tab":')
    expect(() => restoreTab()).not.toThrow()
    expect(restoreTab()).toBeNull()
  })

  it('结构版本对不上：旧记录直接失效', () => {
    sessionStorage.setItem(KEY, JSON.stringify({ v: 0, tab: 'work' }))
    expect(restoreTab()).toBeNull()
  })

  it('不是合法 tab 的值一律不认（空串 / 未知页 / 数字）', () => {
    for (const bad of ['', 'device', 'HOME', 1, null]) {
      sessionStorage.setItem(KEY, JSON.stringify({ v: 1, tab: bad }))
      expect(restoreTab()).toBeNull()
    }
  })

  it('缺字段的旧记录不认', () => {
    sessionStorage.setItem(KEY, JSON.stringify({ v: 1 }))
    expect(restoreTab()).toBeNull()
    sessionStorage.setItem(KEY, JSON.stringify(null))
    expect(restoreTab()).toBeNull()
  })

  it('登出清理后不再复原', () => {
    rememberTab('work')
    clearRememberedTab()
    expect(restoreTab()).toBeNull()
    expect(() => clearRememberedTab()).not.toThrow()
  })

  it('存储写不进去（隐私模式 / 配额满）时静默放弃，不抛', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => rememberTab('work')).not.toThrow()
  })

  it('存储读不出来时返回 null，不抛', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    expect(() => restoreTab()).not.toThrow()
    expect(restoreTab()).toBeNull()
  })
})

/**
 * 覆盖层快照（监控层）：重载之后自动接回来
 *
 * 三条约束各钉一条，缺一条就会出事故：
 *   ① 读出即作废 —— 不能每次启动都自动起流；
 *   ② 超过 60 秒不认 —— 第二天打开应用不该突兀地进去；
 *   ③ 只自动恢复一次 —— 否则「重载 → 重开 → 又重载」会无限循环。
 */
describe('监控层的跨重载恢复', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T10:00:00+08:00'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('记下点位就能读回来（带点位 id）', () => {
    rememberOverlay('cam-2')
    expect(takeOverlay()).toEqual({ cam: 'cam-2' })
  })

  it('没有点位时记 null，恢复时交给调用方用默认点位', () => {
    rememberOverlay(null)
    expect(takeOverlay()).toEqual({ cam: null })
  })

  it('读出即作废：同一次启动流程里不会被读第二次', () => {
    rememberOverlay('cam-1')
    expect(takeOverlay()).not.toBeNull()
    // 第二次读拿不到 —— 不会因为别处又调了一次就再开一遍
    expect(takeOverlay()).toBeNull()
  })

  it('超过 60 秒不恢复（第二天打开不该自动起流）', () => {
    rememberOverlay('cam-1')
    vi.setSystemTime(new Date('2026-12-03T10:01:01+08:00'))
    expect(takeOverlay()).toBeNull()
  })

  it('只自动恢复一次：再重载一次就放弃，堵死「重载 → 重开 → 又重载」', () => {
    rememberOverlay('cam-1')
    expect(takeOverlay()).not.toBeNull()
    // 第一次恢复后应用又被系统回收，重走启动流程
    expect(takeOverlay()).toBeNull()
  })

  it('正常关闭监控后清掉快照，下次启动不会自动打开', () => {
    rememberOverlay('cam-1')
    clearOverlay()
    expect(takeOverlay()).toBeNull()
  })

  it('坏记录 / 旧版本一律当没有，不会把用户带进监控', () => {
    sessionStorage.setItem('sc.nav.overlay', '{oops')
    expect(takeOverlay()).toBeNull()

    sessionStorage.setItem(
      'sc.nav.overlay',
      JSON.stringify({ v: 0, cam: 'cam-1', ts: Date.now(), tries: 0 }),
    )
    expect(takeOverlay()).toBeNull()
  })
})
