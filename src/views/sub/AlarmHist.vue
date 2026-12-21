<script setup lang="ts">
import { computed, onMounted } from 'vue'

import DayPickChips from '@/components/ui/DayPickChips.vue'
import InspectItem from '@/components/ui/InspectItem.vue'
import MonthCalendar from '@/components/ui/MonthCalendar.vue'
import Skel from '@/components/ui/Skel.vue'
import TouchChart from '@/components/ui/TouchChart.vue'
import { useAlarmStore } from '@/stores/alarm'
import { useAuthStore } from '@/stores/auth'
import { useSubpageStore } from '@/stores/subpage'
import { alarmTrendLive } from '@/utils/chart'
import { formatCamDate, inspCalMaxDay, startOfDay } from '@/utils/date'
import { useSlowLoading } from '@/utils/slowLoading'
import type { Alarm } from '@/types'

/**
 * 报警预警历史（2026-11 设计稿 gx2 版，原 app.js:2913-2965 renderAlarmHist）
 *
 * 今日 / 历史两页签：
 *   - 今日预警：今日预警数 + 近 7 日趋势 + 今日列表；
 *   - 历史预警：日期选择器（默认「昨天」）+ 可展开月历 + 所选日期的列表。
 *
 * 数据源是 `stores/alarm.ts` 的监控预警（`:8085` 视频报警）。
 * 计数与趋势同源：卡片上的「今日预警数」= 今日列表行数，折线 = 该份数据的近 7 日统计，
 * 所以不会出现「写 35 条、列表却有 41 行」。
 *
 * 首屏同步中（还没有结论、且一行都没有）时铺骨架，不提前写「暂无预警记录」。
 */
const alarm = useAlarmStore()
const auth = useAuthStore()
const subpage = useSubpageStore()

const props = defineProps<{
  /**
   * 垫底层（右滑返回时露出的只读副本）。
   *
   * 不带这个开关会有两个后果：① 未登录时的登录守卫会在这里再弹一次登录页
   * （垫底层是被动渲染的，不该有自己的导航行为）；② 双份实例各自跑挂载副作用。
   */
  decorative?: boolean
}>()

/**
 * 登录守卫（2026-11，支付宝式）：报警历史同样要求 Bearer。
 * 未登录进页面 → 直接去登录，登录成功后回到历史页。
 */
onMounted(() => {
  if (props.decorative) return
  if (!auth.isLoggedIn) {
    subpage.openLogin('登录后可查看报警预警历史', { kind: 'alarm-hist' })
    return
  }
  // 监控侧一般已由首页同步过；万一没有（登录后直接回到本页）补一次
  if (!alarm.hasLive && alarm.liveState !== 'loading') void alarm.syncFromVideo(auth.token)
})

const onHist = computed(() => alarm.histTab === 'hist')

/** 是否已有结论：有数据 / 成功（可能是 0 条）/ 失败都算，只有同步中不算 */
const alarmReady = computed(
  () => alarm.hasLive || alarm.liveState === 'ok' || alarm.liveState === 'error',
)

/** 今日列表 */
const todayList = computed(() => alarm.latest)

/** 历史列表：所选日期的监控预警 */
const histList = computed(() => alarm.dayRecords(alarm.histDate))

/**
 * 历史页的日期控件（2026-11-24 改造）。
 *
 * 单芯片模式：一颗「当天 + 日历图标」按钮（选中态蓝底白字）+ `MonthCalendar`，
 * 不再摆「今天 / 昨天」。
 */
const headLabel = computed(() => formatCamDate(alarm.histDate))

/** 近 7 日趋势，fillId 错开同 InspectList / 首页 */
const trendModel = computed(() => alarmTrendLive(alarm.trend, 'alarmHistFill'))
const hasTrend = computed(() => alarm.trend.some((p) => p.value > 0))

/** 今日空态文案：未登录 / 失败 / 今日确实没有（同步中走骨架） */
const todayEmptyText = computed(() => {
  if (!auth.isLoggedIn) return '登录后查看现场实时报警'
  if (alarm.liveState === 'error') return alarm.liveError || '报警同步失败'
  return '今日暂无预警记录'
})

/**
 * 首屏同步中（还没有结论、且一行都没有）。
 *
 * 未登录时是 `idle`：那是「没资格看」而不是「正在加载」，
 * 必须走空态文案 + 去登录，不能一直铺灰条。
 */
const syncing = computed(() => {
  if (!auth.isLoggedIn) return false
  return !todayList.value.length && !alarmReady.value
})

/** 慢请求才显示骨架 */
const showSkel = useSlowLoading(() => syncing.value)

/** 历史窗格的同步态：按需回补时 `liveState` 也会置成 loading，不能提前下结论 */
const histSyncing = computed(() => auth.isLoggedIn && alarm.liveState === 'loading')
const showHistSkel = useSlowLoading(() => histSyncing.value)

function onTab(tab: 'today' | 'hist'): void {
  subpage.openAlarmHist(tab)
}

function onCalToggle(): void {
  if (alarm.histCalOpen) {
    alarm.histCalOpen = false
    return
  }
  // 原 showAlarmHistCal()（app.js:2872-2879）—— 展开时对齐月份
  alarm.histCalMonth = startOfDay(new Date(alarm.histDate.getFullYear(), alarm.histDate.getMonth(), 1))
  alarm.histCalOpen = true
}

function onCalSelect(d: Date): void {
  alarm.histDate = startOfDay(d)
  alarm.histCalOpen = false
  // 早于已加载范围时按需回补真实历史（最多 8 页 × 200）
  void alarm.ensureDate(auth.token, d)
}

/** 点开一行：进报警详情，返回目标都是本页 */
function onRowOpen(a: Alarm): void {
  subpage.openAlarmDetail(a.id, { kind: 'alarm-hist' })
}

function goLogin(): void {
  subpage.openLogin('登录后查看现场实时报警', { kind: 'alarm-hist' })
}
</script>

<template>
  <div class="insp-page alarm-hist-page">
    <div class="insp-tabs">
      <button class="insp-tab" :class="{ on: !onHist }" type="button" @click="onTab('today')">今日预警</button>
      <button class="insp-tab" :class="{ on: onHist }" type="button" @click="onTab('hist')">历史预警</button>
    </div>

    <div class="insp-pane" :class="{ hide: onHist }">
      <div class="home-stats alarm-row">
        <div class="home-stat alert">
          <b v-if="!syncing">{{ todayList.length }}</b>
          <Skel v-else w="54px" h="31px" r="var(--r-6)" />
          <span>今日预警数</span>
        </div>
        <div class="home-chart-card alarm-mini">
          <span class="alarm-mini-lab">近7日预警趋势</span>
          <TouchChart v-if="hasTrend" :model="trendModel" />
          <Skel v-else-if="syncing" class="skel-mt" w="100%" h="48px" r="var(--r-6)" />
          <div v-else class="chart-empty">近 7 日暂无报警</div>
        </div>
      </div>
      <div v-if="todayList.length" class="insp-list">
        <InspectItem
          v-for="a in todayList"
          :key="a.id"
          :alarm="a"
          use-title
          @open="onRowOpen(a)"
        />
      </div>
      <!-- 同步中：结构同 .insp-item（48px 图 + 两行文字），报警到手后原位回填 -->
      <div v-else-if="syncing" class="insp-list skel-fade" :class="{ 'is-on': showSkel }" aria-hidden="true">
        <div v-for="i in 4" :key="i" class="insp-item is-skel">
          <Skel w="48px" h="48px" r="var(--r-8)" />
          <div class="insp-meta">
            <Skel w="52%" h="14px" />
            <Skel class="skel-mt" w="78%" h="11px" />
          </div>
        </div>
      </div>
      <div v-else class="insp-empty">
        <span>{{ todayEmptyText }}</span>
        <button v-if="!auth.isLoggedIn" class="data-empty-btn" type="button" @click="goLogin">去登录</button>
      </div>
    </div>

    <div class="insp-pane insp-hist" :class="{ hide: !onHist }">
      <div class="insp-hist-hd">
        <div>
          <strong>{{ headLabel }}</strong>
          <span>{{ histSyncing ? '…' : `${histList.length}条` }}</span>
        </div>
        <!-- 日期控件（单芯片） -->
        <DayPickChips
          single
          :selected="alarm.histDate"
          open-attr-name="data-alarm-cal-open"
          @open="onCalToggle"
        />
      </div>

      <MonthCalendar
        v-model:month="alarm.histCalMonth"
        :selected="alarm.histDate"
        :max-day="inspCalMaxDay()"
        :hidden="!alarm.histCalOpen"
        @select="onCalSelect"
      />

      <div v-if="histList.length" class="insp-list">
        <InspectItem
          v-for="a in histList"
          :key="a.id"
          :alarm="a"
          use-title
          @open="onRowOpen(a)"
        />
      </div>
      <!-- 按需回补中：结构同列表项，数据到了原位回填，不提前下「暂无」的结论 -->
      <div v-else-if="histSyncing" class="insp-list skel-fade" :class="{ 'is-on': showHistSkel }" aria-hidden="true">
        <div v-for="i in 4" :key="i" class="insp-item is-skel">
          <Skel w="48px" h="48px" r="var(--r-8)" />
          <div class="insp-meta">
            <Skel w="52%" h="14px" />
            <Skel class="skel-mt" w="78%" h="11px" />
          </div>
        </div>
      </div>
      <div v-else class="insp-empty">该日暂无预警记录</div>
    </div>
  </div>
</template>
