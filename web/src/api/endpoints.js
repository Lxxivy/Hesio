/**
 * API 路径集中定义（唯一来源）。
 *
 * 路径口径（2025-11 队长裁决）：
 *   - 以 t2/t3 实际实现的服务端路由为准：全局 /api/items、/api/discussions、
 *     /api/changes、/api/contributions、/api/audit、/api/search、/api/agent-delegations。
 *   - docs/design/api-contract.md §3（t1 已实现）的 project 作用域查询保留：
 *     /api/projects/:id/items、/api/projects/:id/stages、/api/projects/:id/members、
 *     /api/projects/:id/audit-logs。
 *   - 契约 §6 的 /api/projects/:id/discussions、/api/change-requests、
 *     /api/projects/:id/audit-logs（作为讨论/变更的列表入口）视为预留草案，不再使用；
 *     对应的前端别名函数（listProjectDiscussions 等）改为给全局端点加 project 过滤。
 *
 * 所有路径均不含 /api 前缀，前缀由 request() 的 API_BASE 统一拼接。
 */

const seg = (value) => encodeURIComponent(String(value))

export const endpoints = {
  auth: {
    login: () => '/auth/login',
    register: () => '/auth/register',
    logout: () => '/auth/logout',
    me: () => '/auth/me',
    updateProfile: () => '/auth/me',
    sessions: () => '/auth/sessions',
    revokeSession: (sessionId) => `/auth/sessions/${seg(sessionId)}`,
    changePassword: () => '/auth/password',
  },

  projects: {
    list: () => '/projects',
    create: () => '/projects',
    detail: (projectId) => `/projects/${seg(projectId)}`,
    update: (projectId) => `/projects/${seg(projectId)}`,
    archiveCheck: (projectId) => `/projects/${seg(projectId)}/archive-check`,
    stages: (projectId) => `/projects/${seg(projectId)}/stages`,
    members: (projectId) => `/projects/${seg(projectId)}/members`,
    memberCandidates: (projectId) => `/projects/${seg(projectId)}/member-candidates`,
    items: (projectId) => `/projects/${seg(projectId)}/items`,
    auditLogs: (projectId) => `/projects/${seg(projectId)}/audit-logs`,
    delegations: (projectId) => `/projects/${seg(projectId)}/delegations`,
  },

  items: {
    list: () => '/items',
    create: () => '/items',
    batchUpdate: () => '/items/batch',
    detail: (itemId) => `/items/${seg(itemId)}`,
    update: (itemId) => `/items/${seg(itemId)}`,
    cancel: (itemId) => `/items/${seg(itemId)}/cancel`,
    reopen: (itemId) => `/items/${seg(itemId)}/reopen`,
    block: (itemId) => `/items/${seg(itemId)}/block`,
    unblock: (itemId) => `/items/${seg(itemId)}/unblock`,
    acceptance: (itemId) => `/items/${seg(itemId)}/acceptance`,
    deliverables: (itemId) => `/items/${seg(itemId)}/deliverables`,
    deliverablesUpload: (itemId) => `/items/${seg(itemId)}/deliverables/upload`,
    deliverableFile: (deliverableId) => `/deliverables/${seg(deliverableId)}/file`,
    dependencies: (itemId) => `/items/${seg(itemId)}/dependencies`,
    downstream: (itemId) => `/items/${seg(itemId)}/downstream`,
    impact: (itemId) => `/items/${seg(itemId)}/impact`,
    delegate: (itemId) => `/items/${seg(itemId)}/delegate`,
  },

  discussions: {
    list: () => '/discussions',
    create: () => '/discussions',
    events: () => '/discussions/events',
    detail: (discussionId) => `/discussions/${seg(discussionId)}`,
    messages: (discussionId) => `/discussions/${seg(discussionId)}/messages`,
    convert: (discussionId) => `/discussions/${seg(discussionId)}/convert`,
  },

  notifications: {
    list: () => '/notifications',
    events: () => '/notifications/events',
    read: (notificationId) => `/notifications/${seg(notificationId)}/read`,
    unread: (notificationId) => `/notifications/${seg(notificationId)}/unread`,
    readAll: () => '/notifications/read-all',
    subscriptions: () => '/notifications/subscriptions',
    saveSubscriptions: (projectId) => `/notifications/subscriptions/${seg(projectId)}`,
  },

  changes: {
    list: () => '/changes',
    create: () => '/changes',
    detail: (changeId) => `/changes/${seg(changeId)}`,
    approve: (changeId) => `/changes/${seg(changeId)}/approve`,
    revise: (changeId) => `/changes/${seg(changeId)}/revise`,
    reject: (changeId) => `/changes/${seg(changeId)}/reject`,
  },

  contributions: {
    list: () => '/contributions',
    confirm: (contributionId) => `/contributions/${seg(contributionId)}/confirm`,
    dispute: (contributionId) => `/contributions/${seg(contributionId)}/dispute`,
    create: () => '/contributions',
    generate: () => '/contributions/generate',
    supplement: (contributionId) => `/contributions/${seg(contributionId)}/supplement`,
    correct: (contributionId) => `/contributions/${seg(contributionId)}/correct`,
    resolve: (contributionId) => `/contributions/${seg(contributionId)}/resolve`,
  },

  search: () => '/search',
  audit: () => '/audit',
  auditExport: () => '/audit/export',

  // AI 从讨论提取待审核事项（项目管理端 ai/* 路由）
  ai: {
    settings: (projectId) => `/projects/${seg(projectId)}/ai/settings`,
    test: (projectId) => `/projects/${seg(projectId)}/ai/test`,
    extract: (projectId) => `/projects/${seg(projectId)}/ai/extractions`,
    proposals: (projectId) => `/projects/${seg(projectId)}/ai/proposals`,
    runs: (projectId) => `/projects/${seg(projectId)}/ai/runs`,
    approve: (proposalId) => `/ai/proposals/${seg(proposalId)}/approve`,
    reject: (proposalId) => `/ai/proposals/${seg(proposalId)}/reject`,
    wallet: () => '/ai/wallet',
    subscribe: () => '/ai/wallet/subscribe',
    userKeys: () => '/me/ai-keys',
    userKey: (keyId) => `/me/ai-keys/${seg(keyId)}`,
  },

  delegations: {
    // 可选 AI 成员列表（t3 额外提供）
    agents: () => '/agents',
    agentCatalog: () => '/agents/catalog',
    projectAgents: (projectId) => `/projects/${seg(projectId)}/agents`,
    projectAgent: (projectId, userId) => `/projects/${seg(projectId)}/agents/${seg(userId)}`,
    list: (projectId) => `/projects/${seg(projectId)}/delegations`,
    accept: (delegationId) => `/agent-delegations/${seg(delegationId)}/accept`,
    complete: (delegationId) => `/agent-delegations/${seg(delegationId)}/complete`,
    return: (delegationId) => `/agent-delegations/${seg(delegationId)}/return`,
  },

  // FR-13 / UC-09 智能体部门承接与委派：部门配置、承接登记、部门内子事项指派
  departments: {
    list: (projectId) => `/projects/${seg(projectId)}/departments`,
    create: (projectId) => `/projects/${seg(projectId)}/departments`,
    detail: (projectId, departmentId) => `/projects/${seg(projectId)}/departments/${seg(departmentId)}`,
    update: (projectId, departmentId) => `/projects/${seg(projectId)}/departments/${seg(departmentId)}`,
    remove: (projectId, departmentId) => `/projects/${seg(projectId)}/departments/${seg(departmentId)}`,
    undertakings: (projectId) => `/projects/${seg(projectId)}/department-undertakings`,
    undertake: (itemId) => `/items/${seg(itemId)}/department-undertaking`,
    assign: (undertakingId) => `/department-undertakings/${seg(undertakingId)}/assignments`,
    revoke: (assignmentId) => `/department-assignments/${seg(assignmentId)}/revoke`,
  },

  // FR-06 自由画布：布局节点（工作事项 / 资料卡）与批量坐标保存
  canvas: {
    board: (projectId) => `/projects/${seg(projectId)}/canvas`,
    nodes: (projectId) => `/projects/${seg(projectId)}/canvas/nodes`,
    node: (projectId, nodeId) => `/projects/${seg(projectId)}/canvas/nodes/${seg(nodeId)}`,
    layout: (projectId) => `/projects/${seg(projectId)}/canvas/layout`,
  },

  // FR-05 项目资料库：可链接到事项/其他资料的文档、决策与成果记录
  resources: {
    list: (projectId) => `/projects/${seg(projectId)}/resources`,
    create: (projectId) => `/projects/${seg(projectId)}/resources`,
    detail: (resourceId) => `/resources/${seg(resourceId)}`,
    links: (resourceId) => `/resources/${seg(resourceId)}/links`,
    link: (linkId) => `/resource-links/${seg(linkId)}`,
    itemResources: (itemId) => `/items/${seg(itemId)}/resources`,
  },

  // FR-12 项目数据可携带：导出（JSON/CSV）、owner 完整备份、从备份恢复为新项目
  projectData: {
    export: (projectId) => `/projects/${seg(projectId)}/export`,
    backup: (projectId) => `/projects/${seg(projectId)}/backup`,
    backupPackage: (projectId) => `/projects/${seg(projectId)}/backup-package`,
    calendar: (projectId) => `/projects/${seg(projectId)}/calendar.ics`,
    restore: () => '/projects/restore',
    restorePackage: () => '/projects/restore-package',
  },
}
