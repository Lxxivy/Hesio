<script setup>
import { computed, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import PanelBox from '@/components/PanelBox.vue'
import { items, feed, milestones, stageWindow } from '@/mock/data'

const tab = ref('todo')
const me = '陈晓豪'

/* 只统计与我有关的：我是负责人或协作者 */
const mine = computed(() =>
  items.filter((i) => i.projectId === 'hesio' && (i.owner === me || i.collaborators.includes(me))),
)

const lists = computed(() => ({
  todo: mine.value.filter((i) => i.status !== 'done'),
  confirm: mine.value.filter((i) => i.contributions.some((c) => !c.confirmed)),
  review: mine.value.filter((i) => i.status === 'review'),
  block: mine.value.filter((i) => i.blocked),
}))

const stats = computed(() => {
  const l = lists.value
  return [
    { key: 'todo', label: '待我推进', value: l.todo.length, note: `验收中 ${l.review.length} 件` },
    { key: 'confirm', label: '待我确认', value: l.confirm.length, note: '贡献记录' },
    { key: 'review', label: '待我验收', value: l.review.length, note: '等验收人给出结论' },
    { key: 'block', label: '我被阻塞', value: l.block.length, note: '等待他人补字段', alert: true },
  ]
})

const rows = computed(() => {
  const l = lists.value[tab.value] || []
  if (tab.value === 'confirm') {
    return l.map((i) => {
      const pending = i.contributions.filter((c) => !c.confirmed).length
      return { ...i, note: `${pending} 条贡献待确认` }
    })
  }
  return l
})

const tabs = computed(() => [
  { key: 'todo', label: '我的待办', count: lists.value.todo.length },
  { key: 'confirm', label: '待我确认', count: lists.value.confirm.length },
  { key: 'review', label: '待我验收', count: lists.value.review.length },
  { key: 'block', label: '被阻塞', count: lists.value.block.length },
])

const msProgress = computed(() => {
  const m = milestones[2]
  return Math.round(((stageWindow.today - 0) / m.day) * 100)
})

const today = '2026 年 11 月 18 日 · 周三'

function typeTone(t) {
  return t === '问题' ? 'is-issue' : t === '决策' ? 'is-dec' : ''
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <p class="kicker">{{ today }}</p>
        <h1 class="page-title">工作台</h1>
        <p class="page-sub">{{ lists.todo.length }} 件待你推进 · {{ lists.block.length }} 件阻塞</p>
      </div>
      <div class="page-actions">
        <button class="btn">
          <Icon name="filter" :size="14" />
          筛选
        </button>
        <button class="btn btn--primary">
          <Icon name="plus" :size="14" />
          新建事项
        </button>
      </div>
    </div>

    <!-- 四个数字：一块表面、四段，不是四张卡 -->
    <div class="metrics">
      <div v-for="s in stats" :key="s.key" class="metric" :class="{ 'is-alert': s.alert }">
        <span class="metric-k">{{ s.label }}</span>
        <span class="metric-v num">{{ s.value }}</span>
        <span class="metric-n">{{ s.note }}</span>
      </div>
    </div>

    <div class="cols">
      <PanelBox grow flush class="list-panel">
        <div class="list-head">
          <div class="tabs list-tabs">
            <button
              v-for="t in tabs"
              :key="t.key"
              class="tab"
              :class="{ 'is-active': tab === t.key }"
              @click="tab = t.key"
            >
              {{ t.label }}
              <i class="tab-count num">{{ t.count }}</i>
            </button>
          </div>
          <span class="list-sort">
            <Icon name="sort" :size="13" />
            截止时间
          </span>
        </div>

        <div class="rows scroll-y">
          <router-link
            v-for="it in rows"
            :key="it.id"
            :to="`/item/${it.id}`"
            class="wrow"
            :class="{ 'is-blocked': it.blocked }"
          >
            <span class="wrow-code num">{{ it.code }}</span>
            <div class="wrow-main">
              <div class="wrow-title">{{ it.title }}</div>
              <div class="wrow-meta">
                <span>{{ it.projectId === 'hesio' ? 'Hesio v1.0 内测' : '校园招聘 2026' }}</span>
                <span class="dot">·</span>
                <span>{{ it.stage }}</span>
                <span class="dot">·</span>
                <span class="num">截止 {{ it.due }}</span>
                <template v-if="it.blocked">
                  <span class="dot">·</span>
                  <span class="cl-block">已阻塞</span>
                </template>
                <template v-else-if="it.note">
                  <span class="dot">·</span>
                  <span>{{ it.note }}</span>
                </template>
              </div>
            </div>
            <div class="wrow-right">
              <span class="wrow-type" :class="typeTone(it.type)">{{ it.type }}</span>
              <div class="avatars">
                <PersonAvatar :name="it.owner" :size="22" />
                <PersonAvatar v-for="c in it.collaborators.slice(0, 2)" :key="c" :name="c" :size="22" />
              </div>
              <StatusPill :status="it.status" />
            </div>
          </router-link>

          <div v-if="!rows.length" class="empty">这个分组暂时没有需要你处理的事项</div>
        </div>
      </PanelBox>

      <div class="side">
        <PanelBox title="项目动态" note="近 24 小时">
          <template #action>
            <button class="mini-link">全部</button>
          </template>
          <ul class="feed">
            <li v-for="(f, i) in feed" :key="i">
              <PersonAvatar :name="f.by" :size="22" />
              <div class="feed-txt">
                <p><b>{{ f.by }}</b> {{ f.action }}</p>
                <span>{{ f.detail }}</span>
              </div>
            </li>
          </ul>
        </PanelBox>

        <PanelBox title="临近里程碑" :note="`第 ${stageWindow.today} / ${stageWindow.days} 天`">
          <div class="ms-top">
            <span class="ms-id num">M-03</span>
            <span class="ms-name">内测发布</span>
          </div>
          <div class="ms-date">
            <span class="num">11-30</span>
            <span class="dot">·</span>
            <span>剩余 12 天</span>
          </div>
          <div class="bar ms-bar"><i :style="{ width: msProgress + '%' }" /></div>
          <div class="ms-foot">
            <span class="num">4 / 6</span>
            <span>项前置已完成</span>
            <span class="ms-risk">1 项阻塞</span>
          </div>
          <div class="ms-list">
            <div v-for="m in milestones.slice(0, 2)" :key="m.id" class="ms-item">
              <i class="ms-dot" :class="{ 'is-done': m.reached }" />
              <span class="num">{{ m.id }}</span>
              <span>{{ m.name }}</span>
              <span class="muted-3">{{ m.reached ? '已达成' : '未开始' }}</span>
            </div>
          </div>
        </PanelBox>
      </div>
    </div>
  </div>
</template>

<style scoped>
.metrics {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 16px 20px;
  border-right: 1px solid var(--line);
}

.metric:last-child {
  border-right: 0;
}

.metric-k {
  font-size: 11.5px;
  color: var(--txt-3);
}

.metric-v {
  font-size: 22px;
  line-height: 1.3;
  color: var(--txt);
}

.metric-n {
  font-size: 11px;
  color: var(--txt-3);
}

.metric.is-alert .metric-v {
  color: var(--st-block-fg);
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 16px;
  flex: 1 1 auto;
  min-height: 0;
}

.list-panel {
  overflow: hidden;
}

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 20px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}

.list-tabs {
  border-bottom: 0;
  gap: 24px;
}

.list-tabs .tab {
  padding: 14px 0 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tab-count {
  font-style: normal;
  font-size: 11px;
  color: var(--txt-3);
}

.list-sort {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.rows {
  flex: 1 1 auto;
  min-height: 0;
}

.wrow {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--line);
  border-left: 2px solid transparent;
  transition: background var(--dur-fast) var(--ease);
}

.wrow:last-child {
  border-bottom: 0;
}

.wrow:hover {
  background: var(--bg-hover);
}

/* 唯一的响：被阻塞的那一行，行首一条发丝线 */
.wrow.is-blocked {
  border-left-color: var(--st-block-fg);
}

.wrow-code {
  width: 62px;
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--txt-3);
}

.wrow-main {
  flex: 1 1 auto;
  min-width: 0;
}

.wrow-title {
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wrow-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
  overflow: hidden;
}

.dot {
  color: var(--txt-3);
  opacity: 0.6;
}

.cl-block {
  color: var(--st-block-fg);
}

.wrow-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
}

.wrow-type {
  font-size: 11px;
  color: var(--txt-3);
}

.wrow-type.is-issue {
  color: var(--type-issue);
}

.wrow-type.is-dec {
  color: var(--type-dec);
}

.side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  overflow-y: auto;
}

.mini-link {
  font-size: 11.5px;
  color: var(--txt-3);
}

.mini-link:hover {
  color: var(--brand);
}

.feed {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.feed li {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.feed-txt p {
  font-size: 12.5px;
  line-height: 1.5;
}

.feed-txt b {
  font-weight: 500;
}

.feed-txt span {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.ms-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.ms-id {
  font-size: 12px;
  color: var(--txt-2);
}

.ms-name {
  font-size: 13px;
}

.ms-date {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--txt-2);
}

.ms-bar {
  margin-top: 12px;
}

.ms-bar > i {
  background: var(--txt-2);
}

.ms-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--txt-3);
}

.ms-risk {
  margin-left: auto;
  color: var(--st-block-fg);
}

.ms-list {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ms-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--txt-2);
}

.ms-item .muted-3 {
  margin-left: auto;
  font-size: 11px;
}

.ms-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1px solid var(--line-2);
  background: transparent;
}

.ms-dot.is-done {
  background: var(--st-done-fg);
  border-color: var(--st-done-fg);
}
</style>
