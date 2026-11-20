<script setup>
import { computed, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { contributionRows } from '@/mock/data'

const state = ref(
  Object.fromEntries(
    contributionRows.flatMap((r) => r.members.map((m) => [`${r.item}-${m.by}`, m.state])),
  ),
)

const rows = computed(() =>
  contributionRows.map((r) => ({
    ...r,
    members: r.members.map((m) => ({ ...m, state: state.value[`${r.item}-${m.by}`] })),
  })),
)

const pending = computed(() => rows.value.flatMap((r) => r.members.filter((m) => m.state === 'pending')).length)
const disputed = computed(() => rows.value.flatMap((r) => r.members.filter((m) => m.state === 'disputed')).length)
const confirmed = computed(() => rows.value.flatMap((r) => r.members.filter((m) => m.state === 'confirmed')).length)

const selected = ref(new Set())
function toggle(key) {
  const s = new Set(selected.value)
  s.has(key) ? s.delete(key) : s.add(key)
  selected.value = s
}

function confirmOne(r, m) {
  state.value = { ...state.value, [`${r.item}-${m.by}`]: 'confirmed' }
}

function disputeOne(r, m) {
  state.value = { ...state.value, [`${r.item}-${m.by}`]: 'disputed' }
}

function confirmAll() {
  const next = { ...state.value }
  rows.value.forEach((r) => r.members.forEach((m) => {
    if (m.state === 'pending') next[`${r.item}-${m.by}`] = 'confirmed'
  }))
  state.value = next
}

const perPerson = [
  { name: '李思远', n: 7, pct: 100 },
  { name: '王梓涵', n: 6, pct: 86 },
  { name: '周迟', n: 5, pct: 71 },
  { name: '林夏', n: 4, pct: 57 },
  { name: '陈晓豪', n: 2, pct: 29 },
]
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <Icon name="check" :size="13" />
          复盘周期 11-16 → 11-22
        </div>
        <h1 class="page-title">贡献确认</h1>
        <p class="page-sub">贡献只记录系统里已有的协作事实（提交、评审、验收、讨论），成员确认后进入项目复盘。</p>
      </div>
      <div class="page-actions">
        <button class="btn">
          <Icon name="download" :size="14" />
          导出复盘
        </button>
        <button class="btn btn--primary" @click="confirmAll">
          <Icon name="check" :size="14" />
          全部确认
        </button>
      </div>
    </div>

    <div class="sum">
      <div class="sum-item">
        <span class="si-n num">{{ pending }}</span>
        <span class="si-k">待确认</span>
      </div>
      <i class="sum-div" />
      <div class="sum-item">
        <span class="si-n num">{{ confirmed }}</span>
        <span class="si-k">已确认</span>
      </div>
      <i class="sum-div" />
      <div class="sum-item">
        <span class="si-n num is-warn">{{ disputed }}</span>
        <span class="si-k">存在异议</span>
      </div>
      <i class="sum-div" />
      <div class="sum-item">
        <span class="si-n num">{{ rows.length }}</span>
        <span class="si-k">涉及事项</span>
      </div>
      <div class="sum-note">
        <Icon name="sparkle" :size="13" />
        贡献由系统按事实自动汇总，可确认或提出异议，但不能手工新增
      </div>
    </div>

    <div class="cols">
      <div class="list scroll-y">
        <section v-for="r in rows" :key="r.item" class="panel item-panel">
          <header class="ip-head">
            <div class="ip-left">
              <span class="ip-code num">{{ r.item }}</span>
              <h3 class="ip-title">{{ r.title }}</h3>
            </div>
            <StatusPill :status="r.members.every((m) => m.state === 'confirmed') ? 'done' : 'review'" :label="r.members.every((m) => m.state === 'confirmed') ? '已全部确认' : '待确认'" />
          </header>

          <div class="mem-list">
            <div v-for="m in r.members" :key="m.by" class="mem" :class="{ 'is-disputed': m.state === 'disputed' }">
              <button class="cbx" :class="{ 'is-on': selected.has(`${r.item}-${m.by}`) }" @click="toggle(`${r.item}-${m.by}`)">
                <Icon name="check" :size="11" />
              </button>
              <PersonAvatar :name="m.by" :size="30" />
              <div class="mem-main">
                <div class="mem-name">{{ m.by }}</div>
                <div class="mem-kind">
                  {{ m.kind }}
                  <i class="sep" />
                  {{ m.count }} 条事实记录
                </div>
                <div v-if="m.note" class="mem-note">
                  <Icon name="alert" :size="12" />
                  {{ m.note }}
                </div>
              </div>
              <div class="mem-right">
                <StatusPill
                  :status="m.state === 'confirmed' ? 'done' : m.state === 'disputed' ? 'block' : 'review'"
                  :label="m.state === 'confirmed' ? '已确认' : m.state === 'disputed' ? '有异议' : '待确认'"
                />
                <div v-if="m.state === 'pending'" class="mem-acts">
                  <button class="btn btn--sm" @click="confirmOne(r, m)">确认</button>
                  <button class="btn btn--sm btn--ghost" @click="disputeOne(r, m)">异议</button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- 右栏 -->
      <aside class="side">
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">按成员汇总</h3>
            <span class="panel-note">本周期</span>
          </header>
          <div class="panel-body">
            <div v-for="p in perPerson" :key="p.name" class="pp">
              <PersonAvatar :name="p.name" :size="22" />
              <span class="pp-name">{{ p.name }}</span>
              <div class="bar pp-bar"><i :style="{ width: p.pct + '%' }" /></div>
              <span class="pp-n num">{{ p.n }}</span>
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">复盘要点</h3>
          </header>
          <div class="panel-body">
            <ul class="points">
              <li><i />阻塞集中在「等待他人确认」，建议把响应时限写进协作规则。</li>
              <li><i />设计到开发的交接平均滞后 1.4 天，主要发生在验收条件未冻结时。</li>
              <li><i />贡献分布较均衡，无单人承担超过 30% 工作量的事项。</li>
            </ul>
          </div>
        </section>

        <section class="panel">
          <div class="panel-body side-acts">
            <button class="btn btn--primary">生成复盘报告</button>
            <button class="btn">归档本周期</button>
          </div>
        </section>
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
  gap: 22px;
  padding: 14px 20px;
  border-radius: var(--r-xl);
  border: 1px solid var(--line);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.sum-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.si-n {
  font-size: 20px;
  letter-spacing: -0.3px;
}

.si-n.is-warn {
  color: var(--st-block-fg);
}

.si-k {
  font-size: 11.5px;
  color: var(--txt-3);
}

.sum-div {
  width: 1px;
  height: 22px;
  background: var(--line);
}

.sum-note {
  display: flex;
  align-items: center;
  gap: 7px;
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

.list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding-right: 4px;
}

.item-panel {
  flex: 0 0 auto;
}

.ip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--line);
}

.ip-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ip-code {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.ip-title {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mem-list {
  display: flex;
  flex-direction: column;
}

.mem {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--line);
}

.mem:last-child {
  border-bottom: 0;
}

.mem.is-disputed {
  background: var(--warn-bg);
}

.cbx {
  display: grid;
  place-items: center;
  width: 17px;
  height: 17px;
  margin-top: 6px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line-2);
  color: transparent;
  flex: 0 0 auto;
}

.cbx.is-on {
  background: var(--brand);
  border-color: var(--brand);
  color: var(--txt-inverse);
}

.mem-main {
  flex: 1 1 auto;
  min-width: 0;
}

.mem-name {
  font-size: 12.5px;
}

.mem-kind {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: 11px;
  color: var(--txt-3);
}

.mem-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--st-block-bg);
  font-size: 11px;
  line-height: 1.6;
  color: var(--warn-fg);
}

.mem-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.mem-acts {
  display: flex;
  gap: 6px;
}

.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.pp {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 0;
}

.pp-name {
  font-size: 12px;
  color: var(--txt-2);
  width: 52px;
  flex: 0 0 auto;
}

.pp-bar {
  flex: 1 1 auto;
}

.pp-n {
  font-size: 11px;
  color: var(--txt-3);
  width: 16px;
  text-align: right;
}

.points {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.points li {
  display: flex;
  gap: 9px;
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-2);
}

.points i {
  width: 5px;
  height: 5px;
  margin-top: 8px;
  border-radius: 50%;
  background: var(--brand);
  flex: 0 0 auto;
}

.side-acts {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
