import { computed } from 'vue'
import { defineStore } from 'pinia'

import { useAlarmStore } from './alarm'

/**
 * 消息（监控预警汇总）
 *
 * 消息页的「监控预警」分类卡：`stores/alarm.ts` 的视频报警（`:8085`）。
 * （原「无人机预警」分类与 keehang 审核中心 AI 工单已整体下线。）
 *
 * ## 状态：只读
 *
 * 移动端**不提供任何状态变更操作**，状态照服务端原样展示：
 * `handleStatus`（0 待处理 / 1 已完成），缺省按待处理。
 *
 * ## 今日待处理
 *
 * 分类卡与底栏角标读同一个数字（{@link monitorPending}）。
 * 「待处理」是事实状态，不会因为「看过」而减少 —— 点进列表能处理，处理完
 * 由服务端把状态改成已完成，下次刷新数字跟着降。只算今日：历史预警是回看，
 * 不计入待办。
 */

/** 一类预警在消息页上的汇总 */
export interface MsgCategory {
  id: 'monitor'
  title: string
  desc: string
  /** 相对时间（「1分钟前」）；没有数据时是空串 */
  time: string
  /** 数字的含义，统一为「今日待处理」 */
  hint: string
  /** 右侧数字：今日待处理条数；0 表示不显示 */
  count: number
  /** 已知条数（未登录或还没加载时为 false，卡片写「—」而不是 0） */
  known: boolean
}

export const useMsgStore = defineStore('msg', () => {
  const alarm = useAlarmStore()

  /**
   * 监控预警「今日待处理」。
   *
   * 判据与服务端一致：`handleStatus === 1` 才算已完成，其余（0 / 缺省）都算待处理。
   * 取 `alarm.latest`（今日）而不是全部已加载报警 —— 历史不参与待办统计。
   */
  const monitorPending = computed(
    () => alarm.latest.filter((a) => a.handleStatus !== 1).length,
  )

  /** 底栏消息角标 = 监控预警今日待处理 */
  const pendingTotal = computed(() => monitorPending.value)

  /**
   * 监控预警的最新一条：优先今日，今日没有才退到已加载里最新的一条。
   *
   * 退到历史那条时时间会写成「昨天 21:41」，卡片上不会误读成今天 ——
   * 而空着更糟：一条报警都看不到时会以为这模块没数据。
   */
  const monitorLatest = computed(() => alarm.latest[0] ?? alarm.liveAlarms[0])

  /** 预警汇总卡片 */
  const categories = computed<MsgCategory[]>(() => {
    const latest = monitorLatest.value
    return [
      {
        id: 'monitor',
        title: '监控预警',
        desc: '视频监控 AI 智能识别风险',
        time: latest?.rel ?? '',
        hint: '今日待处理',
        count: monitorPending.value,
        // 首屏同步完成 / 失败都算「已知」：失败时列表页会写清楚原因
        known: alarm.hasLive || alarm.liveState === 'ok' || alarm.liveState === 'error',
      },
    ]
  })

  /** 是否一条预警都没有 —— 消息页据此给空态 */
  const isEmpty = computed(
    () => !alarm.liveAlarms.length && alarm.liveState !== 'loading',
  )

  return {
    categories,
    isEmpty,
    monitorPending,
    pendingTotal,
    monitorLatest,
  }
})
