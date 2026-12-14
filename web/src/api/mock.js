/**
 * mock 模式适配器 —— 把 src/mock/data.js 的演示数据转换为 API 契约形状，
 * 并在内存中模拟写操作，保证 12 屏在 VITE_API_MODE=mock 下仍可演示。
 *
 * 该文件只会在 mock 模式被 api/request.js 动态 import，不进入 live 首屏包。
 * 响应形状尽量对齐 server/src/types.ts；服务端尚未定稿的写操作返回值为 mock 约定，
 * 视图层应以「调用后重新拉取」为主，不依赖具体返回字段。
 */
import {
  currentUser as mockCurrentUser,
  projects as mockProjects,
  stageWindow,
  milestones as mockMilestones,
  items as mockItems,
  discussions as mockDiscussions,
  changeRequests as mockChangeRequests,
  contributionRows as mockContributionRows,
  notifications as mockNotifications,
  searchResults as mockSearchResults,
  auditLog as mockAuditLog,
} from '@/mock/data'
import { ApiError } from './errors'

const YEAR = 2025
const NOW = '2025-11-19T12:00:00.000Z'
const DEFAULT_PASSWORD = 'demo1234'

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

const clone = (value) => JSON.parse(JSON.stringify(value))

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const pad2 = (value) => String(value).padStart(2, '0')

function parseDateOnly(value) {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const matched = /^(\d{1,2})-(\d{1,2})$/.exec(String(value))
  return matched ? `${YEAR}-${pad2(matched[1])}-${pad2(matched[2])}` : null
}

/** '11-18 09:42' / '昨天 17:00' / '10 分钟前' → ISO8601（演示时间轴固定为 2025-11-19）。 */
function isoFromAt(value) {
  const text = String(value || '').trim()
  const exact = /^(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(text)
  if (exact) {
    return `${YEAR}-${exact[1]}-${exact[2]}T${exact[3]}:${exact[4]}:00.000Z`
  }
  const yesterday = /^昨天\s+(\d{2}):(\d{2})$/.exec(text)
  if (yesterday) {
    return `2025-11-18T${yesterday[1]}:${yesterday[2]}:00.000Z`
  }
  const minutesAgo = /^(\d+)\s*分钟前$/.exec(text)
  if (minutesAgo) {
    return new Date(Date.parse(NOW) - Number(minutesAgo[1]) * 60000).toISOString()
  }
  const hoursAgo = /^(\d+)\s*小时前$/.exec(text)
  if (hoursAgo) {
    return new Date(Date.parse(NOW) - Number(hoursAgo[1]) * 3600000).toISOString()
  }
  return NOW
}

function addDays(dateOnly, days) {
  const date = new Date(`${dateOnly}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + Number(days || 0))
  return date.toISOString()
}

function badRequest(message, details = null) {
  return new ApiError({ status: 400, code: 'validation_error', message, details })
}

function unauthorized(message = '登录已失效，请重新登录') {
  return new ApiError({ status: 401, code: 'unauthorized', message })
}

function forbidden(message = '当前角色无权执行此操作') {
  return new ApiError({ status: 403, code: 'forbidden', message })
}

function notFound(message = '资源不存在') {
  return new ApiError({ status: 404, code: 'not_found', message })
}

function conflict(message) {
  return new ApiError({ status: 409, code: 'conflict', message })
}

function requireText(value, field) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw badRequest(`${field}不能为空`, [{ path: field, message: `${field}不能为空` }])
  return text
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/* ------------------------------------------------------------------ *
 * 用户
 * ------------------------------------------------------------------ */

const USERS = [
  { id: 'u-chen', name: '陈晓豪', shortName: '陈', username: 'chen', email: 'chen.xh@hesio.team', type: 'human', title: '项目负责人', avatarColor: '#4F46E5' },
  { id: 'u-li', name: '李思远', shortName: '李', username: 'li', email: 'li.sy@hesio.team', type: 'human', title: '前端工程师', avatarColor: '#0EA5E9' },
  { id: 'u-zhou', name: '周迟', shortName: '周', username: 'zhou', email: 'zhou.c@hesio.team', type: 'human', title: '设计负责人', avatarColor: '#8B5CF6' },
  { id: 'u-lin', name: '林夏', shortName: '林', username: 'lin', email: 'lin.x@hesio.team', type: 'human', title: '测试负责人', avatarColor: '#10B981' },
  { id: 'u-wang', name: '王梓涵', shortName: '王', username: 'wang', email: 'wang.zh@hesio.team', type: 'human', title: '后端工程师', avatarColor: '#F59E0B' },
  { id: 'u-zhao', name: '赵敏', shortName: '赵', username: 'zhao', email: 'zhao.m@hesio.team', type: 'human', title: '观察者', avatarColor: '#64748B' },
  { id: 'u-agent-he', name: 'He 助手', shortName: 'He', username: 'agent-he', email: null, type: 'agent', title: 'AI 协作成员', avatarColor: '#5B8C6E' },
].map((user) => ({ ...user, createdAt: '2025-10-01T00:00:00.000Z' }))

const USERS_BY_ID = new Map(USERS.map((user) => [user.id, user]))
const USERS_BY_USERNAME = new Map(USERS.map((user) => [user.username.toLowerCase(), user]))
const USERS_BY_NAME = new Map(USERS.map((user) => [user.name, user]))
const USERS_BY_SHORT = new Map(USERS.map((user) => [user.shortName, user]))

function resolveUser(value) {
  if (!value) return null
  if (typeof value === 'object') return resolveUser(value.id || value.name)
  return USERS_BY_ID.get(value) || USERS_BY_NAME.get(value) || USERS_BY_SHORT.get(value) || null
}

function toUserRef(user) {
  if (!user) return null
  return { id: user.id, name: user.name, shortName: user.shortName }
}

/* ------------------------------------------------------------------ *
 * 项目 / 阶段 / 成员
 * ------------------------------------------------------------------ */

const STAGE_KEYS = {
  需求: 'requirements',
  设计: 'design',
  开发: 'development',
  测试: 'testing',
  发布: 'release',
  筹备: 'prep',
  宣讲: 'talk',
  面试: 'interview',
  录用: 'offer',
  调研: 'research',
  规范: 'spec',
  落地: 'rollout',
}

const PROJECT_META = {
  hesio: {
    key: 'HE',
    startDate: '2025-11-08',
    dueDate: '2025-12-01',
    stageDates: [
      ['2025-11-08', '2025-11-14'],
      ['2025-11-14', '2025-11-20'],
      ['2025-11-20', '2025-11-26'],
      ['2025-11-26', '2025-11-29'],
      ['2025-11-29', '2025-12-01'],
    ],
  },
  campus: {
    key: 'CMP',
    startDate: '2025-11-10',
    dueDate: '2025-12-20',
    stageDates: [
      ['2025-11-10', '2025-11-16'],
      ['2025-11-16', '2025-11-23'],
      ['2025-11-23', '2025-12-07'],
      ['2025-12-07', '2025-12-20'],
    ],
  },
  ds: {
    key: 'DS',
    startDate: '2025-10-20',
    dueDate: '2025-12-10',
    stageDates: [
      ['2025-10-20', '2025-11-05'],
      ['2025-11-05', '2025-11-25'],
      ['2025-11-25', '2025-12-10'],
    ],
  },
}

const state = {
  projects: [],
  items: [],
  discussions: [],
  changes: [],
  contributions: [],
  notifications: [],
  audit: [],
  delegations: [],
}

const session = { userId: null, autoAuth: false }

let delegationSeq = 0
let discussionSeq = 4
let auditSeq = mockAuditLog.length + 100

const DEFAULT_USER = USERS_BY_NAME.get(mockCurrentUser.name) || USERS[0]

function currentUserDto() {
  if (session.userId) return USERS_BY_ID.get(session.userId) || null
  if (session.autoAuth) return DEFAULT_USER
  return null
}

function requireUser() {
  const user = currentUserDto()
  if (!user) throw unauthorized()
  return user
}

function buildStages(project) {
  const meta = PROJECT_META[project.id] || {}
  const dates = meta.stageDates || []
  return (project.stages || []).map((name, index) => ({
    id: `${project.id}-${STAGE_KEYS[name] || index}`,
    key: STAGE_KEYS[name] || `stage-${index}`,
    name,
    order: index,
    startDate: dates[index] ? dates[index][0] : null,
    endDate: dates[index] ? dates[index][1] : null,
  }))
}

function buildMembers(project) {
  const meta = PROJECT_META[project.id] || {}
  const seen = new Set()
  const members = []
  ;(project.members || []).forEach((shortName) => {
    const user = USERS_BY_SHORT.get(shortName)
    if (!user || seen.has(user.id)) return
    seen.add(user.id)
    members.push({
      user,
      role: members.length === 0 ? 'owner' : 'member',
      joinedAt: `${meta.startDate || '2025-11-01'}T00:00:00.000Z`,
    })
  })
  if (project.id === 'hesio') {
    const agent = USERS_BY_ID.get('u-agent-he')
    if (agent && !seen.has(agent.id)) {
      seen.add(agent.id)
      members.push({ user: agent, role: 'member', joinedAt: '2025-11-10T00:00:00.000Z' })
    }
    const viewer = USERS_BY_ID.get('u-zhao')
    if (viewer && !seen.has(viewer.id)) {
      members.push({ user: viewer, role: 'viewer', joinedAt: '2025-11-12T00:00:00.000Z' })
    }
  }
  return members
}

state.projects = mockProjects.map((project) => {
  const meta = PROJECT_META[project.id] || {}
  return {
    id: project.id,
    key: meta.key || project.id.toUpperCase(),
    name: project.name,
    goal: project.goal || null,
    color: project.color || null,
    status: 'active',
    startDate: meta.startDate || null,
    dueDate: meta.dueDate || null,
    createdAt: `${meta.startDate || '2025-11-01'}T00:00:00.000Z`,
    updatedAt: NOW,
    stages: buildStages(project),
    members: buildMembers(project),
    currentStageName: project.currentStage || null,
  }
})

function roleFor(project, user) {
  if (!project || !user) return null
  const member = project.members.find((entry) => entry.user.id === user.id)
  return member ? member.role : null
}

function findProject(value) {
  if (!value) return null
  if (typeof value === 'object') return findProject(value.id || value.projectId)
  return state.projects.find((project) => project.id === value || project.key === value || project.name === value) || null
}

function requireProject(value, user) {
  const project = findProject(value)
  if (!project) throw notFound('项目不存在')
  if (!roleFor(project, user)) throw forbidden('无权访问该项目')
  return project
}

function findStage(project, value) {
  if (!project || !value) return null
  if (typeof value === 'object') return findStage(project, value.id || value.name)
  return project.stages.find((stage) => stage.id === value || stage.name === value || stage.key === value) || null
}

function currentStage(project) {
  return project.stages.find((stage) => stage.name === project.currentStageName) || project.stages[0] || null
}

function toProjectSummary(project, user) {
  const role = roleFor(project, user)
  if (!role) return null
  return {
    id: project.id,
    key: project.key,
    name: project.name,
    goal: project.goal,
    color: project.color,
    status: project.status,
    role,
    currentStage: currentStage(project),
    startDate: project.startDate,
    dueDate: project.dueDate,
    memberCount: project.members.length,
    itemCount: state.items.filter((item) => item.projectId === project.id).length,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }
}

function toProjectDetail(project, user) {
  return {
    ...toProjectSummary(project, user),
    stages: project.stages,
    members: project.members,
  }
}

/* ------------------------------------------------------------------ *
 * 事项
 * ------------------------------------------------------------------ */

function mapItemType(value) {
  return { 任务: 'task', 问题: 'task', 决策: 'decision', task: 'task', milestone: 'milestone', decision: 'decision' }[value] || 'task'
}

function mapDeliverableStatus(value) {
  return { review: 'submitted', done: 'accepted', submitted: 'submitted', accepted: 'accepted', draft: 'draft', rejected: 'rejected' }[value] || 'submitted'
}

function toItemRef(item) {
  if (!item) return null
  return { id: item.id, code: item.code, title: item.title, status: item.status, type: item.type }
}

function buildItem(raw, index) {
  const project = findProject(raw.projectId)
  const stage = findStage(project, raw.stage)
  const owner = resolveUser(raw.owner)
  const reviewer = resolveUser(raw.reviewer)
  const acceptance = (raw.acceptance || []).map((entry, order) => ({
    id: `${raw.code}-a${order + 1}`,
    text: entry.text,
    done: !!entry.done,
    order,
    doneBy: null,
  }))
  const deliverables = (raw.deliverables || []).map((entry, order) => ({
    id: `${raw.code}-d${order + 1}`,
    version: entry.version,
    name: entry.name,
    size: entry.size || null,
    uploadedBy: toUserRef(resolveUser(entry.by)),
    uploadedAt: isoFromAt(entry.at),
    status: mapDeliverableStatus(entry.status),
    notes: null,
  }))
  return {
    id: raw.id,
    code: raw.code,
    title: raw.title,
    type: mapItemType(raw.type),
    status: raw.status,
    projectId: project ? project.id : raw.projectId,
    stageId: stage ? stage.id : null,
    stage: stage || null,
    owner: toUserRef(owner),
    reviewer: toUserRef(reviewer),
    collaborators: (raw.collaborators || []).map((name) => toUserRef(resolveUser(name))).filter(Boolean),
    startDay: raw.startDay ?? null,
    endDay: raw.endDay ?? null,
    dueDate: parseDateOnly(raw.due),
    blocked: !!raw.blocked,
    blockReason: raw.blockReason || null,
    tags: [],
    description: raw.description || null,
    acceptance,
    deliverables,
    dependsOn: [],
    downstream: [],
    createdAt: `2025-11-${pad2(8 + (index % 10))}T09:00:00.000Z`,
    updatedAt: NOW,
  }
}

state.items = mockItems.map((raw, index) => buildItem(raw, index))

const MILESTONE_PROJECT = findProject('hesio')
mockMilestones.forEach((milestone) => {
  const stage = currentStage(MILESTONE_PROJECT)
  state.items.push({
    id: milestone.id,
    code: milestone.id,
    title: milestone.name,
    type: 'milestone',
    status: milestone.reached ? 'done' : 'todo',
    projectId: MILESTONE_PROJECT.id,
    stageId: stage ? stage.id : null,
    stage,
    owner: null,
    reviewer: null,
    collaborators: [],
    startDay: milestone.day,
    endDay: milestone.day,
    dueDate: addDays(stageWindow.start.includes('-') ? `${YEAR}-${stageWindow.start}` : stageWindow.start, milestone.day),
    blocked: false,
    blockReason: null,
    tags: [],
    description: null,
    acceptance: [],
    deliverables: [],
    dependsOn: [],
    downstream: [],
    createdAt: '2025-11-08T00:00:00.000Z',
    updatedAt: NOW,
  })
})

const itemsByCode = new Map(state.items.map((item) => [item.code, item]))

mockItems.forEach((raw) => {
  const item = itemsByCode.get(raw.code)
  if (!item) return
  item.dependsOn = (raw.dependsOn || []).map((code) => toItemRef(itemsByCode.get(code))).filter(Boolean)
  item.downstream = (raw.downstream || []).map((code) => toItemRef(itemsByCode.get(code))).filter(Boolean)
})

function findItem(itemId) {
  return state.items.find((item) => item.id === itemId || item.code === itemId) || null
}

function requireItem(itemId, user) {
  const item = findItem(itemId)
  if (!item) throw notFound('事项不存在')
  const project = findProject(item.projectId)
  if (!project || !roleFor(project, user)) throw forbidden('无权访问该事项')
  return item
}

function assertWritable(project, user) {
  const role = roleFor(project, user)
  if (!role) throw forbidden('无权访问该项目')
  if (role === 'viewer') throw forbidden('观察者角色为只读')
}

function nextItemCode(project) {
  const numbers = state.items
    .filter((item) => item.projectId === project.id)
    .map((item) => {
      const matched = new RegExp(`^${project.key}-(\\d+)$`).exec(item.code)
      return matched ? Number(matched[1]) : 0
    })
  const next = (numbers.length ? Math.max(...numbers) : 0) + 1
  return `${project.key}-${String(next).padStart(4, '0')}`
}

function currentStageForProject(project) {
  return currentStage(project)
}

function normalizeAcceptanceInput(input, code) {
  const list = Array.isArray(input) ? input : []
  return list
    .map((entry, order) => {
      const text = typeof entry === 'string' ? entry : entry?.text
      if (!text || !String(text).trim()) return null
      return { id: `${code}-a${order + 1}`, text: String(text).trim(), done: !!entry?.done, order, doneBy: null }
    })
    .filter(Boolean)
}

function createItemInternal(body, user, forcedProjectId) {
  const project = requireProject(forcedProjectId || body.projectId, user)
  assertWritable(project, user)
  const title = requireText(body.title, 'title')
  const stage = findStage(project, body.stageId || body.stage) || currentStageForProject(project)
  if (!stage) throw badRequest('stageId 不合法')
  const owner = resolveUser(body.ownerId || body.owner)
  if (!owner) throw badRequest('ownerId 不合法', [{ path: 'ownerId', message: '负责人必须是项目成员' }])
  if (!project.members.some((member) => member.user.id === owner.id)) {
    throw badRequest('ownerId 不合法', [{ path: 'ownerId', message: '负责人必须是项目成员' }])
  }
  const acceptance = normalizeAcceptanceInput(body.acceptance, `${project.key}-TMP`)
  if (acceptance.length === 0) throw badRequest('验收条件至少 1 条')
  const code = nextItemCode(project)
  const item = {
    id: code,
    code,
    title,
    type: mapItemType(body.type),
    status: body.status || 'todo',
    projectId: project.id,
    stageId: stage.id,
    stage,
    owner: toUserRef(owner),
    reviewer: toUserRef(resolveUser(body.reviewerId || body.reviewer)),
    collaborators: (body.collaboratorIds || body.collaborators || []).map((value) => toUserRef(resolveUser(value))).filter(Boolean),
    startDay: body.startDay ?? null,
    endDay: body.endDay ?? null,
    dueDate: body.dueDate || null,
    blocked: false,
    blockReason: null,
    tags: Array.isArray(body.tags) ? body.tags.slice() : [],
    description: body.description || null,
    acceptance: acceptance.map((entry) => ({ ...entry, id: entry.id.replace('-TMP', '') })),
    deliverables: [],
    dependsOn: [],
    downstream: [],
    createdAt: NOW,
    updatedAt: NOW,
  }
  state.items.push(item)
  pushAudit({
    action: 'create',
    targetType: 'item',
    targetId: item.code,
    targetLabel: `${item.code} · ${item.title}`,
    projectId: item.projectId,
    actor: user,
  })
  return item
}

function updateItemInternal(item, body, user) {
  const project = findProject(item.projectId)
  assertWritable(project, user)

  if (body.title !== undefined) item.title = requireText(body.title, 'title')
  if (body.description !== undefined) item.description = body.description || null
  if (body.type !== undefined) item.type = mapItemType(body.type)
  if (body.startDay !== undefined) item.startDay = body.startDay
  if (body.endDay !== undefined) item.endDay = body.endDay
  if (body.dueDate !== undefined) item.dueDate = body.dueDate || null
  if (Array.isArray(body.tags)) item.tags = body.tags.slice()

  if (body.stageId !== undefined || body.stage !== undefined) {
    const stage = findStage(project, body.stageId || body.stage)
    if (!stage) throw badRequest('stageId 不合法')
    item.stageId = stage.id
    item.stage = stage
  }
  if (body.ownerId !== undefined || body.owner !== undefined) {
    const owner = resolveUser(body.ownerId || body.owner)
    if (!owner) throw badRequest('ownerId 不合法')
    if (!project.members.some((member) => member.user.id === owner.id)) throw badRequest('ownerId 必须是项目成员')
    item.owner = toUserRef(owner)
  }
  if (body.reviewerId !== undefined || body.reviewer !== undefined) {
    item.reviewer = toUserRef(resolveUser(body.reviewerId || body.reviewer))
  }
  if (body.status !== undefined) {
    const next = String(body.status)
    if (!['draft', 'todo', 'doing', 'review', 'done'].includes(next)) throw badRequest('status 不合法')
    if (next !== item.status) {
      const allowed = {
        draft: ['todo'],
        todo: ['doing', 'draft'],
        doing: ['review', 'todo'],
        review: ['done', 'doing'],
        done: ['doing'],
      }[item.status] || []
      if (!allowed.includes(next)) throw conflict(`不允许从 ${item.status} 流转到 ${next}`)
      if (item.status === 'review' && next === 'doing' && !String(body.reason || '').trim()) {
        throw badRequest('退回待办需要填写原因')
      }
      item.status = next
    }
  }
  item.updatedAt = NOW
  pushAudit({
    action: body.status ? 'update' : 'update',
    targetType: 'item',
    targetId: item.code,
    targetLabel: `${item.code} · ${item.title}`,
    projectId: item.projectId,
    actor: user,
  })
  return item
}

function applyAcceptance(item, body, user) {
  const changes = Array.isArray(body.acceptance) ? body.acceptance : Array.isArray(body.items) ? body.items : null
  if (!changes) throw badRequest('acceptance 必须是数组')
  changes.forEach((change) => {
    if (!item.acceptance.length) return
    if (change === null || change === undefined) return
    const target =
      typeof change === 'string'
        ? item.acceptance.find((entry) => entry.id === change || entry.text === change)
        : item.acceptance.find((entry) => entry.id === change.id) || item.acceptance.find((entry) => entry.text === change.text)
    if (!target) return
    target.done = change && typeof change === 'object' && change.done !== undefined ? !!change.done : !target.done
    target.doneBy = toUserRef(user)
  })
  item.updatedAt = NOW
  pushAudit({
    action: 'accept',
    targetType: 'item',
    targetId: item.code,
    targetLabel: `${item.code} · 验收条件更新`,
    projectId: item.projectId,
    actor: user,
  })
  return item
}

function addDeliverable(item, body, user) {
  const project = findProject(item.projectId)
  assertWritable(project, user)
  const version = requireText(body.version, 'version')
  const name = requireText(body.name, 'name')
  const deliverable = {
    id: `${item.id}-d${item.deliverables.length + 1}`,
    version,
    name,
    size: body.size || null,
    uploadedBy: toUserRef(user),
    uploadedAt: NOW,
    status: mapDeliverableStatus(body.status),
    notes: body.notes || null,
  }
  item.deliverables.push(deliverable)
  item.updatedAt = NOW
  pushAudit({
    action: 'update',
    targetType: 'item',
    targetId: item.code,
    targetLabel: `${item.code} · 提交成果 ${version}`,
    projectId: item.projectId,
    actor: user,
  })
  return item
}

function hasDependencyPath(fromItem, targetId, seen = new Set()) {
  if (!fromItem) return false
  if (fromItem.id === targetId) return true
  if (seen.has(fromItem.id)) return false
  seen.add(fromItem.id)
  return fromItem.dependsOn.some((ref) => {
    if (ref.id === targetId) return true
    return hasDependencyPath(findItem(ref.id), targetId, seen)
  })
}

function addDependency(item, body, user) {
  const project = findProject(item.projectId)
  assertWritable(project, user)
  const target = findItem(body.dependsOnItemId)
  if (!target) throw badRequest('dependsOnItemId 不合法')
  if (target.id === item.id) throw conflict('不能依赖自身')
  if (hasDependencyPath(target, item.id)) {
    throw new ApiError({ status: 409, code: 'dependency_cycle', message: '添加依赖会形成循环' })
  }
  if (!item.dependsOn.some((ref) => ref.id === target.id)) {
    item.dependsOn.push(toItemRef(target))
    if (!target.downstream.some((ref) => ref.id === item.id)) target.downstream.push(toItemRef(item))
    item.updatedAt = NOW
    target.updatedAt = NOW
    pushAudit({
      action: 'update',
      targetType: 'item',
      targetId: item.code,
      targetLabel: `${item.code} · 新增依赖 ${target.code}`,
      projectId: item.projectId,
      actor: user,
    })
  }
  return item
}

function removeDependency(item, body, user) {
  const project = findProject(item.projectId)
  assertWritable(project, user)
  const targetId = body.dependsOnItemId || body.id
  if (!targetId) throw badRequest('dependsOnItemId 不合法')
  item.dependsOn = item.dependsOn.filter((ref) => ref.id !== targetId && ref.code !== targetId)
  const target = findItem(targetId)
  if (target) {
    target.downstream = target.downstream.filter((ref) => ref.id !== item.id)
    target.updatedAt = NOW
  }
  item.updatedAt = NOW
  pushAudit({
    action: 'update',
    targetType: 'item',
    targetId: item.code,
    targetLabel: `${item.code} · 移除依赖`,
    projectId: item.projectId,
    actor: user,
  })
  return item
}

/* ------------------------------------------------------------------ *
 * 讨论
 * ------------------------------------------------------------------ */

state.discussions = mockDiscussions.map((raw) => {
  const project = findProject(raw.project) || state.projects[0]
  const messages = (raw.messages || []).map((message, index) => ({
    id: `${raw.id}-m${index + 1}`,
    discussionId: raw.id,
    author: toUserRef(resolveUser(message.by)),
    body: message.text,
    kind: 'text',
    createdAt: isoFromAt(message.at),
  }))
  const lastMessageAt = messages.reduce((latest, message) => (message.createdAt > latest ? message.createdAt : latest), '')
  return {
    id: raw.id,
    projectId: project.id,
    title: raw.topic,
    topic: raw.topic,
    author: messages[0]?.author || null,
    status: raw.open === false ? 'closed' : 'open',
    messageCount: messages.length,
    convertedItemId: null,
    createdAt: messages[0]?.createdAt || isoFromAt(raw.updated),
    updatedAt: lastMessageAt || isoFromAt(raw.updated),
    messages,
  }
})

function toDiscussionSummary(discussion) {
  const { messages, ...summary } = discussion
  return summary
}

function toDiscussionDetail(discussion) {
  return { ...toDiscussionSummary(discussion), messages: discussion.messages }
}

function findDiscussion(discussionId) {
  const discussion = state.discussions.find((entry) => entry.id === discussionId)
  if (!discussion) throw notFound('讨论不存在')
  return discussion
}

/* ------------------------------------------------------------------ *
 * 变更 / 贡献 / 通知 / 审计
 * ------------------------------------------------------------------ */

function projectIdFromCodes(codes = []) {
  for (const code of codes) {
    const item = itemsByCode.get(code)
    if (item) return item.projectId
    const change = state.changes.find((entry) => entry.code === code)
    if (change) return change.projectId
  }
  return 'hesio'
}

state.changes = mockChangeRequests.map((raw) => {
  const affectedItems = (raw.affected || []).map((code) => toItemRef(itemsByCode.get(code))).filter(Boolean)
  const projectId = projectIdFromCodes(raw.affected || [])
  return {
    id: raw.id,
    code: raw.id,
    projectId,
    title: raw.title,
    applicant: toUserRef(resolveUser(raw.by)),
    status: raw.status === 'recheck' ? 'revise' : raw.status,
    before: { summary: raw.from },
    after: { summary: raw.to },
    reason: raw.reason || null,
    impact: raw.impact || null,
    reviewers: (raw.reviewers || []).map((name) => toUserRef(resolveUser(name))).filter(Boolean),
    affectedItems,
    decidedBy: raw.status === 'approved' ? toUserRef(resolveUser('陈晓豪')) : null,
    decidedAt: raw.status === 'approved' ? isoFromAt(raw.at) : null,
    createdAt: isoFromAt(raw.at),
    updatedAt: isoFromAt(raw.at),
  }
})

function buildContributions() {
  const notes = new Map()
  mockContributionRows.forEach((row) => {
    ;(row.members || []).forEach((member) => {
      if (member.note) notes.set(`${row.item}:${member.by}`, member.note)
    })
  })
  const groups = new Map()
  mockItems.forEach((raw) => {
    ;(raw.contributions || []).forEach((entry) => {
      const member = resolveUser(entry.by)
      if (!member) return
      const key = `${raw.projectId}:${member.id}`
      let group = groups.get(key)
      if (!group) {
        group = {
          id: `contrib-${member.id}`,
          projectId: raw.projectId,
          member: toUserRef(member),
          items: [],
          types: [],
          evidence: [],
          status: 'confirmed',
          note: null,
          createdAt: NOW,
          updatedAt: NOW,
        }
        groups.set(key, group)
      }
      if (!group.items.some((item) => item.itemId === raw.id)) {
        group.items.push({ itemId: raw.id, title: raw.title })
      }
      if (!group.types.includes(entry.kind)) group.types.push(entry.kind)
      group.evidence.push({ count: entry.count })
      if (!entry.confirmed && group.status !== 'disputed') group.status = 'pending'
      const note = notes.get(`${raw.code}:${entry.by}`)
      if (note) {
        group.status = 'disputed'
        group.note = note
      }
    })
  })
  return [...groups.values()]
}

state.contributions = buildContributions()

function notificationKind(type) {
  return { review: 'review', change: 'change', todo: 'assign', block: 'system', done: 'system' }[type] || 'system'
}

function notificationLink(title) {
  const matched = /^([A-Z]{2,3}-\d+)/.exec(String(title || ''))
  if (!matched) return null
  const code = matched[1]
  if (code.startsWith('CR-')) return '/changes'
  if (code.startsWith('M-')) return '/workbench'
  return `/item/${code}`
}

state.notifications = mockNotifications.map((raw) => ({
  id: raw.id,
  userId: DEFAULT_USER.id,
  kind: notificationKind(raw.type),
  title: raw.title,
  detail: raw.detail || null,
  linkTo: notificationLink(raw.title),
  read: !raw.unread,
  createdAt: isoFromAt(raw.at),
  readAt: raw.unread ? null : isoFromAt(raw.at),
}))

const AUDIT_ACTION_MAP = {
  确认贡献: 'accept',
  提交计划变更: 'create',
  发起计划变更: 'create',
  更新事项: 'update',
  提交成果: 'update',
  发表讨论: 'create',
  批准变更: 'approve',
  拒绝变更: 'reject',
  归档项目: 'archive',
  登录: 'login',
  登出: 'logout',
  创建事项: 'create',
}

function auditActionLabel(action) {
  const found = Object.entries(AUDIT_ACTION_MAP).find(([, code]) => code === action)
  return found ? found[0] : action
}

state.audit = mockAuditLog.map((raw, index) => {
  const matched = /^([A-Z]{2,3}-\d+)/.exec(String(raw.target || ''))
  const code = matched ? matched[1] : null
  const targetItem = code ? itemsByCode.get(code) : null
  const targetChange = code ? state.changes.find((change) => change.code === code) : null
  const projectId = targetItem ? targetItem.projectId : targetChange ? targetChange.projectId : null
  return {
    id: `aud-${index + 1}`,
    actor: toUserRef(resolveUser(raw.actor)),
    action: AUDIT_ACTION_MAP[raw.action] || 'update',
    targetType: code ? (code.startsWith('CR-') ? 'change_request' : 'item') : 'project',
    targetId: code,
    targetLabel: raw.target,
    projectId,
    ip: raw.ip || null,
    detail: auditActionLabel(AUDIT_ACTION_MAP[raw.action] || 'update'),
    createdAt: isoFromAt(raw.at),
  }
})

function pushAudit({ action, targetType, targetId, targetLabel, projectId, detail = null, actor = null }) {
  auditSeq += 1
  state.audit.unshift({
    id: `aud-${auditSeq}`,
    actor: toUserRef(actor || currentUserDto()),
    action,
    targetType,
    targetId,
    targetLabel,
    projectId,
    ip: '127.0.0.1',
    detail,
    createdAt: NOW,
  })
}

/* ------------------------------------------------------------------ *
 * 查询 / 分页
 * ------------------------------------------------------------------ */

function paginate(list, query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 20))
  const start = (page - 1) * pageSize
  return { total: list.length, items: list.slice(start, start + pageSize), page, pageSize }
}

function matchesText(values, keyword) {
  const q = String(keyword || '').trim().toLowerCase()
  if (!q) return true
  return values.some((value) => String(value || '').toLowerCase().includes(q))
}

function matchesProject(item, query) {
  const value = query.projectId || query.project
  if (!value) return true
  const project = findProject(value)
  return project ? item.projectId === project.id : false
}

function listItems(query, user) {
  const owner = resolveUser(query.ownerId || query.owner)
  const stageValue = query.stageId || query.stage
  const type = query.type ? mapItemType(query.type) : null
  const blocked = query.blocked === 'true' || query.blocked === true
  const list = state.items.filter((item) => {
    const project = findProject(item.projectId)
    if (!project || !roleFor(project, user)) return false
    if (!matchesProject(item, query)) return false
    if (query.status && item.status !== query.status) return false
    if (type && item.type !== type) return false
    if (query.blocked !== undefined && query.blocked !== '' && item.blocked !== blocked) return false
    if (owner && (!item.owner || item.owner.id !== owner.id)) return false
    if (stageValue && item.stageId !== stageValue && item.stage?.name !== stageValue) return false
    if (!matchesText([item.title, item.code, item.description], query.q)) return false
    return true
  })
  return paginate(list, query)
}

function listDiscussions(query, user) {
  const list = state.discussions
    .filter((discussion) => {
      const project = findProject(discussion.projectId)
      if (!project || !roleFor(project, user)) return false
      if (!matchesProject(discussion, query)) return false
      if (query.status && discussion.status !== query.status) return false
      if (!matchesText([discussion.title, discussion.topic, ...discussion.messages.map((message) => message.body)], query.q)) return false
      return true
    })
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .map(toDiscussionSummary)
  return paginate(list, query)
}

function listChanges(query, user) {
  const list = state.changes
    .filter((change) => {
      const project = findProject(change.projectId)
      if (!project || !roleFor(project, user)) return false
      if (!matchesProject(change, query)) return false
      if (query.status && change.status !== query.status) return false
      if (!matchesText([change.title, change.code, change.reason, change.impact], query.q)) return false
      return true
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  return paginate(list, query)
}

function listContributions(query, user) {
  const list = state.contributions.filter((row) => {
    const project = findProject(row.projectId)
    if (!project || !roleFor(project, user)) return false
    if (!matchesProject(row, query)) return false
    if (query.status && row.status !== query.status) return false
    if (!matchesText([row.member?.name, ...row.types], query.q)) return false
    return true
  })
  return paginate(list, query)
}

function listNotifications(query, user) {
  const list = state.notifications
    .filter((notification) => {
      if (notification.userId !== user.id) return false
      if (query.unread === 'true' || query.unread === true) return !notification.read
      if (query.unread === 'false' || query.unread === false) return notification.read
      if (query.kind && notification.kind !== query.kind) return false
      return true
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  return paginate(list, query)
}

function listAudit(query, user) {
  const projectValue = query.projectId || query.project
  const project = projectValue ? findProject(projectValue) : null
  if (project) {
    if (roleFor(project, user) !== 'owner') throw forbidden('仅项目负责人可查看审计日志')
  } else {
    const hasOwnerRole = state.projects.some((entry) => roleFor(entry, user) === 'owner')
    if (!hasOwnerRole) throw forbidden('仅项目负责人可查看审计日志')
  }
  const actor = resolveUser(query.actor)
  const list = state.audit.filter((entry) => {
    if (project && entry.projectId !== project.id) return false
    if (actor && entry.actor?.id !== actor.id) return false
    if (query.action && entry.action !== query.action && auditActionLabel(entry.action) !== query.action) return false
    if (query.from && entry.createdAt < query.from) return false
    if (query.to && entry.createdAt > query.to) return false
    if (!matchesText([entry.targetLabel, entry.actor?.name, entry.detail], query.q)) return false
    return true
  })
  return paginate(list, query)
}

/* ------------------------------------------------------------------ *
 * 路由处理
 * ------------------------------------------------------------------ */

function authLogin(body) {
  const identifier = String(body.username || body.email || '').trim()
  const password = String(body.password || '')
  const user =
    USERS_BY_USERNAME.get(identifier.toLowerCase()) ||
    USERS.find((entry) => entry.email && entry.email.toLowerCase() === identifier.toLowerCase()) ||
    USERS_BY_NAME.get(identifier)
  if (!user || user.type !== 'human' || password !== DEFAULT_PASSWORD) {
    throw new ApiError({ status: 401, code: 'invalid_credentials', message: '账号或密码不正确' })
  }
  session.userId = user.id
  session.autoAuth = false
  return { user }
}

function authLogout() {
  session.userId = null
  session.autoAuth = false
  return null
}

function authMe() {
  const user = currentUserDto()
  if (!user) throw unauthorized()
  return { user }
}

function createProject(body, user) {
  const name = requireText(body.name, 'name')
  const id = String(body.id || `project-${state.projects.length + 1}`).replace(/[^a-zA-Z0-9-]/g, '')
  if (state.projects.some((project) => project.id === id)) throw conflict('项目 id 已存在')
  const stageNames = Array.isArray(body.stages) && body.stages.length ? body.stages : ['需求', '设计', '开发', '测试', '发布']
  const project = {
    id,
    key: String(body.key || 'P').toUpperCase(),
    name,
    goal: body.goal || null,
    color: body.color || null,
    status: 'active',
    startDate: body.startDate || null,
    dueDate: body.dueDate || null,
    createdAt: NOW,
    updatedAt: NOW,
    stages: [],
    members: [{ user, role: 'owner', joinedAt: NOW }],
    currentStageName: stageNames[0],
  }
  project.stages = stageNames.map((stageName, index) => ({
    id: `${project.id}-stage-${index}`,
    key: `stage-${index}`,
    name: stageName,
    order: index,
    startDate: null,
    endDate: null,
  }))
  state.projects.push(project)
  pushAudit({
    action: 'create',
    targetType: 'project',
    targetId: project.id,
    targetLabel: project.name,
    projectId: project.id,
    actor: user,
  })
  return toProjectDetail(project, user)
}

function updateProject(project, body, user) {
  if (roleFor(project, user) !== 'owner') throw forbidden('仅项目负责人可修改项目')
  if (body.name !== undefined) project.name = requireText(body.name, 'name')
  if (body.goal !== undefined) project.goal = body.goal || null
  if (body.color !== undefined) project.color = body.color || null
  if (body.status !== undefined) project.status = body.status === 'archived' ? 'archived' : 'active'
  if (body.currentStageId !== undefined || body.currentStage !== undefined) {
    const stage = findStage(project, body.currentStageId || body.currentStage)
    if (!stage) throw badRequest('currentStageId 不合法')
    project.currentStageName = stage.name
  }
  project.updatedAt = NOW
  pushAudit({
    action: 'update',
    targetType: 'project',
    targetId: project.id,
    targetLabel: project.name,
    projectId: project.id,
    actor: user,
  })
  return toProjectDetail(project, user)
}

function handle(method, segments, ctx) {
  const { query, body } = ctx

  if (segments[0] === 'auth') {
    if (method === 'POST' && segments[1] === 'login') return authLogin(body)
    if (method === 'POST' && segments[1] === 'logout') return authLogout()
    if (method === 'GET' && segments[1] === 'me') return authMe()
    throw notFound('接口不存在')
  }

  const user = requireUser()

  if (segments[0] === 'projects') {
    if (segments.length === 1) {
      if (method === 'GET') {
        const items = state.projects.map((project) => toProjectSummary(project, user)).filter(Boolean)
        return { items }
      }
      if (method === 'POST') return createProject(body, user)
      throw notFound('接口不存在')
    }

    const project = requireProject(segments[1], user)

    if (segments.length === 2) {
      if (method === 'GET') return toProjectDetail(project, user)
      if (method === 'PATCH') return updateProject(project, body, user)
      throw notFound('接口不存在')
    }

    if (segments.length === 3) {
      const resource = segments[2]
      if (resource === 'stages' && method === 'GET') return { items: project.stages }
      if (resource === 'members' && method === 'GET') {
        return { items: project.members.map((member) => ({ user: member.user, role: member.role, joinedAt: member.joinedAt })) }
      }
      if (resource === 'items') {
        if (method === 'GET') return listItems({ ...query, projectId: project.id }, user)
        if (method === 'POST') return createItemInternal(body, user, project.id)
      }
      if (resource === 'audit-logs' && method === 'GET') return listAudit({ ...query, projectId: project.id }, user)
      if (resource === 'delegations' && method === 'GET') {
        return { items: state.delegations.filter((delegation) => delegation.projectId === project.id) }
      }
    }
    throw notFound('接口不存在')
  }

  if (segments[0] === 'items') {
    if (segments.length === 1) {
      if (method === 'GET') return listItems(query, user)
      if (method === 'POST') return createItemInternal(body, user)
      throw notFound('接口不存在')
    }

    const item = requireItem(segments[1], user)
    const project = findProject(item.projectId)

    if (segments.length === 2) {
      if (method === 'GET') return item
      if (method === 'PATCH') return updateItemInternal(item, body, user)
      throw notFound('接口不存在')
    }

    if (segments.length === 3) {
      const action = segments[2]
      if (action === 'block') {
        if (method === 'POST') {
          assertWritable(project, user)
          const reason = requireText(body.reason, 'reason')
          item.blocked = true
          item.blockReason = body.waitingOn ? `等待 ${body.waitingOn}：${reason}` : reason
          item.updatedAt = NOW
          pushAudit({
            action: 'block',
            targetType: 'item',
            targetId: item.code,
            targetLabel: `${item.code} · 登记阻塞`,
            projectId: item.projectId,
            actor: user,
          })
          return item
        }
        if (method === 'DELETE') {
          assertWritable(project, user)
          item.blocked = false
          item.blockReason = null
          item.updatedAt = NOW
          pushAudit({
            action: 'update',
            targetType: 'item',
            targetId: item.code,
            targetLabel: `${item.code} · 解除阻塞`,
            projectId: item.projectId,
            actor: user,
          })
          return item
        }
      }
      if (action === 'acceptance' && method === 'PATCH') {
        assertWritable(project, user)
        return applyAcceptance(item, body, user)
      }
      if (action === 'deliverables' && method === 'POST') return addDeliverable(item, body, user)
      if (action === 'dependencies') {
        if (method === 'POST') return addDependency(item, body, user)
        if (method === 'DELETE') return removeDependency(item, body, user)
      }
      if (action === 'downstream' && method === 'GET') {
        const items = state.items
          .filter((candidate) => candidate.dependsOn.some((ref) => ref.id === item.id))
          .map(toItemRef)
        return { items }
      }
      if (action === 'delegate' && method === 'POST') {
        assertWritable(project, user)
        const agent = resolveUser(body.agentId || body.agent)
        if (!agent || agent.type !== 'agent') throw badRequest('agentId 必须是 AI 协作成员')
        delegationSeq += 1
        const delegation = {
          id: `dlg-${delegationSeq}`,
          projectId: item.projectId,
          itemId: item.id,
          fromUser: toUserRef(user),
          toAgent: toUserRef(agent),
          action: 'delegated',
          status: 'pending',
          note: body.note || null,
          createdAt: NOW,
          updatedAt: NOW,
        }
        state.delegations.push(delegation)
        if (!item.collaborators.some((ref) => ref.id === agent.id)) item.collaborators.push(toUserRef(agent))
        item.updatedAt = NOW
        pushAudit({
          action: 'update',
          targetType: 'item',
          targetId: item.code,
          targetLabel: `${item.code} · 委派给 ${agent.name}`,
          projectId: item.projectId,
          actor: user,
        })
        return delegation
      }
    }
    throw notFound('接口不存在')
  }

  if (segments[0] === 'discussions') {
    if (segments.length === 1 && method === 'GET') return listDiscussions(query, user)
    if (segments.length === 1 && method === 'POST') {
      const project = requireProject(body.projectId, user)
      assertWritable(project, user)
      const title = requireText(body.title, 'title')
      discussionSeq += 1
      const discussion = {
        id: `ds-${discussionSeq}`,
        projectId: project.id,
        title,
        topic: body.topic || null,
        author: toUserRef(user),
        status: 'open',
        messageCount: 0,
        convertedItemId: null,
        createdAt: NOW,
        updatedAt: NOW,
        messages: [],
      }
      const text = String(body.body || '').trim()
      if (text) {
        discussion.messages.push({
          id: `${discussion.id}-m1`,
          discussionId: discussion.id,
          author: toUserRef(user),
          body: text,
          kind: 'text',
          createdAt: NOW,
        })
        discussion.messageCount = discussion.messages.length
      }
      state.discussions.push(discussion)
      pushAudit({
        action: 'create',
        targetType: 'discussion',
        targetId: discussion.id,
        targetLabel: `${discussion.title} · 发起讨论`,
        projectId: discussion.projectId,
        actor: user,
      })
      return toDiscussionDetail(discussion)
    }

    const discussion = findDiscussion(segments[1])
    const project = requireProject(discussion.projectId, user)

    if (segments.length === 2 && method === 'GET') return toDiscussionDetail(discussion)

    if (segments.length === 3) {
      if (segments[2] === 'messages' && method === 'POST') {
        assertWritable(project, user)
        const text = requireText(body.body || body.text || body.message, 'body')
        const message = {
          id: `${discussion.id}-m${discussion.messages.length + 1}`,
          discussionId: discussion.id,
          author: toUserRef(user),
          body: text,
          kind: 'text',
          createdAt: NOW,
        }
        discussion.messages.push(message)
        discussion.messageCount = discussion.messages.length
        discussion.updatedAt = NOW
        pushAudit({
          action: 'create',
          targetType: 'discussion',
          targetId: discussion.id,
          targetLabel: `${discussion.title} · 新消息`,
          projectId: discussion.projectId,
          actor: user,
        })
        return message
      }
      if (segments[2] === 'convert' && method === 'POST') {
        assertWritable(project, user)
        if (discussion.convertedItemId) throw conflict('该讨论已转为事项')
        const selected = body.messageId ? discussion.messages.find((message) => message.id === body.messageId) : null
        const fallbackTitle = selected ? selected.body.slice(0, 40) : discussion.title
        const item = createItemInternal(
          {
            ...body,
            title: body.title || fallbackTitle,
            projectId: discussion.projectId,
            ownerId: body.ownerId || discussion.author?.id || user.id,
            stageId: body.stageId || currentStageForProject(project)?.id,
            acceptance: body.acceptance && body.acceptance.length ? body.acceptance : ['按讨论结论完成并自检'],
          },
          user,
          discussion.projectId,
        )
        discussion.convertedItemId = item.id
        discussion.messages.push({
          id: `${discussion.id}-m${discussion.messages.length + 1}`,
          discussionId: discussion.id,
          author: toUserRef(user),
          body: `讨论已转为事项 ${item.code}：${item.title}`,
          kind: 'system',
          createdAt: NOW,
        })
        discussion.messageCount = discussion.messages.length
        discussion.updatedAt = NOW
        return { item, discussion: toDiscussionSummary(discussion) }
      }
    }
    throw notFound('接口不存在')
  }

  if (segments[0] === 'notifications') {
    if (segments.length === 1 && method === 'GET') return listNotifications(query, user)
    if (segments.length === 3 && segments[2] === 'read' && method === 'POST') {
      const notification = state.notifications.find((entry) => entry.id === segments[1] && entry.userId === user.id)
      if (!notification) throw notFound('通知不存在')
      notification.read = true
      notification.readAt = NOW
      return { id: notification.id, read: notification.read, readAt: notification.readAt }
    }
    if (segments.length === 2 && segments[1] === 'read-all' && method === 'POST') {
      let updated = 0
      state.notifications.forEach((notification) => {
        if (notification.userId === user.id && !notification.read) {
          notification.read = true
          notification.readAt = NOW
          updated += 1
        }
      })
      return { updated }
    }
    throw notFound('接口不存在')
  }

  if (segments[0] === 'changes') {
    if (segments.length === 1) {
      if (method === 'GET') return listChanges(query, user)
      if (method === 'POST') {
        const requestedItems = body.affectedItems || body.affected || (body.items || []).map((entry) => entry.itemId || entry.id)
        const project = requireProject(body.projectId || projectIdFromCodes(requestedItems), user)
        assertWritable(project, user)
        const title = requireText(body.title, 'title')
        const maxNumber = state.changes.reduce((max, change) => {
          const matched = /^CR-(\d+)$/.exec(change.code)
          return matched ? Math.max(max, Number(matched[1])) : max
        }, 0)
        const code = `CR-${String(maxNumber + 1).padStart(2, '0')}`
        const affectedCodes = requestedItems
        const change = {
          id: code,
          code,
          projectId: project.id,
          title,
          applicant: toUserRef(user),
          status: 'pending',
          before: asObject(body.before?.summary ? body.before : body.before || { summary: body.from || null }),
          after: asObject(body.after?.summary ? body.after : body.after || { summary: body.to || null }),
          reason: body.reason || null,
          impact: body.impact || null,
          reviewers: (body.reviewerIds || body.reviewers || []).map((value) => toUserRef(resolveUser(value))).filter(Boolean),
          affectedItems: affectedCodes.map((codeValue) => toItemRef(findItem(codeValue))).filter(Boolean),
          decidedBy: null,
          decidedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        }
        state.changes.push(change)
        pushAudit({
          action: 'create',
          targetType: 'change_request',
          targetId: change.code,
          targetLabel: `${change.code} · ${change.title}`,
          projectId: change.projectId,
          actor: user,
        })
        return change
      }
      throw notFound('接口不存在')
    }

    const change = state.changes.find((entry) => entry.id === segments[1] || entry.code === segments[1])
    if (!change) throw notFound('变更申请不存在')
    const project = requireProject(change.projectId, user)
    if (segments.length === 2 && method === 'GET') return change
    if (segments.length === 3 && method === 'POST') {
      const decision = segments[2]
      if (!['approve', 'revise', 'reject'].includes(decision)) throw notFound('接口不存在')
      if (roleFor(project, user) !== 'owner') throw forbidden('仅项目负责人可审批变更')
      if (decision !== 'approve') {
        const reason = requireText(body.reason || body.note, 'reason')
        change.reason = reason
      }
      change.status = decision === 'approve' ? 'approved' : decision === 'revise' ? 'revise' : 'rejected'
      change.decidedBy = toUserRef(user)
      change.decidedAt = NOW
      change.updatedAt = NOW

      if (decision === 'approve') {
        const after = asObject(change.after)
        const stage = after.stageId || body.stageId ? findStage(project, after.stageId || body.stageId) : null
        const dueDate = after.dueDate || body.dueDate || null
        change.affectedItems.forEach((ref) => {
          const item = findItem(ref.id)
          if (!item) return
          if (stage) {
            item.stageId = stage.id
            item.stage = stage
          }
          if (dueDate) item.dueDate = dueDate
          item.updatedAt = NOW
        })
      }
      pushAudit({
        action: decision === 'approve' ? 'approve' : decision === 'reject' ? 'reject' : 'update',
        targetType: 'change_request',
        targetId: change.code,
        targetLabel: `${change.code} · ${change.title}`,
        projectId: change.projectId,
        actor: user,
      })
      return change
    }
    throw notFound('接口不存在')
  }

  if (segments[0] === 'contributions') {
    if (segments.length === 1 && method === 'GET') return listContributions(query, user)
    const row = state.contributions.find((entry) => entry.id === segments[1])
    if (!row) throw notFound('贡献记录不存在')
    const project = requireProject(row.projectId, user)
    if (segments.length === 3 && method === 'POST') {
      if (roleFor(project, user) !== 'owner') throw forbidden('仅项目负责人可确认贡献')
      if (segments[2] === 'confirm') {
        row.status = 'confirmed'
        row.note = null
      } else if (segments[2] === 'dispute') {
        row.status = 'disputed'
        row.note = requireText(body.reason || body.note, 'reason')
      } else {
        throw notFound('接口不存在')
      }
      row.updatedAt = NOW
      pushAudit({
        action: segments[2] === 'confirm' ? 'accept' : 'reject',
        targetType: 'contribution',
        targetId: row.id,
        targetLabel: `${row.member?.name} 的贡献记录`,
        projectId: row.projectId,
        actor: user,
      })
      return row
    }
    throw notFound('接口不存在')
  }

  if (segments[0] === 'search' && segments.length === 1 && method === 'GET') {
    const q = String(query.q || '').trim()
    if (!q) throw badRequest('q 不能为空')
    const limit = Math.min(50, Math.max(1, Number.parseInt(query.limit, 10) || 20))
    const visibleProjects = state.projects.filter((project) => roleFor(project, user))
    const visibleProjectIds = new Set(visibleProjects.map((project) => project.id))

    const matters = state.items
      .filter((item) => visibleProjectIds.has(item.projectId) && matchesText([item.title, item.code], q))
      .slice(0, limit)
      .map((item) => ({
        id: item.id,
        code: item.code,
        title: item.title,
        type: item.type,
        status: item.status,
        projectId: item.projectId,
        stage: item.stage,
        kind: 'matter',
      }))

    mockSearchResults
      .filter((entry) => entry.type === '资料' && matchesText([entry.title, entry.code], q))
      .slice(0, limit)
      .forEach((entry) => {
        matters.push({
          id: entry.code,
          code: entry.code,
          title: entry.title,
          type: 'task',
          status: 'review',
          projectId: 'hesio',
          stage: null,
          kind: 'document',
        })
      })

    const discussions = state.discussions
      .filter(
        (discussion) =>
          visibleProjectIds.has(discussion.projectId) &&
          matchesText([discussion.title, discussion.topic, ...discussion.messages.map((message) => message.body)], q),
      )
      .slice(0, limit)
      .map(toDiscussionSummary)

    const changes = state.changes
      .filter((change) => visibleProjectIds.has(change.projectId) && matchesText([change.title, change.code, change.reason], q))
      .slice(0, limit)

    const people = USERS.filter((entry) => matchesText([entry.name, entry.shortName, entry.username, entry.title], q))
      .slice(0, limit)
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        shortName: entry.shortName,
        title: entry.title,
        type: entry.type,
      }))

    const hiddenCount = 0
    return {
      q,
      matters,
      discussions,
      changes,
      people,
      hiddenCount,
      total: matters.length + discussions.length + changes.length + people.length + hiddenCount,
    }
  }

  if (segments[0] === 'audit' && segments.length === 1 && method === 'GET') {
    return listAudit(query, user)
  }

  if (segments[0] === 'agents' && segments.length === 1 && method === 'GET') {
    const projects = query.project
      ? [requireProject(query.project, user)]
      : state.projects.filter((project) => roleFor(project, user))
    const seen = new Set()
    const items = []
    projects.forEach((project) => {
      project.members.forEach((member) => {
        if (member.user.type !== 'agent' || seen.has(member.user.id)) return
        seen.add(member.user.id)
        items.push(member.user)
      })
    })
    return { items }
  }

  if (segments[0] === 'agent-delegations') {
    const delegation = state.delegations.find((entry) => entry.id === segments[1])
    if (!delegation) throw notFound('委派记录不存在')
    const project = requireProject(delegation.projectId, user)
    if (segments.length === 3 && method === 'POST') {
      assertWritable(project, user)
      if (segments[2] === 'accept') {
        delegation.status = 'accepted'
        delegation.action = 'accepted'
        delegation.updatedAt = NOW
        const item = findItem(delegation.itemId)
        if (item) {
          item.owner = delegation.toAgent
          if (!item.collaborators.some((ref) => ref.id === delegation.toAgent?.id)) {
            item.collaborators.push(delegation.toAgent)
          }
          item.updatedAt = NOW
        }
      } else if (segments[2] === 'complete') {
        delegation.status = 'accepted'
        delegation.action = 'accepted'
        delegation.completedAt = NOW
        delegation.updatedAt = NOW
      } else if (segments[2] === 'return') {
        delegation.status = 'returned'
        delegation.action = 'returned'
        delegation.note = body.reason || delegation.note
        delegation.updatedAt = NOW
        const item = findItem(delegation.itemId)
        if (item && item.owner?.id === delegation.toAgent?.id && delegation.fromUser) {
          item.owner = delegation.fromUser
          item.updatedAt = NOW
        }
      } else {
        throw notFound('接口不存在')
      }
      pushAudit({
        action: 'update',
        targetType: 'agent_delegation',
        targetId: delegation.id,
        targetLabel: `委派 ${delegation.id} · ${segments[2]}`,
        projectId: delegation.projectId,
        actor: user,
      })
      return delegation
    }
    throw notFound('接口不存在')
  }

  throw notFound('接口不存在')
}

/**
 * mock 请求入口：签名与 live 分支的 httpRequest 对齐。
 * @param {string} path
 * @param {{ method?: string, query?: object, body?: any }} options
 */
export async function mockRequest(path, options = {}) {
  await delay(40)
  const method = String(options.method || 'GET').toUpperCase()
  const query = options.query || {}
  const body = options.body === undefined ? {} : asObject(options.body)
  const rawPath = String(path || '').split('?')[0]
  let segments
  try {
    segments = rawPath.split('/').filter(Boolean).map((segment) => decodeURIComponent(segment))
  } catch (error) {
    throw badRequest('请求路径不合法')
  }
  try {
    const result = handle(method, segments, { query, body })
    return result === null || result === undefined ? null : clone(result)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError({
      status: 500,
      code: 'internal_error',
      message: 'mock 处理请求时发生异常',
    })
  }
}
