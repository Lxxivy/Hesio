<script setup>
import { ref } from 'vue'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { discussions } from '@/mock/data'

const active = ref(discussions[0].id)
const cur = () => discussions.find((d) => d.id === active.value)

const suggested = ref(true)
const converted = ref(false)

const draft = ref('')
</script>

<template>
  <div class="page dpage">
    <div class="page-head">
      <div>
        <h1 class="page-title">讨论</h1>
        <p class="page-sub">讨论发生在项目上下文里：结论可一键转化为事项，转化后仍保留来源链接。</p>
      </div>
      <div class="page-actions">
        <button class="btn">
          <Icon name="filter" :size="14" />
          只看我参与
        </button>
        <button class="btn btn--primary">
          <Icon name="plus" :size="14" />
          发起讨论
        </button>
      </div>
    </div>

    <div class="cols">
      <!-- 线程列表 -->
      <section class="panel list">
        <header class="panel-head">
          <h3 class="panel-title">Hesio v1.0 内测</h3>
          <span class="panel-note">{{ discussions.filter((d) => d.open).length }} 个进行中</span>
        </header>
        <div class="panel-body panel-body--flush">
          <button
            v-for="d in discussions"
            :key="d.id"
            class="thread"
            :class="{ 'is-active': active === d.id }"
            @click="active = d.id"
          >
            <div class="th-top">
              <span class="th-topic">{{ d.topic }}</span>
              <StatusPill :status="d.open ? 'open' : 'closed'" :label="d.open ? '进行中' : '已结束'" />
            </div>
            <p class="th-last">
              <b>{{ d.messages[d.messages.length - 1].by }}：</b>
              {{ d.messages[d.messages.length - 1].text }}
            </p>
            <div class="th-meta">
              <span class="avatars">
                <PersonAvatar
                  v-for="m in [...new Set(d.messages.map((x) => x.by))]"
                  :key="m"
                  :name="m"
                  :size="18"
                />
              </span>
              <span>{{ d.replies }} 条回复</span>
              <span class="muted-3">{{ d.updated }}</span>
            </div>
          </button>
        </div>
      </section>

      <!-- 线程详情 -->
      <section class="panel thread-view">
        <header class="tv-head">
          <div>
            <div class="tv-crumb">
              <Icon name="chat" :size="13" />
              {{ cur().project }} / 讨论
            </div>
            <h2 class="tv-title">{{ cur().topic }}</h2>
            <div class="tv-meta">
              <span>{{ cur().replies }} 条发言</span>
              <i class="sep" />
              <span>最后更新 {{ cur().updated }}</span>
              <i class="sep" />
              <span class="muted-3">参与者 3 人</span>
            </div>
          </div>
          <div class="tv-actions">
            <button class="btn btn--sm">
              <Icon name="link" :size="13" />
              复制链接
            </button>
            <button class="btn btn--sm">
              <Icon name="check" :size="13" />
              标记已解决
            </button>
          </div>
        </header>

        <!-- 转化提示 -->
        <div v-if="suggested && !converted" class="suggest">
          <div class="sg-icon"><Icon name="sparkle" :size="15" /></div>
          <div class="sg-main">
            <b>这条讨论已形成可执行结论</b>
            <p>林夏 在 11-19 09:30 给出了明确的处理方案，建议转为工作事项并指派负责人。</p>
          </div>
          <button class="btn btn--sm btn--primary" @click="converted = true">
            转为事项
          </button>
          <button class="btn btn--sm btn--ghost" @click="suggested = false">忽略</button>
        </div>

        <div v-else-if="converted" class="converted">
          <Icon name="check" :size="14" />
          <span>已转化为事项 <b class="num">HE-0164</b> · 多标签页登录态失效时只跳转一次</span>
          <button class="btn btn--sm btn--ghost">查看事项</button>
        </div>

        <div class="tv-body scroll-y">
          <article v-for="(m, i) in cur().messages" :key="i" class="msg">
            <PersonAvatar :name="m.by" :size="30" />
            <div class="msg-main">
              <div class="msg-top">
                <b>{{ m.by }}</b>
                <span class="muted-3">{{ m.at }}</span>
                <span v-if="i === cur().messages.length - 1" class="msg-latest">最新</span>
              </div>
              <p class="msg-txt">{{ m.text }}</p>
              <div class="msg-acts">
                <button v-if="m.convertible" class="msg-convert" @click="converted = true">
                  <Icon name="plus" :size="12" />
                  转为事项
                </button>
                <button class="msg-act">回复</button>
                <button class="msg-act">引用</button>
              </div>
            </div>
          </article>
        </div>

        <div class="composer">
          <PersonAvatar name="陈晓豪" :size="30" />
          <div class="cp-main">
            <textarea v-model="draft" class="cp-input" rows="2" placeholder="写下你的判断或结论…" />
            <div class="cp-foot">
              <span class="cp-hint">支持 @ 提及成员、粘贴链接自动识别为资料</span>
              <button class="btn btn--primary btn--sm">
                <Icon name="send" :size="13" />
                发送
              </button>
            </div>
          </div>
        </div>

        <footer class="tv-foot">
          <div class="tf-hint">
            <Icon name="link" :size="13" />
            转化后的事项会自动带上「来源讨论」链接，讨论中也会回写事项编号。
          </div>
        </footer>
      </section>
    </div>
  </div>
</template>

<style scoped>
.dpage {
  gap: 18px;
}

.cols {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.list {
  min-height: 0;
  overflow: hidden;
}

.thread {
  display: block;
  width: 100%;
  text-align: left;
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
  border-left: 2px solid transparent;
  transition: background 0.15s;
}

.thread:hover {
  background: var(--bg-hover);
}

.thread.is-active {
  background: var(--brand-soft);
  border-left-color: var(--brand);
}

.th-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.th-topic {
  font-size: 13px;
  line-height: 1.5;
  color: var(--txt);
}

.th-last {
  margin-top: 8px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.th-last b {
  font-weight: 400;
  color: var(--txt-2);
}

.th-meta {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.thread-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.tv-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 18px 20px 16px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}

.tv-crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.tv-title {
  margin-top: 8px;
  font-size: 18px;
  font-weight: 500;
}

.tv-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.tv-actions {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}

.suggest {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 12px 20px 0;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--info-line);
  background: var(--info-bg);
  flex: 0 0 auto;
}

.sg-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--r-md);
  background: var(--brand-soft);
  color: var(--brand);
  flex: 0 0 auto;
}

.sg-main {
  flex: 1 1 auto;
  min-width: 0;
}

.sg-main b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--info-fg);
}

.sg-main p {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--info-fg);
}

.converted {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 14px 20px 0;
  padding: 11px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--ok-line);
  background: var(--st-done-bg);
  font-size: 12px;
  color: var(--st-done-fg);
  flex: 0 0 auto;
}

.converted span {
  flex: 1 1 auto;
}

.converted b {
  font-family: var(--font-mono);
  font-weight: 400;
}

.tv-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.msg {
  display: flex;
  gap: 12px;
  padding: 16px 20px;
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

.msg-latest {
  font-size: 9.5px;
  padding: 1px 6px;
  border-radius: var(--r-pill);
  background: var(--brand-soft);
  color: var(--brand);
}

.msg-txt {
  margin-top: 7px;
  font-size: 13px;
  line-height: 1.85;
  color: var(--txt-2);
}

.msg-acts {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
}

.msg-convert {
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

.msg-act {
  font-size: 11px;
  color: var(--txt-3);
}

.msg-act:hover {
  color: var(--brand);
}

.composer {
  display: flex;
  gap: 12px;
  padding: 16px 20px 20px;
  background: var(--bg-sunken);
  border-top: 1px solid var(--line);
  flex: 0 0 auto;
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
  font-size: 13px;
  line-height: 1.75;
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

.cp-hint {
  flex: 1 1 auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.tv-foot {
  padding: 10px 20px;
  border-top: 1px solid var(--line);
  flex: 0 0 auto;
}

.tf-hint {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  color: var(--txt-3);
}
</style>
