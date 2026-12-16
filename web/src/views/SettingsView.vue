<script setup>
/**
 * 设置页：外观主题、账号信息、快捷键、帮助与关于。
 * - 主题：5 套配色（composables/theme.js），点击即生效并写入 localStorage 与 ?theme= 参数。
 * - 账号：只读展示当前登录用户（来自 GET /auth/me）；可退出登录。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import { THEMES, theme, setTheme } from '@/composables/theme'
import { useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'
import { listProjects } from '@/api/projects'
import { downloadProjectBackup, exportProject, restoreProjectBackup } from '@/api/data'

const route = useRoute()
const router = useRouter()
const { user, logout } = useAuth()
const { notifySuccess, notifyError } = useToast()

/** 每套主题的预览色，与 styles/tokens.css 中对应主题的令牌保持一致。 */
const PREVIEW = {
  ledger: {
    page: '#0d0f13', shell: '#111318', card: '#171a20', line: '#262a32',
    txt: '#e9ecf1', sub: '#98a0ac', accent: '#8ba4d0', btn: '#e6e9ef',
  },
  paper: {
    page: '#f3f1ec', shell: '#eae6dd', card: '#fbfaf6', line: '#d9d3c6',
    txt: '#1b1d22', sub: '#5b5f68', accent: '#3f6b8f', btn: '#1b1d22',
  },
  blueprint: {
    page: '#071426', shell: '#0a1b30', card: '#0d1f36', line: '#1b3452',
    txt: '#e6f0fa', sub: '#9db4cc', accent: '#6fb3e0', btn: '#d8e8f5',
  },
  mist: {
    page: '#f4f6f9', shell: '#ffffff', card: '#ffffff', line: '#dfe3ea',
    txt: '#12161f', sub: '#5b6473', accent: '#3d5bb5', btn: '#1b2440',
  },
  contrast: {
    page: '#000000', shell: '#0a0a0a', card: '#0d0d0d', line: '#333333',
    txt: '#ffffff', sub: '#cccccc', accent: '#ffe14d', btn: '#ffe14d',
  },
}

const current = computed(() => THEMES.find((t) => t.id === theme.value) || THEMES[0])
const previewOf = (id) => PREVIEW[id] || PREVIEW.ledger

const projectCount = ref(null)
const loggingOut = ref(false)

// ----- FR-12 数据导出 / 备份 / 恢复 -----
const dataProjects = ref([])
const dataProjectId = ref(typeof route.query.project === 'string' ? route.query.project : '')
const dataBusy = ref('')
const restoreInput = ref(null)
const selectedDataProject = computed(() => dataProjects.value.find((p) => p.id === dataProjectId.value) || null)
const canBackup = computed(() => selectedDataProject.value?.role === 'owner')
const dataScopeText = computed(() => {
  const p = selectedDataProject.value
  if (!p) return '当前账号暂无可导出的项目'
  if (p.role === 'owner') return '负责人：可导出 JSON / CSV，并下载含审计日志、AI 成员配置与部门承接历史的完整备份'
  if (p.role === 'member') return '成员：可导出 JSON / CSV；JSON 不含审计日志，完整备份仅负责人可下载'
  return '只读成员：可导出 JSON / CSV；JSON 不含审计日志'
})

function fileStem(p) {
  const key = String(p?.projectKey || p?.project_key || p?.id || 'project').replace(/[^A-Za-z0-9_-]+/g, '-')
  return key || 'project'
}

function triggerBrowserDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

async function loadDataProjects() {
  try {
    const data = await listProjects({}, { silent: true })
    const list = Array.isArray(data?.items) ? data.items : []
    dataProjects.value = list
    if (!dataProjectId.value || !list.some((p) => p.id === dataProjectId.value)) {
      dataProjectId.value = list[0]?.id || ''
    }
  } catch {
    dataProjects.value = []
  }
}

async function handleExport(format) {
  const project = selectedDataProject.value
  if (!project || dataBusy.value) return
  dataBusy.value = `export-${format}`
  try {
    const { blob, filename } = await exportProject(project.id, format)
    const fallback = format === 'csv' ? `hesio-items-${fileStem(project)}.csv` : `hesio-export-${fileStem(project)}.json`
    triggerBrowserDownload(blob, filename || fallback)
    notifySuccess(format === 'csv' ? '已导出事项 CSV' : project.role === 'owner' ? '已导出项目 JSON（含审计日志）' : '已导出项目 JSON')
  } catch (error) {
    notifyError(error)
  } finally {
    dataBusy.value = ''
  }
}

async function handleBackup() {
  const project = selectedDataProject.value
  if (!project || dataBusy.value) return
  if (project.role !== 'owner') {
    notifyError('只有项目负责人可以下载完整备份')
    return
  }
  dataBusy.value = 'backup'
  try {
    const { blob, filename } = await downloadProjectBackup(project.id)
    triggerBrowserDownload(blob, filename || `hesio-backup-${fileStem(project)}.json`)
    notifySuccess('完整备份已生成并下载，请妥善保管备份文件')
  } catch (error) {
    notifyError(error)
  } finally {
    dataBusy.value = ''
  }
}

function pickRestoreFile() {
  if (dataBusy.value) return
  restoreInput.value?.click()
}

async function handleRestoreFile(event) {
  const input = event.target
  const file = input?.files?.[0]
  if (!file || dataBusy.value) {
    if (input) input.value = ''
    return
  }
  if (file.size > 8 * 1024 * 1024) {
    notifyError('备份文件过大（上限 8 MB）')
    input.value = ''
    return
  }
  dataBusy.value = 'restore'
  try {
    // 关键：读取原始文本并原样 POST，不能 JSON.parse → JSON.stringify 往返，
    // 否则 48.0 这类小数的字面形式被改写，服务端 SHA-256 校验会失败。
    const raw = await file.text()
    let preview = null
    try {
      preview = JSON.parse(raw)
    } catch {
      throw new Error('备份文件不是有效的 JSON')
    }
    if (preview?.format !== 'hesio.backup.v1') {
      throw new Error('请选择 Hesio 生成的完整备份文件（format 应为 hesio.backup.v1）')
    }
    const data = await restoreProjectBackup(raw)
    const restored = data?.restore?.restored || {}
    const skipped = Array.isArray(data?.restore?.skippedMembers) ? data.restore.skippedMembers.length : 0
    const skippedDepartmentRows = ['skippedDepartments', 'skippedDepartmentMembers', 'skippedDepartmentUndertakings', 'skippedDepartmentAssignments']
      .reduce((sum, key) => sum + (Array.isArray(data?.restore?.[key]) ? data.restore[key].length : 0), 0)
    const name = data?.project?.name || preview?.project?.name || '未命名项目'
    notifySuccess(
      `已恢复为新项目「${name}」：${restored.items ?? 0} 个事项、${restored.discussions ?? 0} 条讨论、${restored.canvasNodes ?? 0} 个画布节点` +
        ((restored.departments ?? 0) > 0 ? `、${restored.departments} 个部门` : '') +
        (skipped ? `；${skipped} 位原成员未匹配已跳过` : '') +
        (skippedDepartmentRows ? `；${skippedDepartmentRows} 条部门或承接记录未匹配已跳过` : ''),
    )
    await loadDataProjects()
    if (data?.project?.id) {
      router.push({ path: `/project/${data.project.id}/board` })
    }
  } catch (error) {
    notifyError(error)
  } finally {
    dataBusy.value = ''
    if (input) input.value = ''
  }
}

const keys = [
  { label: '打开搜索', keys: ['Ctrl / ⌘', 'K'] },
  { label: '在搜索框执行搜索', keys: ['Enter'] },
  { label: '在讨论输入框发送消息', keys: ['Ctrl / ⌘', 'Enter'] },
  { label: '关闭弹窗或菜单', keys: ['Esc'] },
]

function pickTheme(t) {
  if (theme.value === t.id) return
  setTheme(t.id)
  notifySuccess(`已切换到「${t.name}」主题`)
}

function resetTheme() {
  if (theme.value === 'ledger') return
  setTheme('ledger')
  notifySuccess('已恢复默认主题「工单板」')
}

function openHelp() {
  window.dispatchEvent(new Event('hesio:open-help'))
}

async function handleLogout() {
  if (loggingOut.value) return
  loggingOut.value = true
  try {
    await logout()
  } catch (error) {
    loggingOut.value = false
    notifyError(error)
  }
}

function scrollToSection() {
  const section = typeof route.query.section === 'string' ? route.query.section : ''
  if (!section) return
  nextTick(() => {
    const el =
      section === 'appearance'
        ? document.getElementById('settings-appearance')
        : section === 'data'
          ? document.getElementById('settings-data')
          : null
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}

watch(() => route.query.section, scrollToSection)

onMounted(async () => {
  scrollToSection()
  try {
    const data = await listProjects({}, { silent: true })
    projectCount.value = Array.isArray(data?.items) ? data.items.length : null
  } catch {
    projectCount.value = null
  }
  await loadDataProjects()
})
</script>

<template>
  <div class="page page--scroll settings-page">
    <div class="page-head">
      <div>
        <h1 class="page-title">设置</h1>
        <p class="page-sub">外观主题、账号信息与快捷键都在这里；主题切换即时生效，并记在此浏览器。</p>
      </div>
    </div>

    <div class="settings">
      <!-- 外观主题 -->
      <section id="settings-appearance" class="panel appearance">
        <header class="panel-head">
          <div class="ap-title">
            <h3 class="panel-title">外观主题</h3>
            <span class="ap-now">当前：{{ current.name }}</span>
          </div>
          <button
            type="button"
            class="btn btn--sm btn--ghost"
            :disabled="theme === 'ledger'"
            @click="resetTheme"
          >
            恢复默认
          </button>
        </header>

        <div class="panel-body">
          <div class="themes" role="group" aria-label="外观主题">
            <button
              v-for="t in THEMES"
              :key="t.id"
              type="button"
              class="theme-card"
              :class="{ 'is-active': theme === t.id }"
              :aria-pressed="theme === t.id"
              :title="`${t.name} · ${t.hint}`"
              @click="pickTheme(t)"
            >
              <span
                class="tc-preview"
                :style="{ background: previewOf(t.id).page, borderColor: previewOf(t.id).line }"
              >
                <span
                  class="tc-side"
                  :style="{ background: previewOf(t.id).shell, borderColor: previewOf(t.id).line }"
                >
                  <b :style="{ background: previewOf(t.id).accent }"></b>
                  <i :style="{ background: previewOf(t.id).sub }"></i>
                  <i :style="{ background: previewOf(t.id).line }"></i>
                  <i :style="{ background: previewOf(t.id).line }"></i>
                </span>
                <span class="tc-main">
                  <span class="tc-top">
                    <i class="tc-title" :style="{ background: previewOf(t.id).txt }"></i>
                    <b class="tc-pill" :style="{ background: previewOf(t.id).btn }"></b>
                  </span>
                  <span
                    class="tc-card"
                    :style="{ background: previewOf(t.id).card, borderColor: previewOf(t.id).line }"
                  >
                    <i :style="{ background: previewOf(t.id).txt, width: '56%' }"></i>
                    <i :style="{ background: previewOf(t.id).sub, width: '78%' }"></i>
                    <i :style="{ background: previewOf(t.id).accent, width: '30%' }"></i>
                  </span>
                  <span
                    class="tc-card tc-card--short"
                    :style="{ background: previewOf(t.id).card, borderColor: previewOf(t.id).line }"
                  >
                    <i :style="{ background: previewOf(t.id).sub, width: '44%' }"></i>
                    <i :style="{ background: previewOf(t.id).line, width: '68%' }"></i>
                  </span>
                </span>
              </span>

              <span class="tc-meta">
                <span class="tc-name-row">
                  <span class="tc-name">{{ t.name }}</span>
                  <span v-if="theme === t.id" class="tc-on">
                    <Icon name="check" :size="11" :stroke="2" />
                    使用中
                  </span>
                </span>
                <span class="tc-hint">{{ t.hint }}</span>
              </span>
            </button>
          </div>
        </div>

        <footer class="panel-foot">
          <Icon name="info" :size="13" />
          <span>
            主题只改变配色，不改布局、字体与字号。切换会更新地址栏的 <code>?theme=</code> 参数并保存在本机，复制链接可把同一主题分享给队员。
          </span>
        </footer>
      </section>

      <!-- FR-12 数据导出 / 备份 / 恢复 -->
      <section id="settings-data" class="panel data-panel">
        <header class="panel-head">
          <div class="ap-title">
            <h3 class="panel-title">数据导出、备份与恢复</h3>
            <span class="panel-note">FR-12 · 项目数据可携带</span>
          </div>
          <span class="panel-note data-format-note">JSON / CSV · 备份 SHA-256 校验</span>
        </header>
        <div class="panel-body data-body">
          <div class="data-scope">
            <label class="data-label" for="data-project">项目范围</label>
            <select
              id="data-project"
              v-model="dataProjectId"
              class="data-select"
              :disabled="!!dataBusy || !dataProjects.length"
              aria-label="选择要导出或备份的项目"
            >
              <option v-if="!dataProjects.length" value="">暂无可导出的项目</option>
              <option v-for="p in dataProjects" :key="p.id" :value="p.id">
                {{ p.name }} ·
                {{ p.role === 'owner' ? '负责人' : p.role === 'member' ? '成员' : '只读成员' }}
              </option>
            </select>
            <span class="data-hint">{{ dataScopeText }}</span>
          </div>

          <div class="data-actions">
            <button
              type="button"
              class="btn btn--sm data-export-json"
              :disabled="!dataProjectId || !!dataBusy"
              @click="handleExport('json')"
            >
              <Icon name="download" :size="14" />
              导出项目 JSON
            </button>
            <button
              type="button"
              class="btn btn--sm data-export-csv"
              :disabled="!dataProjectId || !!dataBusy"
              @click="handleExport('csv')"
            >
              <Icon name="file" :size="14" />
              导出事项 CSV
            </button>
            <button
              type="button"
              class="btn btn--sm btn--primary data-backup"
              :disabled="!canBackup || !!dataBusy"
              :title="canBackup ? '生成含校验和的完整备份并下载' : '仅项目负责人可下载完整备份'"
              @click="handleBackup"
            >
              <Icon name="download" :size="14" />
              {{ dataBusy === 'backup' ? '正在生成备份…' : '生成并下载完整备份' }}
            </button>
            <span class="data-divider" aria-hidden="true"></span>
            <button
              type="button"
              class="btn btn--sm data-restore-btn"
              :disabled="!!dataBusy"
              @click="pickRestoreFile"
            >
              <Icon name="refresh" :size="14" />
              {{ dataBusy === 'restore' ? '正在恢复…' : '从备份恢复…' }}
            </button>
            <input
              ref="restoreInput"
              class="data-restore-input"
              type="file"
              accept=".json,application/json"
              hidden
              @change="handleRestoreFile"
            />
          </div>

          <div class="data-restore-result" aria-live="polite">
            <span v-if="dataBusy === 'restore'">正在校验备份并创建新项目，请稍候…</span>
            <span v-else-if="!dataProjects.length">当前账号没有任何项目，无法导出或备份；可先从已有备份恢复一个新项目。</span>
            <span v-else>恢复不会覆盖任何既有项目：校验通过后会创建一个归你所有的新项目，并自动跳转到该项目。</span>
          </div>

          <ul class="data-notes">
            <li>
              <b>项目 JSON</b>：项目、阶段、成员、事项与验收条件、交付物、依赖、讨论与消息、变更申请、贡献记录、自由画布、AI 成员与委派历史、部门配置与承接/指派记录。不包含密码、会话、AI 密钥与钱包流水；审计日志仅负责人导出时附带。
            </li>
            <li>
              <b>事项 CSV</b>：仅事项明细（编号、标题、类型、状态、阶段、负责人、验收进度、依赖、截止日期、阻塞情况、创建/更新时间），UTF-8 带 BOM，可直接用表格软件打开。
            </li>
            <li>
              <b>完整备份</b>：仅项目负责人可下载，在项目 JSON 基础上附带完整审计日志与 SHA-256 校验和；恢复时校验和不匹配会被拒绝。
            </li>
            <li>
              <b>恢复规则</b>：只接受 <code>hesio.backup.v1</code> 备份文件（上限 8 MB），请在下载后保持文件原样。恢复出的新项目会分配新的项目键与事项编号；原成员按用户名匹配到本系统已有账号，未匹配的成员及其 AI 成员、委派会被跳过；部门承接与指派记录同样重新映射主键并保留当时的经理/执行成员快照，无法对应的孤立记录会跳过并在恢复结果中报告；不恢复通知、AI 抽取建议、AI 设置与钱包。
            </li>
          </ul>
        </div>
      </section>

      <div class="cols">
        <!-- 账号 -->
        <section class="panel acc">
          <header class="panel-head">
            <h3 class="panel-title">账号</h3>
            <span class="panel-note">当前登录</span>
          </header>
          <div class="panel-body acc-body">
            <dl class="acc-list">
              <div class="kv">
                <dt class="kv-k">姓名</dt>
                <dd class="kv-v">{{ user?.name || '未登录' }}{{ user?.title ? ` · ${user.title}` : '' }}</dd>
              </div>
              <div class="kv">
                <dt class="kv-k">用户名</dt>
                <dd class="kv-v num">{{ user?.username ? `@${user.username}` : '—' }}</dd>
              </div>
              <div class="kv">
                <dt class="kv-k">邮箱</dt>
                <dd class="kv-v">{{ user?.email || '未填写' }}</dd>
              </div>
              <div class="kv">
                <dt class="kv-k">账号类型</dt>
                <dd class="kv-v">{{ user?.type === 'agent' ? 'AI 协作成员' : '成员账号' }}</dd>
              </div>
              <div class="kv">
                <dt class="kv-k">可访问项目</dt>
                <dd class="kv-v num">{{ projectCount === null ? '—' : `${projectCount} 个` }}</dd>
              </div>
            </dl>
          </div>
          <footer class="panel-foot acc-foot">
            <button
              type="button"
              class="btn btn--sm"
              :disabled="loggingOut"
              @click="handleLogout"
            >
              <Icon name="logout" :size="14" />
              {{ loggingOut ? '正在退出…' : '退出登录' }}
            </button>
            <router-link class="text-link" to="/workbench">回到工作台</router-link>
          </footer>
        </section>

        <!-- 快捷键 -->
        <section class="panel keys-panel">
          <header class="panel-head">
            <h3 class="panel-title">快捷键</h3>
            <span class="panel-note">全站可用</span>
          </header>
          <div class="panel-body">
            <ul class="key-list">
              <li v-for="k in keys" :key="k.label">
                <span>{{ k.label }}</span>
                <span class="kbd-group">
                  <kbd v-for="part in k.keys" :key="part">{{ part }}</kbd>
                </span>
              </li>
            </ul>
          </div>
          <footer class="panel-foot">
            <Icon name="info" :size="13" />
            <span>在输入框内按 <kbd class="inline-kbd">Esc</kbd> 会先退出输入焦点；快捷键在登录后全站生效。</span>
          </footer>
        </section>

        <!-- 帮助与关于 -->
        <section class="panel help-panel">
          <header class="panel-head">
            <h3 class="panel-title">帮助与关于</h3>
          </header>
          <div class="panel-body panel-body--flush">
            <button type="button" class="help-row" @click="openHelp">
              <Icon name="help" :size="15" />
              <span class="hr-main">
                <b>帮助与快捷键</b>
                <i>上手五步、快捷键与外观说明</i>
              </span>
              <Icon name="chevronRight" :size="14" />
            </button>
            <router-link class="help-row" :to="{ path: '/search', query: { panel: 'notifications' } }">
              <Icon name="bell" :size="15" />
              <span class="hr-main">
                <b>通知与未读</b>
                <i>待确认、被提及与审批结果</i>
              </span>
              <Icon name="chevronRight" :size="14" />
            </router-link>
            <div class="about">
              <span class="about-mark">He</span>
              <div class="about-txt">
                <b>Hesio 团队协作平台</b>
                <i>v1.0.0 · Vue 3 + Spring Boot · MySQL 8</i>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  gap: 20px;
}

.settings {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding-bottom: 8px;
}

.appearance {
  scroll-margin-top: 4px;
}

.ap-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.ap-now {
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
}

/* ----- 主题卡片 ----- */
.themes {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}

.theme-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  background: var(--bg-sunken);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease),
    box-shadow var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.theme-card:hover {
  border-color: var(--line-2);
  background: var(--bg-card-2);
}

.theme-card:active {
  transform: translateY(1px);
}

.theme-card.is-active {
  border-color: var(--brand);
  background: var(--bg-card-2);
  box-shadow: 0 0 0 1px var(--brand);
}

.theme-card:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}

.tc-preview {
  display: flex;
  height: 108px;
  border: 1px solid;
  border-radius: var(--r-md);
  overflow: hidden;
}

.tc-side {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 27%;
  padding: 9px 7px;
  border-right: 1px solid;
}

.tc-side b {
  display: block;
  width: 15px;
  height: 15px;
  margin-bottom: 4px;
  border-radius: 4px;
}

.tc-side i {
  display: block;
  height: 3px;
  border-radius: 2px;
}

.tc-side i:first-of-type {
  width: 68%;
}

.tc-side i:not(:first-of-type) {
  width: 86%;
}

.tc-main {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 9px 9px;
}

.tc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 14px;
  margin-bottom: 1px;
}

.tc-title {
  display: block;
  width: 42%;
  height: 5px;
  border-radius: 3px;
}

.tc-pill {
  display: block;
  width: 22px;
  height: 10px;
  border-radius: 4px;
}

.tc-card {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
  padding: 5px 7px;
  border: 1px solid;
  border-radius: 5px;
}

.tc-card--short {
  flex: 0 0 29px;
}

.tc-card i {
  display: block;
  height: 3px;
  border-radius: 2px;
}

.tc-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 0 2px 2px;
  min-width: 0;
}

.tc-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.tc-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--txt);
}

.tc-on {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--brand);
  white-space: nowrap;
}

.tc-hint {
  font-size: 11px;
  line-height: 1.45;
  color: var(--txt-3);
}

/* ----- 通用面板底部说明 ----- */
.panel-foot {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 11px 20px 12px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.panel-foot > svg {
  flex: 0 0 auto;
  margin-top: 3px;
}

.panel-foot code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-card-2);
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-2);
}

.panel-head + .panel-body + .panel-foot {
  flex: 1 1 auto;
}

/* ----- 下方三列 ----- */
.cols {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 20px;
  align-items: stretch;
}

.acc-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.acc-list {
  margin: 0;
  padding: 0;
}

.acc-list dt,
.acc-list dd {
  margin: 0;
}

.acc-list .kv-v {
  overflow-wrap: anywhere;
}

.acc-foot {
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.text-link {
  font-size: 12px;
  color: var(--txt-2);
  transition: color var(--dur-fast) var(--ease);
}

.text-link:hover {
  color: var(--brand);
}

/* ----- 快捷键 ----- */
.key-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.key-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  font-size: 12.5px;
  color: var(--txt-2);
}

.key-list li + li {
  border-top: 1px solid var(--hairline);
}

.kbd-group {
  display: inline-flex;
  gap: 5px;
  flex: 0 0 auto;
}

kbd {
  display: inline-block;
  min-width: 22px;
  padding: 2px 6px;
  text-align: center;
  border: 1px solid var(--line-2);
  border-bottom-width: 2px;
  border-radius: 5px;
  background: var(--bg-card-2);
  color: var(--txt);
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.5;
  white-space: nowrap;
}

.inline-kbd {
  min-width: 0;
  padding: 1px 5px;
  font-size: 10px;
  border-bottom-width: 2px;
}

/* ----- 帮助与关于 ----- */
.help-row {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  padding: 12px 20px;
  border-bottom: 1px solid var(--line);
  color: var(--txt-3);
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.help-row:hover {
  background: var(--bg-hover);
  color: var(--txt-2);
}

.hr-main {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.hr-main b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
}

.hr-main i {
  font-size: 11.5px;
  font-style: normal;
  color: var(--txt-3);
}

.about {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 14px 20px;
}

.about-mark {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  border-radius: var(--r-sm);
  background: var(--btn-solid);
  color: var(--txt-inverse);
  font-family: var(--font-mono);
  font-size: 11px;
}

.about-txt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.about-txt b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
}

.about-txt i {
  font-size: 11px;
  font-style: normal;
  color: var(--txt-3);
  line-height: 1.5;
}

@media (max-width: 1180px) {
  .themes {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .cols {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 900px) {
  .themes {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .cols {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* ----- FR-12 数据导出 / 备份 / 恢复 ----- */
.data-panel {
  scroll-margin-top: 4px;
}

.data-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.data-format-note {
  white-space: nowrap;
}

.data-scope {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
}

.data-label {
  font-size: 12px;
  color: var(--txt-3);
  white-space: nowrap;
}

.data-select {
  min-width: 240px;
  max-width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md, 8px);
  background: var(--bg-sunken);
  color: var(--txt);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.data-select:focus-visible {
  outline: 2px solid var(--accent-ring, var(--accent));
  outline-offset: 1px;
}

.data-select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.data-hint {
  font-size: 11.5px;
  color: var(--txt-3);
  line-height: 1.5;
}

.data-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.data-divider {
  width: 1px;
  height: 20px;
  margin: 0 2px;
  background: var(--line);
}

.data-restore-result {
  padding: 9px 12px;
  border: 1px dashed var(--line);
  border-radius: var(--r-md, 8px);
  background: var(--bg-sunken);
  font-size: 12px;
  line-height: 1.55;
  color: var(--txt-2, var(--txt-3));
}

.data-notes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0 0 0 16px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-3);
}

.data-notes b {
  color: var(--txt-2, var(--txt));
  font-weight: 600;
}

.data-notes code {
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 11px;
  color: var(--txt-2, var(--txt-3));
}

@media (max-width: 640px) {
  .data-select {
    min-width: 0;
    width: 100%;
  }
  .data-divider {
    display: none;
  }
}
</style>
