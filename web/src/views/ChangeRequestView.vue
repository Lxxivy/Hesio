<script setup>
import { computed, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { changeRequests, items, milestones } from '@/mock/data'

const active = ref('CR-09')
const cur = computed(() => changeRequests.find((c) => c.id === active.value) || changeRequests[0])

const decided = ref('')
const opinion = ref('')

function shift(due, days) {
  const [m, d] = due.split('-').map(Number)
  const dt = new Date(2026, m - 1, d + days)
  return `${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

const affected = computed(() =>
  cur.value.affected.map((code) => {
    const it = items.find((i) => i.id === code)
    return {
      code,
      title: it ? it.title : '（演示占位）',
      owner: it ? it.owner : '未指派',
      status: it ? it.status : 'todo',
      old: it ? it.due : '11-26',
      next: shift(it ? it.due : '11-26', 2),
    }
  }),
)

const decidedLabel = computed(() => {
  if (decided.value === 'approve') return '已批准并应用'
  if (decided.value === 'reject') return '已拒绝'
  if (decided.value === 'recheck') return '需重新核对'
  return ''
})
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1 class="page-title">计划变更</h1>
        <p class="page-sub">变更先申请、后生效：审批通过才写入计划，并自动通知所有受影响事项的负责人。</p>
      </div>
      <div class="page-actions">
        <button class="btn">
          <Icon name="filter" :size="14" />
          仅看待我审批
        </button>
        <button class="btn btn--primary">
          <Icon name="plus" :size="14" />
          发起变更
        </button>
      </div>
    </div>

    <div class="cols">
      <!-- 列表 -->
      <section class="panel list">
        <header class="panel-head">
          <h3 class="panel-title">变更申请</h3>
          <span class="panel-note">3 条</span>
        </header>
        <div class="panel-body panel-body--flush">
          <button
            v-for="c in changeRequests"
            :key="c.id"
            class="cr"
            :class="{ 'is-active': active === c.id }"
            @click="active = c.id"
          >
            <div class="cr-top">
              <span class="cr-id num">{{ c.id }}</span>
              <StatusPill :status="c.status" />
            </div>
            <div class="cr-title">{{ c.title }}</div>
            <div class="cr-meta">
              <PersonAvatar :name="c.by" :size="18" />
              {{ c.by }}
              <i class="sep" />
              {{ c.at }}
            </div>
          </button>
        </div>
      </section>

      <!-- 详情 -->
      <section class="panel detail">
        <header class="dt-head">
          <div>
            <div class="dt-line">
              <span class="num dt-id">{{ cur.id }}</span>
              <StatusPill :status="cur.status" />
              <span class="dt-from">
                <PersonAvatar :name="cur.by" :size="18" />
                {{ cur.by }} 于 {{ cur.at }} 发起
              </span>
            </div>
            <h2 class="dt-title">{{ cur.title }}</h2>
          </div>
          <div class="dt-actions">
            <button class="btn btn--sm btn--ghost"><Icon name="more" :size="14" /></button>
          </div>
        </header>

        <div class="dt-body scroll-y">
          <!-- 前后对比 -->
          <section class="block">
            <h3 class="bh">变更内容</h3>
            <div class="diff">
              <div class="df-card df-old">
                <span class="df-cap">原计划</span>
                <b class="num">{{ cur.from }}</b>
                <span class="df-sub">已发布给 6 名成员</span>
              </div>
              <Icon name="arrowRight" :size="18" class="df-arrow" />
              <div class="df-card df-new">
                <span class="df-cap">拟调整</span>
                <b class="num">{{ cur.to }}</b>
                <span class="df-sub">批准后立即生效</span>
              </div>
              <div class="df-reason">
                <span class="df-cap">原因</span>
                <p>{{ cur.reason }}</p>
              </div>
            </div>
          </section>

          <!-- 受影响事项 -->
          <section class="block">
            <h3 class="bh">
              受影响事项
              <span class="bh-note">{{ affected.length }} 项 · 计划时间同步顺延</span>
            </h3>
            <div class="table">
              <div class="tr th">
                <span>事项</span>
                <span>负责人</span>
                <span>原计划</span>
                <span>新计划</span>
                <span>状态</span>
              </div>
              <div v-for="a in affected" :key="a.code" class="tr">
                <span class="td-item">
                  <i class="num">{{ a.code }}</i>
                  {{ a.title }}
                </span>
                <span class="td-user">
                  <PersonAvatar :name="a.owner" :size="20" />
                  {{ a.owner }}
                </span>
                <span class="num muted">{{ a.old }}</span>
                <span class="num td-new">{{ a.next }}</span>
                <StatusPill :status="a.status" />
              </div>
            </div>
          </section>

          <!-- 影响分析 -->
          <section class="block">
            <h3 class="bh">影响分析</h3>
            <div class="impact">
              <div class="im-card">
                <span class="im-cap">下游影响</span>
                <div class="im-chain">
                  <span class="pc">HE-0142</span>
                  <Icon name="chevronRight" :size="12" />
                  <span class="pc">HE-0148</span>
                  <Icon name="chevronRight" :size="12" />
                  <span class="pc">HE-0153</span>
                </div>
                <p class="im-txt">3 个下游事项的最晚开始时间需同步后移 2 天。</p>
              </div>
              <div class="im-card im-card--warn">
                <span class="im-cap">里程碑风险</span>
                <div class="im-ms">
                  <StatusPill status="ms" :label="milestones[2].id + ' 内测发布'" />
                  <span class="im-badge">顺延 2 天</span>
                </div>
                <p class="im-txt">内测发布日期由 11-28 变为 11-30，仍在迭代窗口内，但需同步给内测用户。</p>
              </div>
              <div class="im-card">
                <span class="im-cap">资源影响</span>
                <div class="im-res">
                  <PersonAvatar v-for="m in ['李', '王', '林']" :key="m" :name="m" :size="22" />
                  <span>3 人受牵连</span>
                </div>
                <p class="im-txt">无新增人力需求，仅调整排期顺序。</p>
              </div>
            </div>
          </section>
        </div>

        <!-- 审批栏 -->
        <footer class="dt-foot">
          <div class="ft-reviewers">
            <span class="ft-cap">审批人</span>
            <PersonAvatar v-for="r in cur.reviewers" :key="r" :name="r" :size="24" />
            <span class="ft-names">{{ cur.reviewers.join('、') }}</span>
          </div>
          <div class="ft-opinion">
            <input v-model="opinion" class="field" placeholder="填写审批意见（可选，退回时必填）" />
          </div>
          <div class="ft-actions">
            <button class="btn btn--sm" @click="decided = 'reject'">退回</button>
            <button class="btn btn--sm" @click="decided = 'recheck'">需重新核对</button>
            <button class="btn btn--sm btn--primary" @click="decided = 'approve'">批准并应用</button>
          </div>
        </footer>

        <div v-if="decidedLabel" class="decided">
          <Icon name="check" :size="13" />
          本页演示：已记录处理结果「{{ decidedLabel }}」
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.cols {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.list {
  min-height: 0;
  overflow: hidden;
}

.cr {
  display: block;
  width: 100%;
  text-align: left;
  padding: 13px 16px;
  border-bottom: 1px solid var(--line);
  border-left: 2px solid transparent;
}

.cr:hover {
  background: var(--bg-hover);
}

.cr.is-active {
  background: var(--brand-soft);
  border-left-color: var(--brand);
}

.cr-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.cr-id {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-3);
}

.cr-title {
  margin-top: 7px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--txt);
}

.cr-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 9px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.detail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.dt-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 22px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}

.dt-line {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.dt-id {
  font-size: 11.5px;
  color: var(--txt-2);
}

.dt-from {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.dt-title {
  margin-top: 7px;
  font-size: 17px;
  font-weight: 500;
}

.dt-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 16px 22px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bh {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 13.5px;
  font-weight: 500;
}

.bh-note {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--txt-3);
}

.diff {
  display: grid;
  grid-template-columns: 1fr 24px 1fr 1.15fr;
  gap: 12px;
  align-items: stretch;
}

.df-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
}

.df-old {
  opacity: 0.72;
}

.df-new {
  border-color: var(--info-line);
  background: var(--bg-card-2);
}

.df-cap {
  font-size: 11px;
  color: var(--txt-3);
}

.df-card b {
  font-family: var(--font-mono);
  font-size: 15px;
  font-weight: 400;
  letter-spacing: 0.4px;
}

.df-new b {
  color: var(--brand);
}

.df-sub {
  font-size: 10.5px;
  color: var(--txt-3);
}

.df-arrow {
  align-self: center;
  color: var(--txt-3);
}

.df-reason {
  padding: 14px 16px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--line-2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.df-reason p {
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-2);
}

.table {
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  overflow: hidden;
}

.tr {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 110px 86px 86px 82px;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}

.tr:last-child {
  border-bottom: 0;
}

.th {
  background: var(--bg-sunken);
  font-size: 11px;
  color: var(--txt-3);
}

.td-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--txt-2);
}

.td-item i {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-style: normal;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.td-user {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.td-new {
  color: var(--brand);
}

.impact {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.im-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card-2);
}

.im-card--warn {
  border-color: var(--warn-line);
  background: var(--warn-bg);
}

.im-cap {
  font-size: 11px;
  color: var(--txt-3);
}

.im-chain {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--txt-3);
}

.pc {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--hairline);
  color: var(--txt-2);
}

.im-ms {
  display: flex;
  align-items: center;
  gap: 8px;
}

.im-badge {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.im-res {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.im-txt {
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}

.dt-foot {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 22px;
  border-top: 1px solid var(--line);
  background: var(--bg-sunken);
  flex: 0 0 auto;
}

.ft-reviewers {
  display: flex;
  align-items: center;
  gap: 7px;
}

.ft-cap {
  font-size: 11.5px;
  color: var(--txt-3);
}

.ft-names {
  font-size: 11.5px;
  color: var(--txt-2);
}

.ft-opinion {
  flex: 1 1 auto;
}

.ft-opinion .field {
  height: 34px;
  font-size: 12px;
}

.ft-actions {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}

.decided {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 22px;
  font-size: 11.5px;
  color: var(--st-done-fg);
  background: var(--st-done-bg);
  border-top: 1px solid var(--ok-line);
}
</style>
