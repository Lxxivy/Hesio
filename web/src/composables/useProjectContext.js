/**
 * 当前项目上下文。
 *
 * 项目工作区、项目资料以及讨论 / AI / 部门 / 成员等跨项目功能共用同一个
 * “当前项目”。按用户分别保存在本机，刷新或切换功能后仍停在同一项目；
 * 这里只记录项目 ID，权限与项目是否存在始终以服务端返回为准。
 */
import { ref } from 'vue'

const STORAGE_PREFIX = 'hesio.project-context.v1:'
const activeProjectId = ref('')
let boundUser = ''
let restored = false

function readStored(userId) {
  if (!userId || typeof window === 'undefined') return ''
  try {
    return String(window.localStorage.getItem(`${STORAGE_PREFIX}${encodeURIComponent(userId)}`) || '').trim()
  } catch {
    return ''
  }
}

function writeStored(userId, projectId) {
  if (!userId || typeof window === 'undefined') return
  try {
    const key = `${STORAGE_PREFIX}${encodeURIComponent(userId)}`
    if (projectId) window.localStorage.setItem(key, projectId)
    else window.localStorage.removeItem(key)
  } catch {
    // 无痕模式或存储被禁用时，当前页面会话内仍然有效。
  }
}

export function useProjectContext() {
  /** 在登录态确定后恢复该用户的当前项目；重复调用不会冲掉本页刚选的项目。 */
  function restoreForUser(userId) {
    const id = String(userId || '')
    if (restored && id === boundUser) return activeProjectId.value
    boundUser = id
    restored = true
    activeProjectId.value = readStored(id)
    return activeProjectId.value
  }

  function selectProject(projectId) {
    const id = String(projectId || '').trim()
    if (!id || id === activeProjectId.value) return
    activeProjectId.value = id
    writeStored(boundUser, id)
  }

  function clearProject() {
    activeProjectId.value = ''
    writeStored(boundUser, '')
  }

  return { activeProjectId, restoreForUser, selectProject, clearProject }
}
