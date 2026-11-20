<script setup>
import { computed, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { archivedProjects, auditLog } from '@/mock/data'

const range = ref('近 7 天')
const actor = ref('全部成员')
const kind = ref('全部操作')

const log = computed(() =>
  auditLog.filter((l) => actor.value === '全部成员' || l.actor === actor.value),
)

const stats = computed(() => {
  const actors = new Set(auditLog.map((l) => l.actor))
  const changes = auditLog.filter((l) => l.action.includes('计划变更')).length
  return [
    { n: auditLog.length, k: '操作记录' },
    { n: actors.size, k: '涉及成员' },
    { n: changes, k: '计划变更' },
    { n: 180, k: '日志保留（天）' },
  ]
})

const restored = ref('')
function restore(name) {
  restored.value = name
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <Icon name="lock" :size="13" />
          仅项目负责人与空间管理员可见
        </div>
        <h1 class="page-title">操作审计与项目归档</h1>
        <p class="page-sub">记录关键操作的时间、操作人与对象，用于追溯；项目归档后转为只读，历史内容仍可检索。</p>
      </div>
      <div class="page-actions">
        <button class="btn">
          <Icon name="download" :size="14" />
          导出 CSV
        </button>
        <button class="btn btn--primary">
          <Icon name="archive" :size="14" />
          归档当前项目
        </button>
      </div>
    </div>

    <div class="sum">
      <div v-for="(s, i) in stats" :key="s.k" class="sum-item">
        <span class="si-n num">{{ s.n }}</span>
        <span class="si-k">{{ s.k }}</span>
        <i v-if="i < stats.length - 1" class="sum-div" />
      </div>
    </div>

    <div class="filters">
      <button class="sel">
        <Icon name="calendar" :size="13" />
        {{ range }}
        <Icon name="chevronDown" :size="12" />
      </button>
      <button class="sel">
        <Icon name="users" :size="13" />
        {{ actor }}
        <Icon name="chevronDown" :size="12" />
      </button>
      <button class="sel">
        <Icon name="filter" :size="13" />
        {{ kind }}
        <Icon name="chevronDown" :size="12" />
      </button>
      <div class="f-search">
        <Icon name="search" :size="13" />
        <input class="f-input" placeholder="按对象编号或关键词筛选" />
      </div>
      <span class="f-note">共 {{ log.length }} 条 · 按时间倒序</span>
    </div>

    <div class="cols">
      <section class="panel table-panel">
        <div class="tr th">
          <span>时间</span>
          <span>操作人</span>
          <span>操作</span>
          <span>对象</span>
          <span>来源 IP</span>
        </div>
        <div class="tbody scroll-y">
          <div v-for="l in log" :key="l.at + l.target" class="tr">
            <span class="num td-at">{{ l.at }}</span>
            <span class="td-user">
              <PersonAvatar :name="l.actor" :size="20" />
              {{ l.actor }}
            </span>
            <span class="td-act" :class="{ 'is-key': l.action.includes('变更') || l.action.includes('归档') }">
              {{ l.action }}
            </span>
            <span class="td-target">{{ l.target }}</span>
            <span class="num td-ip">{{ l.ip }}</span>
          </div>
        </div>
      </section>

      <aside class="side">
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">已归档项目</h3>
            <span class="panel-note">{{ archivedProjects.length }}</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="p in archivedProjects" :key="p.name" class="arc">
              <div class="arc-top">
                <Icon name="archive" :size="14" class="arc-ico" />
                <span class="arc-name">{{ p.name }}</span>
                <StatusPill status="closed" label="只读" />
              </div>
              <div class="arc-meta">
                <span>负责人 {{ p.owner }}</span>
                <i class="sep" />
                <span>{{ p.items }} 个事项</span>
                <i class="sep" />
                <span class="num">归档于 {{ p.archivedAt }}</span>
              </div>
              <div class="arc-acts">
                <button class="btn btn--sm">查看</button>
                <button class="btn btn--sm btn--ghost" @click="restore(p.name)">申请恢复</button>
              </div>
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">归档规则</h3>
          </header>
          <div class="panel-body">
            <ul class="rules">
              <li>归档后项目转为只读：可查看、可搜索，不能新增或修改事项。</li>
              <li>进行中的事项必须先关闭或转移，才能归档。</li>
              <li>归档不会删除讨论、资料与审计日志，历史关系图保持可查。</li>
              <li>需要继续推进时，由负责人申请恢复，恢复后计划时间需重新核对。</li>
            </ul>
          </div>
        </section>

        <div v-if="restored" class="ok">
          <Icon name="check" :size="13" />
          已提交恢复申请：{{ restored }}
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.crumb-line {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 9px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.sum {
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 14px 22px;
  border-radius: var(--r-xl);
  border: 1px solid var(--line);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.sum-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  position: relative;
}

.si-n {
  font-size: 20px;
  letter-spacing: -0.3px;
}

.si-k {
  font-size: 11.5px;
  color: var(--txt-3);
}

.sum-div {
  position: absolute;
  right: -13px;
  top: -2px;
  width: 1px;
  height: 22px;
  background: var(--line);
}

.filters {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 0 0 auto;
}

.sel {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-card);
  font-size: 11.5px;
  color: var(--txt-2);
}

.sel:hover {
  border-color: var(--line-2);
  color: var(--txt);
}

.f-search {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 11px;
  width: 260px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
  color: var(--txt-3);
}

.f-input {
  flex: 1 1 auto;
  font-size: 11.5px;
  color: var(--txt);
}

.f-note {
  margin-left: auto;
  font-size: 11px;
  color: var(--txt-3);
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.table-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.tr {
  display: grid;
  grid-template-columns: 100px 118px 100px minmax(0, 1fr) 106px;
  align-items: center;
  gap: 12px;
  padding: 11px 18px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}

.th {
  background: var(--bg-sunken);
  font-size: 11px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.tbody {
  flex: 1 1 auto;
  min-height: 0;
}

.td-at {
  font-size: 11px;
  color: var(--txt-3);
}

.td-user {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.td-act {
  font-size: 11.5px;
  color: var(--txt-2);
}

.td-act.is-key {
  color: var(--st-doing-fg);
}

.td-target {
  font-size: 11.5px;
  color: var(--txt-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.td-ip {
  font-size: 10.5px;
  color: var(--txt-3);
}

.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.arc {
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
}

.arc:last-child {
  border-bottom: 0;
}

.arc-top {
  display: flex;
  align-items: center;
  gap: 8px;
}

.arc-ico {
  color: var(--txt-3);
}

.arc-name {
  flex: 1 1 auto;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.arc-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 8px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.arc-acts {
  display: flex;
  gap: 7px;
  margin-top: 11px;
}

.rules {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rules li {
  display: flex;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--txt-2);
}

.rules li::before {
  content: '';
  width: 4px;
  height: 4px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--txt-3);
  flex: 0 0 auto;
}

.ok {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 10px 14px;
  border-radius: var(--r-md);
  background: var(--st-done-bg);
  color: var(--st-done-fg);
  font-size: 11.5px;
}
</style>
