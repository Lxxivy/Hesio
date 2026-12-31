<script setup>
/**
 * 设置页：外观主题、账号信息、登录与安全、快捷键、帮助与关于。
 * - 主题：5 套配色（composables/theme.js），点击即生效并写入 localStorage 与 ?theme= 参数。
 * - 账号：展示当前登录用户（来自 GET /auth/me）；可编辑显示姓名/邮箱、退出登录。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import { THEMES, theme, setTheme } from '@/composables/theme'
import { useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'
import { listProjects } from '@/api/projects'
import {
  downloadProjectBackup,
  downloadProjectBackupPackage,
  downloadProjectCalendar,
  exportProject,
  restoreProjectBackup,
  restoreProjectBackupPackage,
} from '@/api/data'
import { changePassword, listSessions, revokeSession } from '@/api/auth'
import { createAiKey, deleteAiKey, listAiKeys, updateAiKey } from '@/api/aiKeys'

const route = useRoute()
const router = useRouter()
const { user, logout, updateProfile } = useAuth()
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

// ----- 登录与安全：登录设备管理 / 修改密码 -----
const securitySessions = ref([])
const securityLoading = ref(false)
const securityError = ref('')
const revokingId = ref('')
const passwordOpen = ref(false)
const passwordBusy = ref(false)
const passwordError = ref('')
const passwordForm = ref({ currentPassword: '', newPassword: '', confirmPassword: '' })
const passwordErrors = ref({})

// ----- 个人 AI 密钥库：仅当前账号可见，可保存多个 OpenAI 兼容服务 -----
const aiKeys = ref([])
const aiKeysLoading = ref(false)
const aiKeysError = ref('')
const aiKeyActionError = ref('')
const aiKeyDialogOpen = ref(false)
const aiKeyDialogMode = ref('create')
const aiKeySaving = ref(false)
const aiKeyDialogError = ref('')
const aiKeyErrors = ref({})
const aiKeyDeleteId = ref('')
const aiKeyDeleting = ref(false)
const aiKeyForm = ref(emptyAiKeyForm())

function emptyAiKeyForm() {
  return { id: '', name: '', baseUrl: '', model: '', apiKey: '' }
}

function resetAiKeyDialog() {
  aiKeyForm.value = emptyAiKeyForm()
  aiKeyErrors.value = {}
  aiKeyDialogError.value = ''
  aiKeyDeleteId.value = ''
}

async function loadAiKeys(options = {}) {
  const quiet = options.quiet === true
  if (!quiet) aiKeysLoading.value = true
  aiKeysError.value = ''
  try {
    const data = await listAiKeys({ silent: quiet || aiKeys.value.length > 0, loading: false })
    aiKeys.value = Array.isArray(data?.items) ? data.items : []
  } catch (error) {
    aiKeysError.value = error?.message || '个人 AI 密钥加载失败，请稍后重试'
  } finally {
    aiKeysLoading.value = false
  }
}

function openCreateAiKey() {
  resetAiKeyDialog()
  aiKeyDialogMode.value = 'create'
  aiKeyDialogOpen.value = true
}

function openEditAiKey(key) {
  resetAiKeyDialog()
  aiKeyDialogMode.value = 'edit'
  aiKeyForm.value = {
    id: key.id,
    name: key.name || '',
    baseUrl: key.baseUrl || '',
    model: key.model || '',
    apiKey: '',
  }
  aiKeyDialogOpen.value = true
}

function closeAiKeyDialog() {
  if (aiKeySaving.value) return
  aiKeyDialogOpen.value = false
  resetAiKeyDialog()
}

function validateAiKeyForm() {
  const form = aiKeyForm.value
  const errors = {}
  const name = String(form.name || '').trim()
  const baseUrl = String(form.baseUrl || '').trim()
  const model = String(form.model || '').trim()
  const apiKey = String(form.apiKey || '').trim()
  if (!name) errors.name = '请填写密钥名称'
  else if (name.length > 80) errors.name = '密钥名称不能超过 80 个字符'
  if (!baseUrl) errors.baseUrl = '请填写 API 地址'
  else {
    try {
      const parsed = new URL(baseUrl)
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol')
      if (baseUrl.length > 500) throw new Error('length')
    } catch {
      errors.baseUrl = '请输入以 http:// 或 https:// 开头的有效 API 地址'
    }
  }
  if (!model) errors.model = '请填写默认模型'
  else if (model.length > 200) errors.model = '模型名称不能超过 200 个字符'
  if (aiKeyDialogMode.value === 'create' && !apiKey) errors.apiKey = '请填写 API Key'
  else if (apiKey.length > 500) errors.apiKey = 'API Key 不能超过 500 个字符'
  aiKeyErrors.value = errors
  return {
    valid: Object.keys(errors).length === 0,
    name,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    model,
    apiKey,
  }
}

async function submitAiKey() {
  if (aiKeySaving.value) return
  const checked = validateAiKeyForm()
  if (!checked.valid) return
  const payload = { name: checked.name, baseUrl: checked.baseUrl, model: checked.model }
  if (checked.apiKey) payload.apiKey = checked.apiKey
  aiKeySaving.value = true
  aiKeyDialogError.value = ''
  try {
    if (aiKeyDialogMode.value === 'edit') {
      await updateAiKey(aiKeyForm.value.id, payload)
      notifySuccess(`已更新密钥「${checked.name}」`)
    } else {
      await createAiKey(payload)
      notifySuccess(`已保存密钥「${checked.name}」，可在 AI 设置或 AI 成员中绑定使用`)
    }
    aiKeyDialogOpen.value = false
    resetAiKeyDialog()
    await loadAiKeys({ quiet: true })
  } catch (error) {
    if (error?.code === 'ai_key_name_exists') {
      aiKeyErrors.value = { ...aiKeyErrors.value, name: '已有同名密钥，请换一个名称' }
    } else {
      aiKeyDialogError.value = error?.message || '保存失败，请稍后重试'
    }
  } finally {
    aiKeySaving.value = false
  }
}

async function confirmDeleteAiKey(key) {
  if (aiKeyDeleting.value) return
  aiKeyDeleting.value = true
  aiKeyActionError.value = ''
  try {
    await deleteAiKey(key.id)
    aiKeyDeleteId.value = ''
    notifySuccess(`已删除密钥「${key.name}」`)
    await loadAiKeys({ quiet: true })
  } catch (error) {
    aiKeyActionError.value = error?.message || '删除失败，请稍后重试'
  } finally {
    aiKeyDeleting.value = false
  }
}

function deviceLabel(agent) {
  const raw = String(agent || '').trim()
  if (!raw) return '未知设备'
  if (/Edg\//i.test(raw)) return 'Edge 浏览器'
  if (/Firefox\//i.test(raw)) return 'Firefox 浏览器'
  if (/Chrome\//i.test(raw)) return 'Chrome 浏览器'
  if (/Safari\//i.test(raw)) return 'Safari 浏览器'
  return raw.length > 36 ? `${raw.slice(0, 36)}…` : raw
}

function formatSessionTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return String(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function loadSecuritySessions() {
  securityLoading.value = true
  securityError.value = ''
  try {
    const data = await listSessions()
    securitySessions.value = Array.isArray(data?.items) ? data.items : []
  } catch (error) {
    securityError.value = error?.message || '登录设备加载失败，请稍后重试'
  } finally {
    securityLoading.value = false
  }
}

async function handleRevokeSession(session) {
  if (revokingId.value || !session?.id) return
  revokingId.value = session.id
  try {
    await revokeSession(session.id)
    notifySuccess('已退出该设备的登录')
  } catch (error) {
    notifyError(error)
  } finally {
    revokingId.value = ''
    await loadSecuritySessions()
  }
}

function resetPasswordDialog() {
  passwordForm.value = { currentPassword: '', newPassword: '', confirmPassword: '' }
  passwordErrors.value = {}
  passwordError.value = ''
}

function openPasswordDialog() {
  resetPasswordDialog()
  passwordOpen.value = true
  nextTick(() => document.getElementById('password-current')?.focus())
}

function closePasswordDialog() {
  if (passwordBusy.value) return
  passwordOpen.value = false
  resetPasswordDialog()
}

function validatePasswordForm() {
  const { currentPassword, newPassword, confirmPassword } = passwordForm.value
  const errors = {}
  if (!currentPassword) errors.currentPassword = '请输入当前密码'
  else if (currentPassword.length > 100) errors.currentPassword = '当前密码不能超过 100 个字符'
  if (!newPassword) errors.newPassword = '请输入新密码'
  else if (newPassword.length < 6 || newPassword.length > 100) errors.newPassword = '新密码长度需为 6–100 个字符'
  else if (newPassword === currentPassword) errors.newPassword = '新密码不能与当前密码相同'
  if (!confirmPassword) errors.confirmPassword = '请再次输入新密码'
  else if (confirmPassword !== newPassword) errors.confirmPassword = '两次输入的新密码不一致'
  passwordErrors.value = errors
  return Object.keys(errors).length === 0
}

async function submitPasswordChange() {
  if (passwordBusy.value) return
  passwordError.value = ''
  if (!validatePasswordForm()) return
  passwordBusy.value = true
  try {
    const { currentPassword, newPassword } = passwordForm.value
    const result = await changePassword({ currentPassword, newPassword })
    const revoked = Number(result?.revokedOtherSessions) || 0
    notifySuccess(revoked > 0 ? `密码已修改，已退出其他 ${revoked} 台设备` : '密码已修改')
    passwordBusy.value = false
    passwordOpen.value = false
    resetPasswordDialog()
    await loadSecuritySessions()
  } catch (error) {
    const next = { ...passwordErrors.value }
    if (Array.isArray(error?.details)) {
      for (const detail of error.details) {
        if (['currentPassword', 'newPassword', 'confirmPassword'].includes(detail?.path) && detail?.message) {
          next[detail.path] = detail.message
        }
      }
    }
    if (error?.code === 'invalid_current_password') next.currentPassword = error.message || '当前密码不正确'
    else if (error?.code === 'password_unchanged') next.newPassword = error.message || '新密码不能与当前密码相同'
    passwordErrors.value = next
    if (!next.currentPassword && !next.newPassword && !next.confirmPassword) {
      passwordError.value = error?.message || '修改密码失败，请稍后重试'
    }
  } finally {
    passwordBusy.value = false
  }
}

// ----- 个人资料：显示姓名 / 邮箱自助修改 -----
const profileOpen = ref(false)
const profileBusy = ref(false)
const profileError = ref('')
const profileForm = ref({ name: '', email: '' })
const profileErrors = ref({})

function resetProfileDialog() {
  profileForm.value = { name: '', email: '' }
  profileErrors.value = {}
  profileError.value = ''
}

function openProfileDialog() {
  resetProfileDialog()
  profileForm.value = { name: user.value?.name || '', email: user.value?.email || '' }
  profileOpen.value = true
  nextTick(() => document.getElementById('profile-name')?.focus())
}

function closeProfileDialog() {
  if (profileBusy.value) return
  profileOpen.value = false
  resetProfileDialog()
}

function validateProfileForm() {
  const name = profileForm.value.name.trim()
  const email = profileForm.value.email.trim()
  const errors = {}
  if (!name) errors.name = '请输入姓名'
  else if (name.length > 40) errors.name = '姓名不能超过 40 个字符'
  if (email && (email.length > 255 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) {
    errors.email = '邮箱格式不正确（留空表示不填写邮箱）'
  }
  profileErrors.value = errors
  return Object.keys(errors).length === 0
}

async function submitProfileChange() {
  if (profileBusy.value) return
  profileError.value = ''
  if (!validateProfileForm()) return
  profileBusy.value = true
  const previous = user.value || {}
  const name = profileForm.value.name.trim()
  const email = profileForm.value.email.trim()
  try {
    const updated = await updateProfile({ name, email: email || null })
    const nameChanged = updated?.name !== previous.name
    const emailChanged = (updated?.email || '') !== (previous.email || '')
    notifySuccess(nameChanged || emailChanged ? '个人资料已更新' : '个人资料没有变化')
    profileBusy.value = false
    profileOpen.value = false
    resetProfileDialog()
  } catch (error) {
    const next = { ...profileErrors.value }
    if (Array.isArray(error?.details)) {
      for (const detail of error.details) {
        if (['name', 'email'].includes(detail?.path) && detail?.message) next[detail.path] = detail.message
      }
    }
    if (error?.code === 'email_taken') next.email = error.message || '邮箱已被注册'
    profileErrors.value = next
    if (!next.name && !next.email) profileError.value = error?.message || '个人资料保存失败，请稍后重试'
  } finally {
    profileBusy.value = false
  }
}

// ----- FR-12 数据导出 / 备份 / 恢复 -----
const dataProjects = ref([])
const dataProjectId = ref(typeof route.query.project === 'string' ? route.query.project : '')
const dataBusy = ref('')
const restoreInput = ref(null)
const restorePackageInput = ref(null)
const selectedDataProject = computed(() => dataProjects.value.find((p) => p.id === dataProjectId.value) || null)
const canBackup = computed(() => selectedDataProject.value?.role === 'owner')
const dataScopeText = computed(() => {
  const p = selectedDataProject.value
  if (!p) return '当前账号暂无可导出的项目'
  if (p.role === 'owner') return '负责人：可导出 JSON / CSV，下载带审计日志的 JSON 备份与包含成果附件本体的 ZIP 备份包'
  if (p.role === 'member') return '成员：可导出 JSON / CSV；JSON 不含审计日志，JSON 备份与含附件备份包仅负责人可下载'
  return '只读成员：可导出 JSON / CSV；JSON 不含审计日志，备份仅负责人可下载'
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

async function handleCalendarExport() {
  const project = selectedDataProject.value
  if (!project || dataBusy.value) return
  dataBusy.value = 'calendar'
  try {
    const { blob, filename } = await downloadProjectCalendar(project.id)
    triggerBrowserDownload(blob, filename || `hesio-calendar-${fileStem(project)}.ics`)
    notifySuccess('已导出项目日历（.ics），可导入到日历应用')
  } catch (error) {
    notifyError(error)
  } finally {
    dataBusy.value = ''
  }
}

async function handleBackupPackage() {
  const project = selectedDataProject.value
  if (!project || dataBusy.value) return
  if (project.role !== 'owner') {
    notifyError('只有项目负责人可以下载含附件备份包')
    return
  }
  dataBusy.value = 'backup-package'
  try {
    const { blob, filename } = await downloadProjectBackupPackage(project.id)
    triggerBrowserDownload(blob, filename || `hesio-backup-package-${fileStem(project)}.zip`)
    notifySuccess('含附件备份包（ZIP）已生成并下载，请妥善保管备份文件')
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

function pickRestorePackageFile() {
  if (dataBusy.value) return
  restorePackageInput.value?.click()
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

async function handleRestorePackageFile(event) {
  const input = event.target
  const file = input?.files?.[0]
  if (!file || dataBusy.value) {
    if (input) input.value = ''
    return
  }
  if (file.size > 96 * 1024 * 1024) {
    notifyError('含附件备份包过大（上限 96 MB）')
    input.value = ''
    return
  }
  dataBusy.value = 'restore-package'
  try {
    const payload = await file.arrayBuffer()
    const data = await restoreProjectBackupPackage(payload)
    const restored = data?.restore?.restored || {}
    const skipped = Array.isArray(data?.restore?.skippedMembers) ? data.restore.skippedMembers.length : 0
    const skippedDepartmentRows = ['skippedDepartments', 'skippedDepartmentMembers', 'skippedDepartmentUndertakings', 'skippedDepartmentAssignments']
      .reduce((sum, key) => sum + (Array.isArray(data?.restore?.[key]) ? data.restore[key].length : 0), 0)
    const name = data?.project?.name || '未命名项目'
    notifySuccess(
      `已从含附件备份包恢复为新项目「${name}」：${restored.items ?? 0} 个事项、${restored.deliverableFiles ?? 0} 个成果附件、${restored.discussions ?? 0} 条讨论、${restored.canvasNodes ?? 0} 个画布节点` +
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
          : section === 'ai-keys'
            ? document.getElementById('settings-ai-keys')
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
  await loadSecuritySessions()
  await loadAiKeys()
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
          <span class="panel-note data-format-note">JSON / CSV / ZIP · 备份 SHA-256 校验</span>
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
              class="btn btn--sm data-export-calendar"
              :disabled="!dataProjectId || !!dataBusy"
              title="按事项截止日期导出 RFC 5545 日历文件，可导入日历应用；不含已取消事项"
              @click="handleCalendarExport"
            >
              <Icon name="file" :size="14" />
              {{ dataBusy === 'calendar' ? '正在生成日历…' : '导出项目日历（.ics）' }}
            </button>
            <button
              type="button"
              class="btn btn--sm btn--primary data-backup"
              :disabled="!canBackup || !!dataBusy"
              :title="canBackup ? '下载含审计日志与校验和的 JSON 备份（不含附件本体）' : '仅项目负责人可下载备份'"
              @click="handleBackup"
            >
              <Icon name="download" :size="14" />
              {{ dataBusy === 'backup' ? '正在生成备份…' : '下载备份（JSON，含审计）' }}
            </button>
            <button
              type="button"
              class="btn btn--sm btn--primary data-backup-package"
              :disabled="!canBackup || !!dataBusy"
              :title="canBackup ? '下载含成果附件文件本体的 ZIP 备份包' : '仅项目负责人可下载含附件备份包'"
              @click="handleBackupPackage"
            >
              <Icon name="download" :size="14" />
              {{ dataBusy === 'backup-package' ? '正在打包附件…' : '下载含附件备份包（ZIP）' }}
            </button>
            <span class="data-divider" aria-hidden="true"></span>
            <button
              type="button"
              class="btn btn--sm data-restore-btn"
              :disabled="!!dataBusy"
              @click="pickRestoreFile"
            >
              <Icon name="refresh" :size="14" />
              {{ dataBusy === 'restore' ? '正在恢复…' : '从 JSON 备份恢复…' }}
            </button>
            <button
              type="button"
              class="btn btn--sm data-restore-package-btn"
              :disabled="!!dataBusy"
              @click="pickRestorePackageFile"
            >
              <Icon name="refresh" :size="14" />
              {{ dataBusy === 'restore-package' ? '正在恢复附件包…' : '从含附件备份包恢复…' }}
            </button>
            <input
              ref="restoreInput"
              class="data-restore-input"
              type="file"
              accept=".json,application/json"
              hidden
              @change="handleRestoreFile"
            />
            <input
              ref="restorePackageInput"
              class="data-restore-package-input"
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed"
              hidden
              @change="handleRestorePackageFile"
            />
          </div>

          <div class="data-restore-result" aria-live="polite">
            <span v-if="dataBusy === 'restore'">正在校验备份并创建新项目，请稍候…</span>
            <span v-else-if="dataBusy === 'restore-package'">正在校验含附件备份包、恢复项目并保存附件，请稍候…</span>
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
              <b>JSON 备份</b>：仅项目负责人可下载，在项目 JSON 基础上附带审计日志与 SHA-256 校验和。它不包含成果附件的二进制文件，只保留附件登记信息；要从备份带走可下载的成果附件，请使用含附件备份包。
            </li>
            <li>
              <b>含附件备份包（ZIP）</b>：仅项目负责人可下载，包含 JSON 备份、部门承接/指派历史以及成果附件原始文件本体，并用 SHA-256 校验清单与每个附件。包文件上限 96 MB，单个附件上限 20 MB，全部附件合计上限 64 MB；缺失、损坏或超出限额的附件不会被静默跳过。
            </li>
            <li>
              <b>恢复规则</b>：JSON 备份须为 <code>hesio.backup.v1</code>（上限 8 MB）；含附件备份包须为 <code>hesio.backup.package.v1</code>（ZIP，上限 96 MB）。请保持下载的备份文件原样，损坏或校验和不匹配的备份会被拒绝。恢复只创建新项目，不覆盖既有项目；会分配新的项目键、事项与交付物 ID；原成员按用户名匹配到已有账号，未匹配的成员及其 AI 成员、委派会被跳过；部门承接与指派记录重新映射主键并保留当时的经理/执行成员快照，无法对应的孤立记录会跳过并在恢复结果中报告。恢复不包含通知、AI 抽取建议、AI 设置与钱包。
            </li>
          </ul>
        </div>
      </section>

      <!-- 个人 AI 密钥库：AI 设置与 AI 成员从当前账号的密钥中选用 -->
      <section id="settings-ai-keys" class="panel ai-keys-panel">
        <header class="panel-head ai-keys-head">
          <div class="ap-title ai-keys-title">
            <h3 class="panel-title">个人 AI 密钥</h3>
            <span class="ap-now">仅当前账号可见 · 可添加多个</span>
          </div>
          <div class="ai-keys-head-actions">
            <span v-if="aiKeys.length" class="panel-note">已保存 {{ aiKeys.length }} 个</span>
            <button
              type="button"
              class="btn btn--sm btn--primary ai-key-add"
              :disabled="aiKeysLoading"
              @click="openCreateAiKey"
            >
              <Icon name="plus" :size="14" />
              添加密钥
            </button>
          </div>
        </header>

        <div class="panel-body ai-keys-body">
          <p v-if="aiKeysError" class="ai-key-alert" role="alert">
            <span>{{ aiKeysError }}</span>
            <button type="button" class="ai-key-link" @click="loadAiKeys()">重新加载</button>
          </p>
          <p v-if="aiKeyActionError" class="ai-key-alert" role="alert">{{ aiKeyActionError }}</p>

          <div v-if="aiKeysLoading && !aiKeys.length" class="ai-key-state">
            <Icon name="refresh" :size="15" />
            正在载入你的密钥…
          </div>
          <div v-else-if="!aiKeys.length && !aiKeysError" class="ai-key-state ai-key-empty">
            <span class="ai-key-empty-icon"><Icon name="lock" :size="20" /></span>
            <div>
              <b>还没有个人 AI 密钥</b>
              <p>添加一个或多个 OpenAI 兼容服务的密钥，之后在 AI 设置和 AI 成员中按需选用。</p>
              <button type="button" class="btn btn--sm ai-key-empty-add" @click="openCreateAiKey">
                <Icon name="plus" :size="14" />
                添加第一个密钥
              </button>
            </div>
          </div>

          <div v-else class="ai-key-grid">
            <article
              v-for="key in aiKeys"
              :key="key.id"
              class="ai-key-card"
              :data-key-id="key.id"
            >
              <header class="ai-key-card-head">
                <span class="ai-key-icon"><Icon name="lock" :size="16" /></span>
                <div class="ai-key-name-wrap">
                  <b class="ai-key-name">{{ key.name }}</b>
                  <code class="ai-key-mask">{{ key.apiKeyMasked || '—' }}</code>
                </div>
              </header>

              <dl class="ai-key-facts">
                <div>
                  <dt>API 地址</dt>
                  <dd class="ai-key-url" :title="key.baseUrl">{{ key.baseUrl }}</dd>
                </div>
                <div>
                  <dt>默认模型</dt>
                  <dd><span class="ai-key-model">{{ key.model }}</span></dd>
                </div>
                <div>
                  <dt>最近更新</dt>
                  <dd>{{ formatSessionTime(key.updatedAt || key.createdAt) }}</dd>
                </div>
              </dl>

              <div v-if="aiKeyDeleteId === key.id" class="ai-key-confirm" role="alertdialog" :aria-label="`删除密钥 ${key.name}`">
                <p>删除后无法恢复；如果仍被 AI 设置或 AI 成员使用，需要先更换绑定。</p>
                <div class="ai-key-confirm-actions">
                  <button
                    type="button"
                    class="btn btn--sm ai-key-delete-danger"
                    :disabled="aiKeyDeleting"
                    @click="confirmDeleteAiKey(key)"
                  >
                    {{ aiKeyDeleting ? '正在删除…' : '确认删除' }}
                  </button>
                  <button
                    type="button"
                    class="btn btn--sm btn--ghost"
                    :disabled="aiKeyDeleting"
                    @click="aiKeyDeleteId = ''"
                  >
                    取消
                  </button>
                </div>
              </div>
              <footer v-else class="ai-key-card-foot">
                <button
                  type="button"
                  class="btn btn--sm btn--ghost ai-key-edit"
                  @click="openEditAiKey(key)"
                >
                  <Icon name="edit" :size="13" />
                  编辑
                </button>
                <button
                  type="button"
                  class="btn btn--sm btn--ghost ai-key-delete"
                  :disabled="aiKeyDeleting"
                  @click="aiKeyDeleteId = key.id; aiKeyActionError = ''"
                >
                  删除
                </button>
              </footer>
            </article>
          </div>
        </div>

        <footer class="panel-foot">
          <Icon name="info" :size="13" />
          <span>
            密钥会加密保存在服务端，列表只显示掩码，不会回显明文。使用个人密钥调用 AI 时由你的服务账户结算，不消耗 Hesio 官方 AI 额度；员工账号不能进入此页管理人类成员的密钥。
          </span>
        </footer>
      </section>

      <Teleport to="body">
        <div
          v-if="aiKeyDialogOpen"
          class="sec-dialog-backdrop"
          @click.self="closeAiKeyDialog"
        >
          <section
            class="sec-dialog ai-key-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-key-dialog-title"
            @keydown.esc="closeAiKeyDialog"
          >
            <header class="sec-dialog-head">
              <div class="sec-dialog-title">
                <span class="sec-dialog-icon"><Icon name="lock" :size="18" /></span>
                <div>
                  <h3 id="ai-key-dialog-title">{{ aiKeyDialogMode === 'edit' ? '编辑 AI 密钥' : '添加 AI 密钥' }}</h3>
                  <p>{{ aiKeyDialogMode === 'edit' ? '修改名称、地址或模型；不填写新 Key 则保留原密钥。' : '保存后可在 AI 设置或 AI 成员里选用这一项。' }}</p>
                </div>
              </div>
              <button
                type="button"
                class="sec-dialog-close"
                aria-label="关闭"
                :disabled="aiKeySaving"
                @click="closeAiKeyDialog"
              >
                <Icon name="x" :size="16" />
              </button>
            </header>

            <form class="sec-form" novalidate @submit.prevent="submitAiKey">
              <label class="sec-field" for="ai-key-name">
                <span class="sec-label">密钥名称</span>
                <input
                  id="ai-key-name"
                  v-model="aiKeyForm.name"
                  class="sec-input"
                  :class="{ 'has-error': aiKeyErrors.name }"
                  type="text"
                  maxlength="80"
                  autocomplete="off"
                  placeholder="例如：DeepSeek 工作账号 / 备用额度"
                  :disabled="aiKeySaving"
                />
                <span v-if="aiKeyErrors.name" class="sec-field-error">{{ aiKeyErrors.name }}</span>
              </label>

              <label class="sec-field" for="ai-key-base-url">
                <span class="sec-label">API 地址</span>
                <input
                  id="ai-key-base-url"
                  v-model="aiKeyForm.baseUrl"
                  class="sec-input"
                  :class="{ 'has-error': aiKeyErrors.baseUrl }"
                  type="url"
                  maxlength="500"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="https://api.deepseek.com/v1"
                  :disabled="aiKeySaving"
                />
                <span v-if="aiKeyErrors.baseUrl" class="sec-field-error">{{ aiKeyErrors.baseUrl }}</span>
                <span v-else class="sec-hint">支持 OpenAI 兼容协议的服务地址；DeepSeek 可填写 https://api.deepseek.com/v1</span>
              </label>

              <label class="sec-field" for="ai-key-model">
                <span class="sec-label">默认模型</span>
                <input
                  id="ai-key-model"
                  v-model="aiKeyForm.model"
                  class="sec-input"
                  :class="{ 'has-error': aiKeyErrors.model }"
                  type="text"
                  maxlength="200"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="例如：deepseek-chat"
                  :disabled="aiKeySaving"
                />
                <span v-if="aiKeyErrors.model" class="sec-field-error">{{ aiKeyErrors.model }}</span>
                <span v-else class="sec-hint">在 AI 设置中可临时改用其他模型；AI 成员未单独指定时使用这里填写的默认模型。</span>
              </label>

              <label class="sec-field" for="ai-key-secret">
                <span class="sec-label">API Key</span>
                <input
                  id="ai-key-secret"
                  v-model="aiKeyForm.apiKey"
                  class="sec-input"
                  :class="{ 'has-error': aiKeyErrors.apiKey }"
                  type="password"
                  maxlength="500"
                  autocomplete="new-password"
                  spellcheck="false"
                  :placeholder="aiKeyDialogMode === 'edit' ? '留空则保留原密钥' : '粘贴服务商提供的 API Key'"
                  :disabled="aiKeySaving"
                />
                <span v-if="aiKeyErrors.apiKey" class="sec-field-error">{{ aiKeyErrors.apiKey }}</span>
                <span v-else class="sec-hint">
                  {{ aiKeyDialogMode === 'edit' ? '出于安全考虑不回显明文；只有需要更换密钥时才填写。' : '只加密保存在服务端，保存后只显示掩码。' }}
                </span>
              </label>

              <p v-if="aiKeyDialogError" class="sec-form-error" role="alert">{{ aiKeyDialogError }}</p>

              <div class="sec-dialog-foot">
                <button
                  type="button"
                  class="btn btn--sm btn--ghost"
                  :disabled="aiKeySaving"
                  @click="closeAiKeyDialog"
                >
                  取消
                </button>
                <button type="submit" class="btn btn--sm btn--primary ai-key-submit" :disabled="aiKeySaving">
                  <Icon v-if="!aiKeySaving" name="check" :size="14" />
                  {{ aiKeySaving ? '正在保存…' : aiKeyDialogMode === 'edit' ? '保存修改' : '保存密钥' }}
                </button>
              </div>
            </form>
          </section>
        </div>
      </Teleport>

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
            <div class="acc-foot-actions">
              <button
                type="button"
                class="btn btn--sm btn--ghost"
                data-action="open-profile"
                :disabled="profileBusy || loggingOut"
                @click="openProfileDialog"
              >
                <Icon name="edit" :size="14" />
                编辑资料
              </button>
              <button
                type="button"
                class="btn btn--sm"
                :disabled="loggingOut"
                @click="handleLogout"
              >
                <Icon name="logout" :size="14" />
                {{ loggingOut ? '正在退出…' : '退出登录' }}
              </button>
            </div>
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

      <!-- 登录与安全（账户级，不属于某个项目） -->
      <section id="settings-security" class="panel security-panel" aria-labelledby="security-panel-title">
        <header class="panel-head sec-head">
          <div class="sec-heading">
            <h3 id="security-panel-title" class="panel-title">登录与安全</h3>
            <p class="sec-sub">管理仍可登录此账号的设备；修改密码后其他设备会立即退出。</p>
          </div>
          <div class="sec-head-actions">
            <button
              type="button"
              class="btn btn--sm btn--ghost"
              data-action="refresh-sessions"
              :disabled="securityLoading"
              @click="loadSecuritySessions"
            >
              <Icon name="refresh" :size="14" />
              {{ securityLoading ? '刷新中…' : '刷新设备' }}
            </button>
            <button
              type="button"
              class="btn btn--sm"
              data-action="open-password-dialog"
              @click="openPasswordDialog"
            >
              <Icon name="lock" :size="14" />
              修改密码
            </button>
          </div>
        </header>
        <div class="panel-body sec-body">
          <div v-if="securityLoading && !securitySessions.length" class="sec-state" role="status">
            正在读取登录设备…
          </div>
          <div v-else-if="securityError && !securitySessions.length" class="sec-state sec-state--error" role="alert">
            <span>{{ securityError }}</span>
            <button type="button" class="btn btn--sm btn--ghost" @click="loadSecuritySessions">重试</button>
          </div>
          <div v-else-if="!securitySessions.length" class="sec-state">
            暂无有效的登录设备。
          </div>
          <ul v-else class="sec-devices" aria-label="登录设备">
            <li
              v-for="item in securitySessions"
              :key="item.id"
              class="sec-device"
              :class="{ 'is-current': item.current }"
              :data-session-id="item.id"
            >
              <span class="sec-device-icon">
                <Icon :name="item.current ? 'lock' : 'user'" :size="17" />
              </span>
              <div class="sec-device-main">
                <div class="sec-device-title">
                  <b :title="item.userAgent || '未知设备'">{{ deviceLabel(item.userAgent) }}</b>
                  <span v-if="item.current" class="sec-badge sec-badge--current">当前设备</span>
                  <span v-else class="sec-badge">其他设备</span>
                </div>
                <div class="sec-device-meta">
                  <span>{{ item.ip || 'IP 未记录' }}</span>
                  <span>签发于 {{ formatSessionTime(item.createdAt) }}</span>
                  <span>有效至 {{ formatSessionTime(item.expiresAt) }}</span>
                </div>
              </div>
              <button
                v-if="!item.current"
                type="button"
                class="btn btn--sm btn--ghost sec-revoke"
                data-action="revoke-session"
                :disabled="Boolean(revokingId)"
                @click="handleRevokeSession(item)"
              >
                <Icon name="logout" :size="14" />
                {{ revokingId === item.id ? '正在退出…' : '退出该设备' }}
              </button>
            </li>
          </ul>
          <p v-if="securityError && securitySessions.length" class="sec-inline-error" role="alert">
            {{ securityError }}
          </p>
          <p class="sec-tip">
            <Icon name="info" :size="13" />
            <span>列表仅展示当前有效的登录设备，不显示会话令牌。要结束本设备的登录，请使用左侧「账号」卡片中的退出登录。</span>
          </p>
        </div>
      </section>
    </div>

    <Teleport to="body">
      <div v-if="profileOpen" class="sec-dialog-backdrop" @click.self="closeProfileDialog">
        <section
          class="sec-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="profile-dialog-title"
          data-dialog="edit-profile"
          @keydown.esc.stop="closeProfileDialog"
        >
          <header class="sec-dialog-head">
            <div class="sec-dialog-title">
              <span class="sec-dialog-icon"><Icon name="user" :size="18" /></span>
              <div>
                <h3 id="profile-dialog-title">编辑个人资料</h3>
                <p>修改你的显示姓名和联系邮箱；用户名与账号类型保持不变。</p>
              </div>
            </div>
            <button
              type="button"
              class="sec-dialog-close"
              aria-label="关闭编辑个人资料"
              :disabled="profileBusy"
              @click="closeProfileDialog"
            >
              <Icon name="x" :size="16" />
            </button>
          </header>
          <form class="sec-form" novalidate @submit.prevent="submitProfileChange">
            <div class="sec-field">
              <label class="sec-label" for="profile-name">姓名</label>
              <input
                id="profile-name"
                v-model="profileForm.name"
                class="sec-input"
                :class="{ 'has-error': profileErrors.name }"
                type="text"
                name="name"
                autocomplete="name"
                maxlength="40"
                placeholder="请输入姓名"
                :disabled="profileBusy"
                :aria-invalid="profileErrors.name ? 'true' : 'false'"
                aria-describedby="profile-name-error"
              />
              <p v-if="profileErrors.name" id="profile-name-error" class="sec-field-error" role="alert">
                {{ profileErrors.name }}
              </p>
            </div>
            <div class="sec-field">
              <label class="sec-label" for="profile-email">邮箱</label>
              <input
                id="profile-email"
                v-model="profileForm.email"
                class="sec-input"
                :class="{ 'has-error': profileErrors.email }"
                type="email"
                name="email"
                autocomplete="email"
                maxlength="255"
                placeholder="可留空"
                :disabled="profileBusy"
                :aria-invalid="profileErrors.email ? 'true' : 'false'"
                aria-describedby="profile-email-hint profile-email-error"
              />
              <p id="profile-email-hint" class="sec-hint">修改邮箱后将使用新邮箱登录，旧邮箱不再有效；留空表示清除邮箱。</p>
              <p v-if="profileErrors.email" id="profile-email-error" class="sec-field-error" role="alert">
                {{ profileErrors.email }}
              </p>
            </div>
            <p v-if="profileError" class="sec-form-error" role="alert">{{ profileError }}</p>
            <div class="sec-dialog-note">
              <Icon name="info" :size="14" />
              <span>更改姓名会同步用于头像的姓名首字及 @ 提及简称；已有登录设备不会被退出。</span>
            </div>
            <footer class="sec-dialog-foot">
              <button
                type="button"
                class="btn btn--sm btn--ghost"
                data-action="cancel-profile"
                :disabled="profileBusy"
                @click="closeProfileDialog"
              >
                取消
              </button>
              <button
                type="submit"
                class="btn btn--sm"
                data-action="submit-profile"
                :disabled="profileBusy"
              >
                <Icon name="edit" :size="14" />
                {{ profileBusy ? '正在保存…' : '保存资料' }}
              </button>
            </footer>
          </form>
        </section>
      </div>
      <div v-if="passwordOpen" class="sec-dialog-backdrop" @click.self="closePasswordDialog">
        <section
          class="sec-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="password-dialog-title"
          data-dialog="change-password"
          @keydown.esc.stop="closePasswordDialog"
        >
          <header class="sec-dialog-head">
            <div class="sec-dialog-title">
              <span class="sec-dialog-icon"><Icon name="lock" :size="18" /></span>
              <div>
                <h3 id="password-dialog-title">修改登录密码</h3>
                <p>修改成功后仅保留当前设备，其他设备需用新密码重新登录。</p>
              </div>
            </div>
            <button
              type="button"
              class="sec-dialog-close"
              aria-label="关闭修改密码"
              :disabled="passwordBusy"
              @click="closePasswordDialog"
            >
              <Icon name="x" :size="16" />
            </button>
          </header>
          <form class="sec-form" novalidate @submit.prevent="submitPasswordChange">
            <div class="sec-field">
              <label class="sec-label" for="password-current">当前密码</label>
              <input
                id="password-current"
                v-model="passwordForm.currentPassword"
                class="sec-input"
                :class="{ 'has-error': passwordErrors.currentPassword }"
                type="password"
                name="currentPassword"
                autocomplete="current-password"
                maxlength="100"
                placeholder="请输入当前密码"
                :disabled="passwordBusy"
                :aria-invalid="passwordErrors.currentPassword ? 'true' : 'false'"
                aria-describedby="password-current-error"
              />
              <p v-if="passwordErrors.currentPassword" id="password-current-error" class="sec-field-error" role="alert">
                {{ passwordErrors.currentPassword }}
              </p>
            </div>
            <div class="sec-field">
              <label class="sec-label" for="password-new">新密码</label>
              <input
                id="password-new"
                v-model="passwordForm.newPassword"
                class="sec-input"
                :class="{ 'has-error': passwordErrors.newPassword }"
                type="password"
                name="newPassword"
                autocomplete="new-password"
                maxlength="100"
                placeholder="6–100 个字符"
                :disabled="passwordBusy"
                :aria-invalid="passwordErrors.newPassword ? 'true' : 'false'"
                aria-describedby="password-new-hint password-new-error"
              />
              <p id="password-new-hint" class="sec-hint">建议混合使用字母、数字与符号，且不要与当前密码相同。</p>
              <p v-if="passwordErrors.newPassword" id="password-new-error" class="sec-field-error" role="alert">
                {{ passwordErrors.newPassword }}
              </p>
            </div>
            <div class="sec-field">
              <label class="sec-label" for="password-confirm">确认新密码</label>
              <input
                id="password-confirm"
                v-model="passwordForm.confirmPassword"
                class="sec-input"
                :class="{ 'has-error': passwordErrors.confirmPassword }"
                type="password"
                name="confirmPassword"
                autocomplete="new-password"
                maxlength="100"
                placeholder="请再次输入新密码"
                :disabled="passwordBusy"
                :aria-invalid="passwordErrors.confirmPassword ? 'true' : 'false'"
                aria-describedby="password-confirm-error"
              />
              <p v-if="passwordErrors.confirmPassword" id="password-confirm-error" class="sec-field-error" role="alert">
                {{ passwordErrors.confirmPassword }}
              </p>
            </div>
            <p v-if="passwordError" class="sec-form-error" role="alert">{{ passwordError }}</p>
            <div class="sec-dialog-note">
              <Icon name="info" :size="14" />
              <span>修改密码后，已登录的其他设备会被立即撤销；当前设备保持登录。</span>
            </div>
            <footer class="sec-dialog-foot">
              <button
                type="button"
                class="btn btn--sm btn--ghost"
                data-action="cancel-password"
                :disabled="passwordBusy"
                @click="closePasswordDialog"
              >
                取消
              </button>
              <button
                type="submit"
                class="btn btn--sm"
                data-action="submit-password"
                :disabled="passwordBusy"
              >
                <Icon name="lock" :size="14" />
                {{ passwordBusy ? '正在保存…' : '确认修改密码' }}
              </button>
            </footer>
          </form>
        </section>
      </div>
    </Teleport>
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

.acc-foot-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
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

/* ----- 登录与安全：设备列表 ----- */
.security-panel {
  width: 100%;
  overflow: hidden;
}

.sec-head {
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 20px;
}

.sec-heading {
  flex: 1 1 280px;
  min-width: 0;
}

.sec-heading .panel-title {
  margin: 0 0 4px;
}

.sec-sub {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--txt-3);
}

.sec-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.sec-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sec-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 26px 16px;
  border: 1px dashed var(--line);
  border-radius: var(--r-lg);
  color: var(--txt-3);
  font-size: 12.5px;
  line-height: 1.6;
  text-align: center;
}

.sec-state--error {
  color: var(--warn-fg);
  border-color: var(--warn-line);
  background: var(--warn-bg);
}

.sec-devices {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.sec-device {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
}

.sec-device.is-current {
  border-color: var(--brand);
  background: var(--brand-soft);
}

.sec-device-icon {
  flex: 0 0 34px;
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  color: var(--brand);
  background: var(--brand-soft);
}

.sec-device.is-current .sec-device-icon {
  background: var(--bg-card);
}

.sec-device-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sec-device-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 7px;
}

.sec-device-title b {
  color: var(--txt);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.sec-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--bg-card-2);
  color: var(--txt-3);
  font-size: 10.5px;
  line-height: 1.6;
  white-space: nowrap;
}

.sec-badge--current {
  border-color: var(--brand);
  background: var(--bg-card);
  color: var(--brand);
  font-weight: 600;
}

.sec-device-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 3px 12px;
  color: var(--txt-3);
  font-size: 11px;
  line-height: 1.5;
}

.sec-revoke {
  flex: 0 0 auto;
  color: var(--warn-fg);
}

.sec-revoke:hover:not(:disabled) {
  border-color: var(--warn-line);
  background: var(--warn-bg);
}

.sec-inline-error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--warn-line);
  border-radius: 8px;
  background: var(--warn-bg);
  color: var(--warn-fg);
  font-size: 12px;
  line-height: 1.5;
}

.sec-tip {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  color: var(--txt-3);
  font-size: 11.5px;
  line-height: 1.6;
}

.sec-tip > svg {
  flex: 0 0 auto;
  margin-top: 2px;
}

/* ----- 登录与安全：修改密码弹层（Teleport 到 body） ----- */
.sec-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  overflow-y: auto;
  background: rgba(4, 8, 14, 0.62);
  backdrop-filter: blur(3px);
}

.sec-dialog {
  width: min(480px, 100%);
  max-height: calc(100vh - 40px);
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--bg-card);
  color: var(--txt);
  box-shadow: var(--shadow-pop);
}

.sec-dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 20px 22px 14px;
  border-bottom: 1px solid var(--line);
}

.sec-dialog-title {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  min-width: 0;
}

.sec-dialog-icon {
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  color: var(--brand);
  background: var(--brand-soft);
}

.sec-dialog-title h3 {
  margin: 0 0 4px;
  color: var(--txt);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
}

.sec-dialog-title p {
  margin: 0;
  color: var(--txt-3);
  font-size: 12px;
  line-height: 1.55;
}

.sec-dialog-close {
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--txt-3);
  cursor: pointer;
}

.sec-dialog-close:hover:not(:disabled) {
  border-color: var(--line);
  background: var(--bg-card-2);
  color: var(--txt);
}

.sec-dialog-close:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.sec-form {
  display: flex;
  flex-direction: column;
  gap: 13px;
  padding: 16px 22px 20px;
}

.sec-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sec-label {
  color: var(--txt);
  font-size: 12px;
  font-weight: 600;
}

.sec-input {
  box-sizing: border-box;
  width: 100%;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg-sunken);
  color: var(--txt);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.sec-input::placeholder {
  color: var(--txt-3);
  opacity: 0.8;
}

.sec-input:focus {
  outline: none;
  border-color: var(--brand);
  box-shadow: 0 0 0 3px var(--brand-soft);
}

.sec-input.has-error {
  border-color: var(--warn-line);
  background: var(--warn-bg);
}

.sec-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.sec-hint {
  margin: 0;
  color: var(--txt-3);
  font-size: 11px;
  line-height: 1.5;
}

.sec-field-error {
  margin: 0;
  color: var(--warn-fg);
  font-size: 11.5px;
  line-height: 1.5;
}

.sec-form-error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--warn-line);
  border-radius: 8px;
  background: var(--warn-bg);
  color: var(--warn-fg);
  font-size: 12px;
  line-height: 1.5;
}

.sec-dialog-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--txt-3);
  font-size: 11.5px;
  line-height: 1.55;
}

.sec-dialog-note > svg {
  flex: 0 0 auto;
  margin-top: 2px;
}

.sec-dialog-foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 2px;
}

/* ----- 个人 AI 密钥库 ----- */
.ai-keys-panel {
  scroll-margin-top: 4px;
}

.ai-keys-head {
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 20px;
}

.ai-keys-title {
  flex-wrap: wrap;
}

.ai-keys-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.ai-keys-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ai-keys-state,
.ai-key-alert {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--warn-line);
  border-radius: var(--r-md, 8px);
  background: var(--warn-bg);
  color: var(--warn-fg);
  font-size: 12px;
  line-height: 1.55;
}

.ai-key-alert {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}

.ai-key-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}

.ai-keys-body > .ai-key-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 26px 16px;
  border: 1px dashed var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
  color: var(--txt-3);
  text-align: left;
}

.ai-key-empty {
  justify-content: flex-start !important;
  gap: 14px !important;
  padding: 20px 22px !important;
}

.ai-key-empty-icon {
  flex: 0 0 42px;
  width: 42px;
  height: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  background: var(--brand-soft);
  color: var(--brand);
}

.ai-key-empty b {
  display: block;
  color: var(--txt);
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 4px;
}

.ai-key-empty p {
  margin: 0 0 11px;
  color: var(--txt-3);
  font-size: 12px;
  line-height: 1.6;
}

.ai-key-empty-add {
  color: var(--brand);
}

.ai-key-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.ai-key-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
  overflow: hidden;
  transition: border-color var(--dur-fast, 0.15s) ease;
}

.ai-key-card:hover {
  border-color: var(--line-2, var(--brand));
}

.ai-key-card-head {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 14px 15px 11px;
  min-width: 0;
}

.ai-key-icon {
  flex: 0 0 34px;
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: var(--brand-soft);
  color: var(--brand);
}

.ai-key-name-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  min-width: 0;
}

.ai-key-name {
  max-width: 100%;
  color: var(--txt);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.ai-key-mask {
  max-width: 100%;
  padding: 2px 7px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--bg-card);
  color: var(--txt-2, var(--txt-3));
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 11px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.ai-key-facts {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 0;
  padding: 3px 15px 12px;
}

.ai-key-facts > div {
  display: grid;
  grid-template-columns: 66px minmax(0, 1fr);
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.ai-key-facts dt {
  margin: 0;
  color: var(--txt-3);
  font-size: 11px;
  line-height: 1.55;
}

.ai-key-facts dd {
  min-width: 0;
  margin: 0;
  color: var(--txt-2, var(--txt));
  font-size: 11.5px;
  line-height: 1.55;
}

.ai-key-url {
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 11px !important;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-key-model {
  display: inline-block;
  max-width: 100%;
  padding: 0 6px;
  border-radius: 4px;
  background: var(--bg-card-2, var(--bg-card));
  color: var(--txt);
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.ai-key-card-foot {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-top: auto;
  padding: 8px 10px;
  border-top: 1px solid var(--line);
  background: var(--bg-card-2, var(--bg-card));
}

.ai-key-card-foot .btn {
  padding: 4px 8px;
  font-size: 11.5px;
}

.ai-key-delete:hover:not(:disabled) {
  border-color: var(--warn-line);
  background: var(--warn-bg);
  color: var(--warn-fg);
}

.ai-key-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: auto;
  padding: 10px 12px;
  border-top: 1px solid var(--warn-line);
  background: var(--warn-bg);
}

.ai-key-confirm p {
  margin: 0;
  color: var(--warn-fg);
  font-size: 11.5px;
  line-height: 1.55;
}

.ai-key-confirm-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.ai-key-delete-danger {
  border-color: var(--warn-line);
  background: var(--warn-fg);
  color: var(--bg-card);
}

.ai-key-delete-danger:hover:not(:disabled) {
  opacity: 0.88;
}

.ai-key-dialog {
  width: min(510px, 100%);
}

.ai-key-dialog .sec-input {
  font-family: inherit;
}

.ai-key-dialog #ai-key-base-url,
.ai-key-dialog #ai-key-model,
.ai-key-dialog #ai-key-secret {
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 12px;
}

@media (max-width: 640px) {
  .data-select {
    min-width: 0;
    width: 100%;
  }
  .data-divider {
    display: none;
  }
  .sec-head-actions {
    width: 100%;
  }
  .sec-head-actions .btn {
    flex: 1 1 auto;
    justify-content: center;
  }
  .sec-device {
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .sec-device-main {
    flex: 1 1 calc(100% - 46px);
  }
  .sec-revoke {
    margin-left: 46px;
  }
  .sec-dialog-backdrop {
    align-items: flex-start;
    padding: 12px;
  }
  .sec-dialog {
    max-height: calc(100vh - 24px);
  }
  .sec-dialog-head,
  .sec-form {
    padding-left: 16px;
    padding-right: 16px;
  }
  .ai-key-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ai-keys-head-actions {
    width: 100%;
  }
  .ai-key-add {
    flex: 1 1 auto;
    justify-content: center;
  }
  .ai-key-empty {
    align-items: flex-start;
    padding: 16px !important;
  }
}
</style>
