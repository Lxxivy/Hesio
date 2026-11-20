<script setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import { items, projects } from '@/mock/data'

const route = useRoute()
const item = computed(() => items.find((i) => i.id === route.params.itemId) || items[0])
const project = computed(() => projects.find((p) => p.id === item.value.projectId) || projects[0])

const tab = ref('overview')
const tabs = computed(() => [
  { key: 'overview', label: '概览' },
  { key: 'discussion', label: '讨论', count: item.value.discussions.length },
  { key: 'files', label: '资料', count: 2 },
  { key: 'changes', label: '变更记录', count: 1 },
  { key: 'contrib', label: '贡献记录', count: item.value.contributions.length },
])

const doneCount = computed(() => item.value.acceptance.filter((a) => a.done).length)

/* 依赖行只用文字标注状态，不再用彩色胶囊 */
const STATE_TEXT = { draft: '草稿', todo: '待开始', doing: '处理中', review: '待验收', done: '已完成' }
const depStatus = (id) => items.find((i) => i.id === id)?.status || 'todo'
const depLabel = (id) => STATE_TEXT[depStatus(id)]
const accPct = computed(() =>
  item.value.acceptance.length ? Math.round((doneCount.value / item.value.acceptance.length) * 100) : 0,
)

const files = [
  { name: '登录态与权限设计说明 v2', kind: 'DOC', size: '412 KB', by: '王梓涵', at: '11-17' },
  { name: '401 复现录屏.mp4', kind: 'MP4', size: '6.2 MB', by: '林夏', at: '11-18' },
]

const convertOpen = ref(false)
const convertMsg = ref(null)

function openConvert(m) {
  convertMsg.value = m
  convertOpen.value = true
}
</script>

<template>
  <div class="page detail">
    <!-- 标题区 -->
    <header class="d-head">
      <div class="dh-left">
        <div class="dh-line">
          <span class="dh-code num">{{ item.code }}</span>
          <span class="dh-type" :class="item.type === '问题' ? 't-issue' : item.type === '决策' ? 't-dec' : 't-task'">
            {{ item.type }}
          </span>
          <StatusPill :status="item.status" dot />
          <StatusPill v-if="item.blocked" status="block" />
          <i class="sep" />
          <span class="dh-path">
            {{ project.name }} <i>/</i> {{ item.stage }}阶段
          </span>
        </div>
        <h1 class="dh-title">{{ item.title }}</h1>
        <div class="dh-meta">
          <span class="dm-item">
            <PersonAvatar :name="item.owner" :size="22" />
            负责人 <b>{{ item.owner }}</b>
          </span>
          <i class="sep" />
          <span class="dm-item">
            协作者
            <span class="avatars">
              <PersonAvatar v-for="c in item.collaborators" :key="c" :name="c" :size="22" />
            </span>
            {{ item.collaborators.length }} 人
          </span>
          <i class="sep" />
          <span class="dm-item">
            <Icon name="calendar" :size="13" />
            计划 {{ item.due }}
          </span>
          <i class="sep" />
          <span class="dm-item">
            <Icon name="users" :size="13" />
            验收人 {{ item.reviewer || '未指定' }}
          </span>
        </div>
      </div>

      <div class="dh-actions">
        <button class="btn btn--sm">
          <Icon name="flag" :size="13" />
          登记阻塞
        </button>
        <button class="btn btn--sm">
          <Icon name="edit" :size="13" />
          编辑
        </button>
        <button class="btn btn--primary btn--sm">
          <Icon name="download" :size="13" />
          提交成果
        </button>
      </div>
    </header>

    <div class="d-cols">
      <!-- 主列 -->
      <div class="d-main scroll-y">
        <nav class="tabs d-tabs">
          <button
            v-for="t in tabs"
            :key="t.key"
            class="tab"
            :class="{ 'is-active': tab === t.key }"
            @click="tab = t.key"
          >
            {{ t.label }}
            <i v-if="t.count" class="tab-count">{{ t.count }}</i>
          </button>
        </nav>

        <template v-if="tab === 'overview'">
          <!-- 目标与背景 -->
          <section class="panel">
            <header class="panel-head">
              <h3 class="panel-title">目标与背景</h3>
              <span class="panel-note">负责人维护</span>
            </header>
            <div class="panel-body">
              <p class="prose">{{ item.description }}</p>
              <div class="tags-row">
                <span class="tag">前端</span>
                <span class="tag">鉴权</span>
                <span class="tag tag--warn">影响内测</span>
              </div>
            </div>
          </section>

          <!-- 验收条件 -->
          <section class="panel">
            <header class="panel-head">
              <h3 class="panel-title">验收条件</h3>
              <span class="panel-note">{{ doneCount }} / {{ item.acceptance.length }} 已满足</span>
            </header>
            <div class="panel-body">
              <div class="acc-bar">
                <div class="bar"><i :style="{ width: accPct + '%' }" /></div>
                <span class="num">{{ accPct }}%</span>
              </div>
              <ul class="acc-list">
                <li v-for="(a, i) in item.acceptance" :key="i" :class="{ 'is-done': a.done }">
                  <span class="acc-check"><Icon name="check" :size="12" /></span>
                  <span class="acc-txt">{{ a.text }}</span>
                  <span class="acc-flag">{{ a.done ? '已满足' : '待验证' }}</span>
                </li>
              </ul>
              <div class="note note--info acc-note">
                <Icon name="lock" :size="14" />
                <span>验收条件在提交成果后不可再修改；若需变更，请走计划变更流程并通知验收人。</span>
              </div>
            </div>
          </section>

          <!-- 讨论 -->
          <section class="panel">
            <header class="panel-head">
              <h3 class="panel-title">讨论</h3>
              <span class="panel-note">任何人在此处的结论都可转为事项</span>
            </header>
            <div class="panel-body panel-body--flush">
              <article v-for="m in item.discussions" :key="m.id" class="msg">
                <PersonAvatar :name="m.by" :size="28" />
                <div class="msg-main">
                  <div class="msg-top">
                    <b>{{ m.by }}</b>
                    <span class="muted-3">{{ m.at }}</span>
                    <button v-if="m.convertible" class="msg-convert" @click="openConvert(m)">
                      <Icon name="plus" :size="12" />
                      转为事项
                    </button>
                  </div>
                  <p class="msg-txt">{{ m.text }}</p>
                  <div class="msg-foot">
                    <button class="msg-act">回复</button>
                    <button class="msg-act">引用</button>
                    <span v-if="m.convertible" class="msg-hint">建议已可执行</span>
                  </div>
                </div>
              </article>

              <div class="composer">
                <PersonAvatar name="陈晓豪" :size="28" />
                <div class="cp-main">
                  <textarea class="cp-input" rows="2" placeholder="补充说明、提出问题，或给出结论…" />
                  <div class="cp-foot">
                    <div class="cp-tools">
                      <button class="cp-tool"><Icon name="link" :size="14" /></button>
                      <button class="cp-tool"><Icon name="file" :size="14" /></button>
                      <button class="cp-tool"><Icon name="pin" :size="14" /></button>
                    </div>
                    <span class="cp-hint">⌘ + Enter 发送</span>
                    <button class="btn btn--primary btn--sm">
                      <Icon name="send" :size="13" />
                      发送
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- 资料 -->
        <section v-else-if="tab === 'files'" class="panel">
          <header class="panel-head">
            <h3 class="panel-title">关联资料</h3>
            <button class="btn btn--sm btn--ghost"><Icon name="plus" :size="13" />上传</button>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="f in files" :key="f.name" class="file-row">
              <span class="file-kind">{{ f.kind }}</span>
              <div class="file-main">
                <div class="file-name">{{ f.name }}</div>
                <div class="file-meta">{{ f.by }} 上传于 {{ f.at }} · {{ f.size }}</div>
              </div>
              <button class="btn btn--sm btn--ghost"><Icon name="download" :size="13" /></button>
            </div>
          </div>
        </section>

        <!-- 变更记录 -->
        <section v-else-if="tab === 'changes'" class="panel">
          <header class="panel-head">
            <h3 class="panel-title">变更记录</h3>
            <span class="panel-note">仅记录已批准的变更</span>
          </header>
          <div class="panel-body">
            <div class="change">
              <span class="ch-dot" />
              <div>
                <div class="ch-title">计划时间由 11-18 → 11-19 调整为 11-18 → 11-20</div>
                <div class="ch-meta">CR-06 · 陈晓豪 于 11-17 批准 · 原因：接口字段确认延后</div>
              </div>
            </div>
          </div>
        </section>

        <!-- 贡献记录 -->
        <section v-else class="panel">
          <header class="panel-head">
            <h3 class="panel-title">贡献记录</h3>
            <span class="panel-note">由系统事实汇总，成员确认</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="c in item.contributions" :key="c.by" class="contrib-row">
              <PersonAvatar :name="c.by" :size="28" />
              <div class="cr-main">
                <div class="cr-name">{{ c.by }}</div>
                <div class="cr-kind">{{ c.kind }} · {{ c.count }} 次</div>
              </div>
              <StatusPill :status="c.confirmed ? 'done' : 'review'" :label="c.confirmed ? '已确认' : '待确认'" />
            </div>
          </div>
        </section>
      </div>

      <!-- 右栏 -->
      <aside class="d-side scroll-y">
        <!-- 位置 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">位置</h3>
            <button class="btn btn--sm btn--ghost">调整</button>
          </header>
          <div class="panel-body">
            <div class="loc">
              <div class="loc-row">
                <span class="kv-k">项目</span>
                <span class="kv-v">{{ project.name }}</span>
              </div>
              <div class="loc-row">
                <span class="kv-k">阶段</span>
                <span class="kv-v">{{ item.stage }}</span>
              </div>
              <div class="loc-row">
                <span class="kv-k">里程碑</span>
                <span class="kv-v">M-03 内测发布</span>
              </div>
              <div class="loc-row">
                <span class="kv-k">层级</span>
                <span class="kv-v">第 3 层 / 共 5 层</span>
              </div>
            </div>
            <button class="loc-graph">
              <Icon name="graph" :size="13" />
              在关系图中查看
              <Icon name="arrowRight" :size="12" />
            </button>
          </div>
        </section>

        <!-- 依赖与阻塞 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">依赖与阻塞</h3>
            <span class="panel-note">{{ item.dependsOn.length }} 前置 / {{ item.downstream?.length || 0 }} 下游</span>
          </header>
          <div class="panel-body">
            <div class="dep-group">
              <span class="dep-cap">我依赖</span>
              <router-link
                v-for="d in item.dependsOn"
                :key="d"
                :to="`/item/${d}`"
                class="dep-item"
              >
                <span class="dep-code num">{{ d }}</span>
                <span class="dep-title">{{ items.find((i) => i.id === d)?.title || d }}</span>
                <span class="dep-state" :class="'dep-state--' + depStatus(d)">{{ depLabel(d) }}</span>
              </router-link>
            </div>

            <div class="dep-group">
              <span class="dep-cap">依赖我</span>
              <router-link
                v-for="d in item.downstream || []"
                :key="d"
                :to="`/item/${d}`"
                class="dep-item"
              >
                <span class="dep-code num">{{ d }}</span>
                <span class="dep-title">{{ items.find((i) => i.id === d)?.title || d }}</span>
                <span class="dep-state" :class="'dep-state--' + depStatus(d)">{{ depLabel(d) }}</span>
              </router-link>
            </div>

            <div v-if="item.blocked" class="block-card">
              <div class="bc-top">
                <Icon name="block" :size="13" />
                当前阻塞
                <span class="bc-date">11-18 登记</span>
              </div>
              <p>{{ item.blockReason }}</p>
              <button class="btn btn--sm">解除阻塞</button>
            </div>
          </div>
        </section>

        <!-- 成果与验收 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">交付成果与验收</h3>
            <span class="panel-note">验收人 {{ item.reviewer || '未指定' }}</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="d in item.deliverables" :key="d.version" class="dl-row">
              <span class="dl-ver">{{ d.version }}</span>
              <div class="dl-main">
                <div class="dl-name">{{ d.name }}</div>
                <div class="dl-meta">{{ d.by }} · {{ d.at }} · {{ d.size }}</div>
              </div>
              <StatusPill :status="d.status" />
            </div>
            <div v-if="!item.deliverables.length" class="empty">
              <Icon name="file" :size="20" />
              尚未提交成果
            </div>
          </div>
          <footer class="dl-foot">
            <button class="btn btn--sm">退回</button>
            <button class="btn btn--sm btn--primary">通过验收</button>
          </footer>
        </section>

        <!-- 贡献 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">贡献记录</h3>
            <span class="panel-note">{{ item.contributions.length }} 人</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="c in item.contributions" :key="c.by" class="mini-contrib">
              <PersonAvatar :name="c.by" :size="22" />
              <span class="mc-name">{{ c.by }}</span>
              <span class="mc-kind">{{ c.kind }}</span>
              <StatusPill :status="c.confirmed ? 'done' : 'review'" :label="c.confirmed ? '已确认' : '待确认'" />
            </div>
          </div>
        </section>
      </aside>
    </div>

    <!-- 转事项弹层 -->
    <div v-if="convertOpen" class="modal-mask" @click.self="convertOpen = false">
      <div class="modal">
        <header class="mo-head">
          <h3>把这条讨论转为工作事项</h3>
          <button class="mo-x" @click="convertOpen = false"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <div class="quote">
            <PersonAvatar :name="convertMsg?.by" :size="24" />
            <div>
              <b>{{ convertMsg?.by }}</b>
              <p>{{ convertMsg?.text }}</p>
            </div>
          </div>
          <label class="label">事项标题</label>
          <input class="field" :value="'多标签页登录态失效时只跳转一次'" />
          <div class="mo-grid">
            <div>
              <label class="label">类型</label>
              <select class="field"><option>任务</option><option>问题</option><option>决策</option></select>
            </div>
            <div>
              <label class="label">负责人</label>
              <select class="field"><option>李思远</option><option>王梓涵</option><option>林夏</option></select>
            </div>
            <div>
              <label class="label">阶段</label>
              <select class="field"><option>开发</option><option>测试</option></select>
            </div>
            <div>
              <label class="label">截止时间</label>
              <input class="field" value="11-22" />
            </div>
          </div>
          <div class="note note--info">
            <Icon name="link" :size="14" />
            <span>将自动建立「本事项 ← 该讨论」的来源链接，并在讨论中回写事项编号。</span>
          </div>
        </div>
        <footer class="mo-foot">
          <button class="btn" @click="convertOpen = false">取消</button>
          <button class="btn btn--primary" @click="convertOpen = false">创建事项</button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.detail {
  gap: 16px;
}

.d-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  flex: 0 0 auto;
}

.dh-line {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12px;
  color: var(--txt-3);
}

.dh-code {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--txt-2);
}

.dh-type {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--r-xs);
}

.t-task { color: var(--st-todo-fg); background: var(--st-todo-bg); }
.t-issue { color: var(--st-block-fg); background: var(--st-block-bg); }
.t-dec { color: var(--st-dec-fg); background: var(--st-dec-bg); }

.dh-path i {
  font-style: normal;
  color: var(--line-2);
  margin: 0 2px;
}

.dh-title {
  margin-top: 10px;
  font-size: 24px;
  font-weight: 500;
  letter-spacing: 0.2px;
}

.dh-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 14px;
  font-size: 12px;
  color: var(--txt-3);
}

.dm-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.dm-item b {
  font-weight: 500;
  color: var(--txt-2);
}

.dh-actions {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}

.d-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 372px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.d-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding-right: 4px;
  overflow-y: auto;
}

.d-main > *,
.d-side > * {
  flex: 0 0 auto;
}

.d-tabs {
  position: sticky;
  top: 0;
  z-index: 2;
  padding-top: 2px;
  background: var(--bg-page);
  flex: 0 0 auto;
}

.tab-count {
  font-family: var(--font-mono);
  font-size: 10px;
  font-style: normal;
  padding: 1px 5px;
  border-radius: var(--r-pill);
  background: var(--bg-card-2);
  color: var(--txt-3);
  margin-left: 5px;
}

.prose {
  font-size: 13px;
  line-height: 1.85;
  color: var(--txt-2);
}

.tags-row {
  display: flex;
  gap: 7px;
  margin-top: 14px;
}

.tag {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-3);
}

.tag--warn {
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.acc-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.acc-bar .bar {
  flex: 1 1 auto;
}

.acc-bar span {
  font-size: 11px;
  color: var(--txt-3);
}

.acc-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.acc-list li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 0;
  border-bottom: 1px dashed var(--line);
  font-size: 12.5px;
}

.acc-list li:last-child {
  border-bottom: 0;
}

.acc-check {
  display: grid;
  place-items: center;
  width: 17px;
  height: 17px;
  margin-top: 1px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line-2);
  color: transparent;
  flex: 0 0 auto;
}

.is-done .acc-check {
  background: var(--st-done-bg);
  border-color: var(--ok-line);
  color: var(--st-done-fg);
}

.acc-txt {
  flex: 1 1 auto;
  line-height: 1.6;
  color: var(--txt-2);
}

.is-done .acc-txt {
  color: var(--txt);
}

.acc-flag {
  font-size: 10.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.is-done .acc-flag {
  color: var(--st-done-fg);
}

.acc-note {
  margin-top: 14px;
}

.msg {
  display: flex;
  gap: 12px;
  padding: 16px 18px;
  border-bottom: 1px solid var(--line);
}

.msg-main {
  flex: 1 1 auto;
  min-width: 0;
}

.msg-top {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12.5px;
}

.msg-top b {
  font-weight: 500;
}

.msg-top .muted-3 {
  font-size: 11px;
}

.msg-convert {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--info-line);
  background: var(--brand-soft);
  color: var(--brand);
  font-size: 11px;
}

.msg-convert:hover {
  background: var(--info-line);
}

.msg-txt {
  margin-top: 7px;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--txt-2);
}

.msg-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 9px;
}

.msg-act {
  font-size: 11px;
  color: var(--txt-3);
}

.msg-act:hover {
  color: var(--brand);
}

.msg-hint {
  font-size: 10.5px;
  color: var(--st-review-fg);
}

.composer {
  display: flex;
  gap: 12px;
  padding: 16px 18px;
  background: var(--bg-sunken);
}

.cp-main {
  flex: 1 1 auto;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card-2);
  padding: 10px 12px;
}

.cp-input {
  width: 100%;
  border: 0;
  background: transparent;
  resize: none;
  outline: none;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt);
}

.cp-input::placeholder {
  color: var(--txt-3);
}

.cp-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}

.cp-tools {
  display: flex;
  gap: 2px;
}

.cp-tool {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.cp-tool:hover {
  background: var(--hairline);
  color: var(--txt-2);
}

.cp-hint {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.file-row,
.dl-row,
.contrib-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--line);
}

.file-row:last-child,
.dl-row:last-child,
.contrib-row:last-child {
  border-bottom: 0;
}

.file-kind {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: var(--r-md);
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 9.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.file-main,
.dl-main,
.cr-main {
  flex: 1 1 auto;
  min-width: 0;
}

.file-name,
.dl-name,
.cr-name {
  font-size: 12.5px;
  color: var(--txt);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-meta,
.dl-meta,
.cr-kind {
  margin-top: 4px;
  font-size: 11px;
  color: var(--txt-3);
}

.change {
  display: flex;
  gap: 12px;
}

.ch-dot {
  width: 6px;
  height: 6px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--line-2);
  flex: 0 0 auto;
}

.ch-title {
  font-size: 12.5px;
}

.ch-meta {
  margin-top: 5px;
  font-size: 11px;
  color: var(--txt-3);
}

.dl-ver {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-2);
  flex: 0 0 auto;
}

.dl-foot {
  display: flex;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--line);
}

.dl-foot .btn {
  flex: 1 1 0;
}

/* 右栏 */
.d-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding-right: 2px;
  overflow-y: auto;
}

.loc {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.loc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
}

.loc-graph {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 32px;
  margin-top: 14px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
  font-size: 11.5px;
  color: var(--txt-2);
}

.loc-graph:hover {
  border-color: var(--line-2);
  color: var(--txt);
}

.loc-graph svg:last-child {
  margin-left: auto;
}

.dep-group + .dep-group {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.dep-cap {
  font-size: 11px;
  color: var(--txt-3);
}

.dep-item {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  border: 1px solid var(--line);
}

.dep-item:hover {
  border-color: var(--line-2);
}

.dep-code {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.dep-title {
  flex: 1 1 auto;
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--txt-2);
}

.dep-state {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.dep-state--doing {
  color: var(--st-doing-fg);
}

.dep-state--review {
  color: var(--brand);
}

.block-card {
  margin-top: 14px;
  padding: 12px;
  border-radius: var(--r-lg);
  border: 1px solid var(--warn-line);
  background: var(--warn-bg);
}

.bc-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--st-block-fg);
}

.bc-date {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.block-card p {
  margin: 8px 0 10px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--warn-fg);
}

.mini-contrib {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}

.mini-contrib:last-child {
  border-bottom: 0;
}

.mc-name {
  color: var(--txt);
}

.mc-kind {
  flex: 1 1 auto;
  font-size: 11px;
  color: var(--txt-3);
}

/* 弹层 */
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  background: var(--overlay);
}

.modal {
  width: 560px;
  border-radius: var(--r-2xl);
  border: 1px solid var(--line-2);
  background: var(--bg-card);
  box-shadow: var(--shadow-pop);
  overflow: hidden;
}

.mo-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px;
  border-bottom: 1px solid var(--line);
}

.mo-head h3 {
  font-size: 14px;
  font-weight: 500;
}

.mo-x {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.mo-x:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}

.mo-body {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.quote {
  display: flex;
  gap: 10px;
  padding: 12px;
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
  border-left: 2px solid var(--line-2);
}

.quote b {
  font-size: 12px;
  font-weight: 500;
}

.quote p {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-2);
}

.mo-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.mo-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 18px;
  border-top: 1px solid var(--line);
  background: var(--bg-sunken);
}
</style>
