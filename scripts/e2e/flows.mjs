// 四条主流程（FLOW-A～FLOW-D）：全部通过真实 HTTP 会话与 API 调用完成，不直接修改业务表。

import {
  S,
  api,
  ctx,
  detailOf,
  expectError,
  expectKeys,
  expectPaginated,
  expectStatus,
  idsOf,
  jsonDetail,
  makeSession,
  runCheck,
} from './harness.mjs';
import { existsSync } from 'node:fs';

function isObjLike(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function runFlows() {
  const opts = ctx.opts;
  const G = '主流程';

  await runCheck(G, 'FLOW-A', '流程 A：登录 → 看板 → 详情提交成果 → 验收通过 → 审计留痕', async (c) => {
    const session = makeSession('flowA-chen');
    const login = await api(session, 'POST', '/auth/login', { username: 'chen', password: 'demo1234' });
    if (!expectStatus(c, login, 200, 'flowA 登录 chen')) return;
    c.eq(login.json?.user?.id, 'u-chen', 'flowA 登录 user.id');
    c.ok(Boolean(session.cookie), 'flowA 会话 Cookie');
    // 看板数据（与 BoardView 同源：GET /items?project=hesio）
    const board = await api(session, 'GET', '/items?project=hesio&pageSize=100');
    if (!expectPaginated(c, board, 'flowA 看板 GET /items')) return;
    const reviews = board.json.items.filter((item) => item.status === 'review');
    c.includes(idsOf(reviews), 'HE-0166', '看板 review 列含 HE-0166');
    const col = (status) => board.json.items.filter((item) => item.status === status).length;
    c.ok(!board.json.items.some((item) => item.draft === true), '看板数据无 draft 数据');
    c.note(`看板列：todo ${col('todo')} / doing ${col('doing')} / review ${reviews.length} / done ${col('done')}，review 列含 HE-0166`);
    // 详情：提交前
    const before = await api(session, 'GET', '/items/HE-0166');
    if (!expectStatus(c, before, 200, 'flowA 提交前 GET /items/HE-0166')) return;
    c.eq(before.json?.status, 'review', '提交前 HE-0166.status');
    c.eq(before.json?.deliverables?.length, 1, '提交前交付物数量');
    c.eq(before.json?.deliverables?.[0]?.version, 'v1', '提交前交付物版本');
    c.ok(Array.isArray(before.json?.acceptance) && before.json.acceptance.length === 2 && before.json.acceptance.every((entry) => entry.done === true), '提交前验收条件 2 条均已勾选');
    // 提交成果
    const deliverableName = `E2E 验收报告-${opts.runTag}.md`;
    const created = await api(session, 'POST', '/items/HE-0166/deliverables', { name: deliverableName, size: '12 KB', notes: 'e2e-verify' });
    let dlv = null;
    if (expectStatus(c, created, 201, 'flowA POST /items/HE-0166/deliverables')) {
      dlv = created.json;
      expectKeys(c, dlv, ['id', 'version', 'name', 'size', 'uploadedBy', 'uploadedAt', 'status', 'notes'], 'DeliverableDto');
      c.ok(typeof dlv.id === 'string' && dlv.id.length > 0, '交付物 id 非空');
      c.eq(dlv.version, 'v2', '追加交付物版本');
      c.eq(dlv.name, deliverableName, '交付物名称');
      c.eq(dlv.size, '12 KB', '交付物大小');
      c.eq(dlv.uploadedBy?.id, 'u-chen', '交付物上传人');
      c.eq(dlv.status, 'submitted', '交付物状态');
      c.eq(dlv.notes, 'e2e-verify', '交付物备注');
      c.match(dlv.uploadedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, '交付物 uploadedAt ISO8601');
    }
    // 详情：提交后（历史保留 v1 + 新版本 v2）
    const afterSubmit = await api(session, 'GET', '/items/HE-0166');
    if (expectStatus(c, afterSubmit, 200, 'flowA 提交后 GET /items/HE-0166')) {
      c.eq(afterSubmit.json?.deliverables?.length, 2, '提交后交付物数量');
      c.eq(afterSubmit.json?.deliverables?.map((entry) => entry.version).join(','), 'v1,v2', '交付物版本序列');
      c.eq(afterSubmit.json?.deliverables?.[0]?.name, '筛选条交互说明.pdf', '历史交付物 v1 保留');
      c.eq(afterSubmit.json?.deliverables?.[1]?.name, deliverableName, '新交付物 v2 名称');
      c.eq(afterSubmit.json?.status, 'review', '提交成果不改变事项状态');
    }
    // 验收通过
    const accepted = await api(session, 'PATCH', '/items/HE-0166', { status: 'done' });
    if (expectStatus(c, accepted, 200, 'flowA PATCH /items/HE-0166 {status:done}')) {
      c.eq(accepted.json?.id, 'HE-0166', '通过返回 id');
      c.eq(accepted.json?.status, 'done', '验收通过后 status');
    }
    const afterAccept = await api(session, 'GET', '/items/HE-0166');
    if (expectStatus(c, afterAccept, 200, 'flowA 通过后 GET /items/HE-0166')) {
      c.eq(afterAccept.json?.status, 'done', '通过后详情 status');
      c.eq(afterAccept.json?.deliverables?.length, 2, '通过后交付物仍 2 个');
      c.ok(afterAccept.json?.acceptance?.every((entry) => entry.done === true), '通过后验收条件仍全部勾选');
    }
    const doneList = await api(session, 'GET', '/items?project=hesio&status=done&pageSize=100');
    if (expectPaginated(c, doneList, 'flowA done 列')) c.includes(idsOf(doneList.json.items), 'HE-0166', 'done 列包含 HE-0166');
    const reviewList = await api(session, 'GET', '/items?project=hesio&status=review&pageSize=100');
    if (expectPaginated(c, reviewList, 'flowA review 列')) c.ok(!idsOf(reviewList.json.items).includes('HE-0166'), 'review 列不再包含 HE-0166');
    // 审计留痕
    const audit = await api(session, 'GET', '/audit?project=hesio&pageSize=100');
    if (!expectPaginated(c, audit, 'flowA GET /audit?project=hesio&pageSize=100')) return;
    const entries = audit.json.items;
    const acceptEntry = entries.find((entry) => entry.action === 'accept' && entry.targetType === 'item' && entry.targetId === 'HE-0166' && entry.actor?.id === 'u-chen');
    if (c.ok(Boolean(acceptEntry), '审计缺少 HE-0166 的 accept 记录')) {
      const detail = jsonDetail(acceptEntry);
      c.ok(isObjLike(detail), 'accept 审计 detail 应为 JSON 字符串');
      c.eq(detail?.before?.status, 'review', 'accept 审计 before.status');
      c.eq(detail?.after?.status, 'done', 'accept 审计 after.status');
      c.ok(typeof acceptEntry.createdAt === 'string' && acceptEntry.createdAt.length > 0, 'accept 审计 createdAt 非空');
      c.ok(typeof acceptEntry.ip === 'string' && acceptEntry.ip.length > 0, 'accept 审计记录了请求 ip');
    }
    const dlvEntry = entries.find((entry) => entry.action === 'create' && entry.targetType === 'deliverable' && entry.targetId === dlv?.id);
    if (c.ok(Boolean(dlvEntry), '审计缺少新交付物 create 记录')) {
      c.eq(dlvEntry.projectId, 'hesio', '交付物审计 projectId');
      c.eq(dlvEntry.actor?.id, 'u-chen', '交付物审计 actor');
      c.match(dlvEntry.targetLabel, /HE-0166/, '交付物审计 targetLabel 含 HE-0166');
      const detail = jsonDetail(dlvEntry);
      c.eq(detail?.before?.versionCount, 1, '交付物审计 before.versionCount');
      c.eq(detail?.after?.version, 'v2', '交付物审计 after.version');
      c.eq(detail?.after?.name, deliverableName, '交付物审计 after.name');
    }
    c.eq(audit.json.total, entries.length, 'flowA 审计 total 与 items 一致（pageSize=100 覆盖）');
    c.note(`chen 登录 → 看板 review 列含 HE-0166 → 提交交付物 v2「${deliverableName}」（v1 保留）→ PATCH done 200 → done 列含 HE-0166、review 列移除 → 审计新增 accept(HE-0166, before review→after done, ip=${acceptEntry?.ip ?? '?'}) 与 create(deliverable ${dlv?.id ?? '?'}, v2)；hesio 审计 total=${audit.json.total}`);
  });

  await runCheck(G, 'FLOW-B', '流程 B：讨论转事项 → 新事项可查 → 讨论回写/系统消息/审计/重复转 409', async (c) => {
    const chen = ctx.sessions.get('chen');
    const zhao = ctx.sessions.get('zhao');
    const beforeList = await api(chen, 'GET', '/discussions?project=hesio');
    if (expectPaginated(c, beforeList, 'flowB 转前讨论列表')) {
      const ds1 = beforeList.json.items.find((item) => item.id === 'ds-1');
      c.ok(Boolean(ds1), '转前讨论列表缺少 ds-1');
      c.eq(ds1?.convertedItemId, null, '转前 ds-1.convertedItemId');
    }
    const title = `E2E 转事项-${opts.runTag}`;
    const convertBody = {
      title,
      type: 'task',
      ownerId: 'u-chen',
      stageId: 'hesio:development',
      acceptance: ['验收条件一：新事项可按标题检索', '验收条件二：转化与创建全程留痕'],
      dueDate: '2025-12-12',
    };
    const res = await api(chen, 'POST', '/discussions/ds-1/convert', convertBody);
    let item = null;
    if (expectStatus(c, res, 201, 'flowB POST /discussions/ds-1/convert')) {
      expectKeys(c, res.json, ['item', 'discussion'], 'convert 响应');
      item = res.json?.item;
      if (c.ok(isObjLike(item), 'convert.item 缺失')) {
        expectKeys(c, item, ['id', 'code', 'title', 'type', 'status', 'projectId', 'stageId', 'owner', 'acceptance', 'dueDate'], 'convert.item');
        c.ok(typeof item.id === 'string' && item.id.length > 0, '新事项 id 非空');
        // 事项编号统一为 HE-<4 位序号>（hesio 项目 key 应为 HE；旧实现误用 HES，已由 t10 修复）。
        c.match(item.code, /^HE-\d{4}$/, '新事项编号格式 HE-xxxx');
        const seedCodes = ['HE-0112', 'HE-0118', 'HE-0125', 'HE-0131', 'HE-0135', 'HE-0138', 'HE-0140', 'HE-0142', 'HE-0144', 'HE-0146', 'HE-0148', 'HE-0150', 'HE-0151', 'HE-0153', 'HE-0159', 'HE-0160', 'HE-0162', 'HE-0163', 'HE-0164', 'HE-0165', 'HE-0166'];
        c.ok(!seedCodes.includes(item.code), `新事项编号 ${item.code} 不应与种子事项冲突`);
        c.eq(item.title, title, '新事项 title');
        c.eq(item.type, 'task', '新事项 type');
        c.eq(item.status, 'todo', '新事项初始 status');
        c.eq(item.projectId, 'hesio', '新事项 projectId');
        c.eq(item.stageId, 'hesio:development', '新事项 stageId');
        c.eq(item.owner?.id, 'u-chen', '新事项 owner.id');
        c.eq(item.dueDate, '2025-12-12', '新事项 dueDate');
        c.eq(item.acceptance?.length, 2, '新事项验收条件条数');
        c.ok((item.acceptance ?? []).every((entry) => entry.done === false && typeof entry.text === 'string'), '新事项验收条件初始 done=false 且含 text');
        c.includes((item.acceptance ?? []).map((entry) => entry.text), '验收条件一：新事项可按标题检索', '新事项验收条件文本');
        c.ok(typeof item.description === 'string' && item.description.includes('讨论'), '新事项 description 标注来源于讨论');
      }
      const discussion = res.json?.discussion;
      if (c.ok(isObjLike(discussion), 'convert.discussion 缺失')) {
        c.eq(discussion.id, 'ds-1', 'convert.discussion.id');
        c.eq(discussion.convertedItemId, item?.id, 'convert.discussion.convertedItemId');
        c.eq(discussion.messageCount, 4, 'convert.discussion.messageCount');
        c.eq(discussion.messages?.length, 4, 'convert.discussion.messages 条数');
        const last = discussion.messages?.at(-1);
        c.eq(last?.kind, 'system', '转化后追加的消息 kind');
        c.ok(typeof last?.body === 'string' && last.body.includes('已转化为事项') && last.body.includes(item?.code ?? '\u0000') && last.body.includes(title), '系统消息正文包含「已转化为事项」、编号与标题');
        c.eq(last?.author?.id, 'u-chen', '系统消息 author.id 为操作者');
      }
    }
    S.flowBItem = item;
    const itemId = item?.id;
    if (!itemId) return;
    const detail = await api(chen, 'GET', `/items/${encodeURIComponent(itemId)}`);
    if (expectStatus(c, detail, 200, 'flowB GET 新事项详情')) {
      c.eq(detail.json?.id, itemId, '新事项详情 id');
      c.eq(detail.json?.title, title, '新事项详情 title');
      c.eq(detail.json?.status, 'todo', '新事项详情 status');
      c.eq(detail.json?.acceptance?.length, 2, '新事项详情验收条件条数');
    }
    const search = await api(chen, 'GET', `/items?project=hesio&q=${encodeURIComponent(title)}&pageSize=100`);
    if (expectPaginated(c, search, 'flowB 按标题搜索新事项')) {
      c.ok(search.json.total >= 1, '按新标题搜索 total ≥ 1');
      c.includes(idsOf(search.json.items), itemId, '按新标题搜索命中新事项');
    }
    const list = await api(chen, 'GET', '/items?project=hesio&pageSize=100');
    if (expectPaginated(c, list, 'flowB 事项列表')) {
      c.eq(list.json.total, 24, '转事项后 hesio 事项总数（23 + 1）');
      c.includes(idsOf(list.json.items), itemId, '事项列表包含新事项');
    }
    const dsAfter = await api(chen, 'GET', '/discussions/ds-1');
    if (expectStatus(c, dsAfter, 200, 'flowB 复查 ds-1')) {
      c.eq(dsAfter.json?.convertedItemId, itemId, 'ds-1.convertedItemId 回写');
      c.eq(dsAfter.json?.messages?.length, 4, 'ds-1.messages 条数');
      c.eq(dsAfter.json?.messages?.at(-1)?.kind, 'system', 'ds-1 最后一条为系统消息');
      c.eq(dsAfter.json?.messageCount, 4, 'ds-1.messageCount');
    }
    const dlist = await api(chen, 'GET', '/discussions?project=hesio');
    if (expectPaginated(c, dlist, 'flowB 转后讨论列表')) {
      c.eq(dlist.json.total, 4, '转事项不新增讨论（total 仍 4）');
      const ds1 = dlist.json.items.find((entry) => entry.id === 'ds-1');
      c.eq(ds1?.convertedItemId, itemId, '讨论列表 convertedItemId');
      c.eq(ds1?.messageCount, 4, '讨论列表 messageCount');
    }
    expectError(c, await api(chen, 'POST', '/discussions/ds-1/convert', convertBody), 409, 'conflict', '重复转 ds-1');
    expectError(c, await api(zhao, 'POST', '/discussions/ds-2/convert', { ownerId: 'u-chen', acceptance: ['x'] }), 403, 'forbidden', 'zhao viewer 转 ds-2');
    const ds2 = await api(chen, 'GET', '/discussions/ds-2');
    if (expectStatus(c, ds2, 200, '复查 ds-2')) c.eq(ds2.json?.convertedItemId, null, 'zhao 被拒后 ds-2 不应被转化');
    const audit = await api(chen, 'GET', '/audit?project=hesio&pageSize=100');
    let convertDetail = '';
    if (expectPaginated(c, audit, 'flowB 审计列表')) {
      const createEntry = audit.json.items.find((entry) => entry.action === 'create' && entry.targetType === 'item' && entry.targetId === itemId && entry.actor?.id === 'u-chen');
      if (c.ok(Boolean(createEntry), '审计缺少新事项 create 记录')) {
        const detailJson = jsonDetail(createEntry);
        c.eq(detailJson?.after?.title, title, '新事项 create 审计 after.title');
        c.eq(detailJson?.after?.status, 'todo', '新事项 create 审计 after.status');
      }
      const convertEntry = audit.json.items.find((entry) => entry.action === 'update' && entry.targetType === 'discussion' && entry.targetId === 'ds-1' && entry.actor?.id === 'u-chen');
      if (c.ok(Boolean(convertEntry), '审计缺少讨论转化 update 记录')) {
        convertDetail = convertEntry.detail;
        c.ok(typeof convertEntry.detail === 'string' && convertEntry.detail.includes('讨论转化为事项') && convertEntry.detail.includes(item.code), '讨论转化审计 detail 文案');
      }
    }
    c.note(`chen 将 ds-1 转为 ${item.code}（${itemId}）：201 {item,discussion}；新事项 todo/owner chen/stage hesio:development/验收 2 条；ds-1.convertedItemId=${itemId}、messageCount=4（追加系统消息）；可按标题检索到；hesio 事项 total=24；重复转 409 conflict；zhao 转 ds-2 403 且 ds-2 仍未转；审计含 create(item ${itemId}, after.title=${title}) 与 update(discussion ds-1, detail=「${convertDetail}」)`);
  });

  await runCheck(G, 'FLOW-C', '流程 C：计划变更申请 → 批准 → 事项 stage/due 更新 → 逐条审计/通知/重复审批 409', async (c) => {
    const chen = ctx.sessions.get('chen');
    const zhao = ctx.sessions.get('zhao');
    const zhou = ctx.sessions.get('zhou');
    const wang = ctx.sessions.get('wang');
    const before = await api(chen, 'GET', '/items/HE-0153');
    if (!expectStatus(c, before, 200, 'flowC 变更前 GET /items/HE-0153')) return;
    c.eq(before.json?.stageId, 'hesio:testing', '变更前 HE-0153.stageId');
    c.eq(before.json?.dueDate, '2025-11-30', '变更前 HE-0153.dueDate');
    c.eq(before.json?.status, 'todo', '变更前 HE-0153.status');
    c.eq(before.json?.owner?.id, 'u-wang', '变更前 HE-0153.owner.id');
    const auditBefore = await api(chen, 'GET', '/audit?project=hesio&pageSize=100');
    if (!expectPaginated(c, auditBefore, 'flowC 申请前审计列表')) return;
    const auditTotalBefore = auditBefore.json.total;
    c.eq(auditTotalBefore, auditBefore.json.items.length, '申请前审计 total 与 items 一致（pageSize=100 覆盖）');
    const title = `E2E 计划变更-${opts.runTag}`;
    const reason = '端到端验证：批准后 HE-0153 进入发布阶段并顺延截止日期';
    const created = await api(chen, 'POST', '/changes', {
      projectId: 'hesio',
      title,
      reason,
      items: [{ itemId: 'HE-0153', stageId: 'hesio:release', dueDate: '2025-12-05' }],
      reviewers: ['u-chen'],
    });
    let cr = null;
    if (expectStatus(c, created, 201, 'flowC POST /changes')) {
      cr = created.json;
      expectKeys(c, cr, ['id', 'code', 'projectId', 'title', 'applicant', 'status', 'before', 'after', 'reason', 'impact', 'reviewers', 'affectedItems', 'decisionReason', 'decidedBy', 'decidedAt', 'createdAt', 'updatedAt'], 'ChangeRequestDto');
      c.ok(typeof cr.id === 'string' && cr.id.length > 0, '新变更 id 非空');
      c.match(cr.code, /^CR-\d+$/, '新变更编号格式');
      c.ok(!['CR-08', 'CR-09', 'CR-10'].includes(cr.code), '新变更编号不与种子冲突');
      c.eq(cr.projectId, 'hesio', '新变更 projectId');
      c.eq(cr.title, title, '新变更 title');
      c.eq(cr.reason, reason, '新变更 reason');
      c.eq(cr.status, 'pending', '新变更初始 status');
      c.eq(cr.applicant?.id, 'u-chen', '新变更 applicant.id');
      c.eq(cr.decidedBy, null, '新变更 decidedBy 初始 null');
      c.eq(cr.decidedAt, null, '新变更 decidedAt 初始 null');
      // before 快照
      c.ok(Array.isArray(cr.before?.items) && cr.before.items.length === 1, '新变更 before.items 应 1 条');
      const beforeItem = cr.before?.items?.[0];
      if (c.ok(isObjLike(beforeItem), 'before.items[0] 缺失')) {
        c.eq(beforeItem.id ?? beforeItem.itemId, 'HE-0153', 'before.items[0] 标识');
        c.eq(beforeItem.stageId, 'hesio:testing', 'before.items[0].stageId');
        c.eq(beforeItem.dueDate, '2025-11-30', 'before.items[0].dueDate');
      }
      // after 快照
      c.ok(Array.isArray(cr.after?.items) && cr.after.items.length === 1, '新变更 after.items 应 1 条');
      const afterItem = cr.after?.items?.[0];
      if (c.ok(isObjLike(afterItem), 'after.items[0] 缺失')) {
        c.eq(afterItem.itemId, 'HE-0153', 'after.items[0].itemId');
        c.eq(afterItem.changes?.stageId, 'hesio:release', 'after.items[0].changes.stageId');
        c.eq(afterItem.changes?.dueDate, '2025-12-05', 'after.items[0].changes.dueDate');
        c.eq(afterItem.after?.stageId, 'hesio:release', 'after.items[0].after.stageId');
        c.eq(afterItem.after?.dueDate, '2025-12-05', 'after.items[0].after.dueDate');
        c.eq(afterItem.after?.status, 'todo', 'after.items[0].after.status（未申请变更）');
      }
      c.ok(typeof cr.after?.text === 'string' && cr.after.text.includes('计划调整 1 个事项'), 'after.text 描述');
      c.ok(typeof cr.impact === 'string' && cr.impact.includes('影响 1 个事项'), 'impact 描述');
      c.eq(cr.affectedItems?.length, 1, '新变更 affectedItems 条数');
      c.eq(cr.affectedItems?.[0]?.id, 'HE-0153', '新变更 affectedItems[0].id');
      c.eq(idsOf(cr.reviewers).join(','), 'u-chen', '新变更 reviewers');
    }
    if (!cr?.id) return;
    const changeId = cr.id;
    // 负例：审批人/状态校验、必填理由；均不得产生副作用
    expectError(c, await api(zhao, 'POST', `/changes/${encodeURIComponent(changeId)}/approve`, {}), 403, 'forbidden', 'zhao（viewer 非审批人）approve');
    expectError(c, await api(zhou, 'POST', `/changes/${encodeURIComponent(changeId)}/revise`, { reason: '非审批人' }), 403, 'forbidden', 'zhou（member 非审批人）revise');
    expectError(c, await api(chen, 'POST', `/changes/${encodeURIComponent(changeId)}/revise`, {}), 400, 'validation_error', 'chen revise 无理由');
    expectError(c, await api(chen, 'POST', `/changes/${encodeURIComponent(changeId)}/reject`, { reason: '   ' }), 400, 'validation_error', 'chen reject 空白理由');
    const stillPending = await api(chen, 'GET', `/changes/${encodeURIComponent(changeId)}`);
    if (expectStatus(c, stillPending, 200, '负例后 GET 变更')) c.eq(stillPending.json?.status, 'pending', '负例后变更状态');
    const stillBefore = await api(chen, 'GET', '/items/HE-0153');
    if (expectStatus(c, stillBefore, 200, '负例后 GET HE-0153')) {
      c.eq(stillBefore.json?.stageId, 'hesio:testing', '负例后 HE-0153.stageId');
      c.eq(stillBefore.json?.dueDate, '2025-11-30', '负例后 HE-0153.dueDate');
    }
    // 批准
    const approved = await api(chen, 'POST', `/changes/${encodeURIComponent(changeId)}/approve`, {});
    if (expectStatus(c, approved, 200, 'chen POST /changes/:id/approve')) {
      c.eq(approved.json?.id, changeId, 'approve 返回 id');
      c.eq(approved.json?.code, cr.code, 'approve 返回 code');
      c.eq(approved.json?.status, 'approved', 'approve 后 status');
      c.eq(approved.json?.decidedBy?.id, 'u-chen', 'approve 后 decidedBy.id');
      c.match(approved.json?.decidedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'approve 后 decidedAt ISO8601');
      c.eq(approved.json?.before?.items?.length, 1, 'approve 后保留 before 快照');
      c.eq(approved.json?.after?.items?.[0]?.itemId, 'HE-0153', 'approve 后保留 after 快照');
    }
    expectError(c, await api(chen, 'POST', `/changes/${encodeURIComponent(changeId)}/approve`, {}), 409, 'conflict', '重复 approve');
    expectError(c, await api(chen, 'POST', `/changes/${encodeURIComponent(changeId)}/reject`, { reason: '已通过后再拒绝' }), 409, 'conflict', '已通过后 reject');
    // 事项更新
    const after = await api(chen, 'GET', '/items/HE-0153');
    if (expectStatus(c, after, 200, 'flowC 批准后 GET /items/HE-0153')) {
      c.eq(after.json?.stageId, 'hesio:release', '批准后 HE-0153.stageId');
      c.eq(after.json?.stage?.id, 'hesio:release', '批准后 HE-0153.stage.id');
      c.eq(after.json?.stage?.name, '发布', '批准后 HE-0153.stage.name');
      c.eq(after.json?.dueDate, '2025-12-05', '批准后 HE-0153.dueDate');
      c.eq(after.json?.status, 'todo', '批准后 HE-0153.status 保持不变');
      c.eq(after.json?.owner?.id, 'u-wang', '批准后 HE-0153.owner 保持不变');
    }
    // 逐条审计
    const auditAfter = await api(chen, 'GET', '/audit?project=hesio&pageSize=100');
    let approveDetail = '';
    let itemDetail = {};
    let newAuditCount = 0;
    let auditTotalAfter = auditTotalBefore;
    if (expectPaginated(c, auditAfter, 'flowC 批准后审计列表')) {
      const entries = auditAfter.json.items;
      auditTotalAfter = auditAfter.json.total;
      c.ok(auditAfter.json.total > auditTotalBefore, `批准后审计 total 应增加（申请前 ${auditTotalBefore}，批准后 ${auditAfter.json.total}）`);
      c.eq(auditAfter.json.total, entries.length, '批准后审计 total 与 items 一致（pageSize=100 覆盖）');
      newAuditCount = auditAfter.json.total - auditTotalBefore;
      const approveEntry = entries.find((entry) => entry.action === 'approve' && entry.targetType === 'change_request' && entry.targetId === changeId && entry.actor?.id === 'u-chen');
      if (c.ok(Boolean(approveEntry), '审计缺少 change_request approve 记录')) {
        approveDetail = String(approveEntry.detail ?? '');
        c.ok(new RegExp(cr.code).test(approveEntry.targetLabel ?? ''), 'approve 审计 targetLabel 含变更编号');
        c.ok(typeof approveEntry.detail === 'string' && approveEntry.detail.includes('审批通过') && approveEntry.detail.includes('1 个事项'), 'approve 审计 detail 文案');
        c.ok(typeof approveEntry.ip === 'string' && approveEntry.ip.length > 0, 'approve 审计记录请求 ip');
      }
      const itemEntry = entries.find((entry) => entry.action === 'update' && entry.targetType === 'item' && entry.targetId === 'HE-0153' && entry.actor?.id === 'u-chen');
      if (c.ok(Boolean(itemEntry), '审计缺少批准导致的事项 update 记录')) {
        const detail = jsonDetail(itemEntry);
        itemDetail = detailOf(itemEntry);
        c.ok(isObjLike(detail), '事项 update 审计 detail 应为 JSON 字符串');
        c.eq(detail?.before?.stageId, 'hesio:testing', '事项审计 before.stageId');
        c.eq(detail?.before?.dueDate, '2025-11-30', '事项审计 before.dueDate');
        c.eq(detail?.after?.stageId, 'hesio:release', '事项审计 after.stageId');
        c.eq(detail?.after?.dueDate, '2025-12-05', '事项审计 after.dueDate');
      }
    }
    // 通知事项负责人
    let noticeTitle = '';
    const wangNotes = await api(wang, 'GET', '/notifications');
    if (expectStatus(c, wangNotes, 200, 'flowC wang 通知列表')) {
      const note = (wangNotes.json?.items ?? []).find((entry) => entry.kind === 'change' && entry.title.includes(cr.code) && entry.linkTo === '/items/HE-0153');
      if (c.ok(Boolean(note), `wang 未收到计划变更 ${cr.code} 生效通知（linkTo=/items/HE-0153）`)) {
        noticeTitle = note.title;
        c.eq(note.read, false, '计划变更通知初始 read=false');
        c.ok(typeof note.detail === 'string' && note.detail.includes('HE-0153'), '计划变更通知 detail 含 HE-0153');
      }
    }
    c.note(`chen 申请变更 ${cr.code}（id=${changeId}）→ 201 pending（before HE-0153 testing/2025-11-30 → after release/2025-12-05）；zhao/zhou 审批 403、缺理由 400、负例后仍 pending；chen approve → 200 approved（decidedBy chen）；HE-0153 → hesio:release（发布）/2025-12-05（status=todo、owner 不变）；重复审批 409 conflict；审计 total ${auditTotalBefore} → ${auditTotalAfter}（+${newAuditCount}），含 approve「${approveDetail}」及 item update(HE-0153) before ${itemDetail.before?.stageId}/${itemDetail.before?.dueDate} → after ${itemDetail.after?.stageId}/${itemDetail.after?.dueDate}；wang 收到 change 通知「${noticeTitle}」→ /items/HE-0153`);
  });

  await runCheck(G, 'FLOW-D', '流程 D：viewer 搜索只看到计数（隐藏内容不泄露）+ 只读权限', async (c) => {
    // seed 中 ds 项目无任何可检索内容，viewer zhao 的 hiddenCount 恒为 0。
    // 前置：由 ds owner zhou 在 ds 建一条带唯一标记的讨论，作为“隐藏项目内容”的正对照。
    const zhou = ctx.sessions.get('zhou');
    const zhao = makeSession('flowD-zhao');
    const marker = `星河E2E-${opts.runTag}`;
    const hiddenTitle = `${marker} 内测隐藏标记讨论`;
    const hidden = await api(zhou, 'POST', '/discussions', { projectId: 'ds', title: hiddenTitle, topic: '仅 ds 成员可见的隐藏内容', body: 'hidden marker for viewer search count' });
    let hiddenId = null;
    if (expectStatus(c, hidden, 201, 'flowD 前置：zhou 在 ds 创建隐藏标记讨论')) {
      hiddenId = hidden.json?.id;
      c.ok(typeof hiddenId === 'string' && hiddenId.length > 0, '隐藏标记讨论 id 非空');
      c.eq(hidden.json?.projectId, 'ds', '隐藏标记讨论 projectId');
      c.eq(hidden.json?.title, hiddenTitle, '隐藏标记讨论 title');
    }
    if (!hiddenId) return;
    // zhou 正对照：自己能看到该讨论出现在搜索结果
    const zhouSearch = await api(zhou, 'GET', `/search?q=${encodeURIComponent(marker)}`);
    if (expectStatus(c, zhouSearch, 200, 'flowD zhou（ds owner）搜索标记词')) {
      c.includes(idsOf(zhouSearch.json?.discussions), hiddenId, 'zhou 搜索标记词应命中 ds 讨论');
        // 标记词仅出现在 zhou 自己可见的 ds 项目中；zhou 不可见的只有 campus，其内容不含该标记词。
        c.eq(zhouSearch.json?.hiddenCount, 0, 'zhou 搜标记词的 hiddenCount（隐藏项目 campus 无该词命中）');
    }
    // 登录 viewer zhao（全新会话）
    const login = await api(zhao, 'POST', '/auth/login', { username: 'zhao', password: 'demo1234' });
    if (!expectStatus(c, login, 200, 'flowD zhao 登录')) return;
    c.eq(login.json?.user?.id, 'u-zhao', 'flowD 登录 user.id');
    c.ok(Boolean(zhao.cookie), 'flowD zhao 会话 Cookie');
    S.zhaoFlowSession = zhao;
    const projects = await api(zhao, 'GET', '/projects');
    if (expectStatus(c, projects, 200, 'flowD zhao 项目列表')) {
      c.eq(idsOf(projects.json?.items).sort().join(','), 'campus,hesio', 'zhao 可见项目');
      c.ok((projects.json?.items ?? []).every((item) => item.role === 'viewer'), 'zhao 在可见项目均为 viewer');
    }
    // zhao 对隐藏项目无任何读取权限
    expectError(c, await api(zhao, 'GET', '/projects/ds'), 403, 'forbidden', 'zhao GET /projects/ds');
    expectError(c, await api(zhao, 'GET', `/discussions/${encodeURIComponent(hiddenId)}`), 403, 'forbidden', 'zhao GET 隐藏讨论详情');
    expectError(c, await api(zhao, 'GET', '/discussions?project=ds'), 403, 'forbidden', 'zhao GET /discussions?project=ds');
    expectError(c, await api(zhao, 'GET', `/search?q=${encodeURIComponent(marker)}&project=ds`), 403, 'forbidden', 'zhao GET /search?project=ds');
    // 关键断言：搜索唯一标记词 → 四个结果数组均为空，只看到 hiddenCount=1
    const zhaoMarker = await api(zhao, 'GET', `/search?q=${encodeURIComponent(marker)}`);
    if (!expectStatus(c, zhaoMarker, 200, 'flowD zhao 搜索唯一标记词')) return;
    const m = zhaoMarker.json;
    for (const key of ['matters', 'discussions', 'changes', 'people']) {
      c.ok(Array.isArray(m[key]), `zhao 搜索 ${key} 非数组`);
      c.eq(m[key]?.length, 0, `zhao 搜索唯一标记词 ${key} 应为空（不泄露隐藏内容）`);
    }
    c.eq(m.hiddenCount, 1, 'zhao 搜索唯一标记词 hiddenCount（仅计数 1，不返回内容）');
    // 泛词「内测」：可见项目结果正常返回，隐藏命中只计入 hiddenCount
    const zhaoBroad = await api(zhao, 'GET', `/search?q=${encodeURIComponent('内测')}`);
    if (!expectStatus(c, zhaoBroad, 200, 'flowD zhao 搜索「内测」')) return;
    const b = zhaoBroad.json;
    c.ok(b.matters?.length >= 1, 'zhao 搜索「内测」应返回可见项目事项');
    c.ok(b.matters.every((item) => ['hesio', 'campus'].includes(item.projectId)), 'zhao 搜索「内测」matters 仅来自 hesio/campus');
    c.ok(b.discussions.every((item) => ['hesio', 'campus'].includes(item.projectId)), 'zhao 搜索「内测」discussions 仅来自 hesio/campus');
    c.ok(b.changes.every((item) => ['hesio', 'campus'].includes(item.projectId)), 'zhao 搜索「内测」changes 仅来自 hesio/campus');
    c.ok(!b.matters.some((item) => item.projectId === 'ds'), 'zhao 搜索「内测」matters 不含 ds');
    c.ok(!b.discussions.some((item) => item.id === hiddenId || /星河E2E/.test(item.title)), 'zhao 搜索「内测」discussions 不含隐藏标记讨论');
    c.eq(b.hiddenCount, 1, 'zhao 搜索「内测」hiddenCount（仅 ds 隐藏讨论 1 条）');
    // 项目内搜索不泄露：zhao 在 hesio 内搜标记词 → 0 结果、hiddenCount=0（不跨到 ds 计数）
    const zhaoScoped = await api(zhao, 'GET', `/search?q=${encodeURIComponent(marker)}&project=hesio`);
    if (expectStatus(c, zhaoScoped, 200, 'flowD zhao 在 hesio 内搜索标记词')) {
      c.eq(zhaoScoped.json?.matters?.length, 0, '项目内搜索标记词 matters 为空');
      c.eq(zhaoScoped.json?.discussions?.length, 0, '项目内搜索标记词 discussions 为空');
      c.eq(zhaoScoped.json?.hiddenCount, 0, '项目内搜索 hiddenCount=0');
    }
    // viewer 只读：写操作 403 且无副作用
    const itemBefore = await api(zhao, 'GET', '/items/HE-0142');
    if (!expectStatus(c, itemBefore, 200, 'flowD zhao 读取 HE-0142')) return;
    c.eq(itemBefore.json?.title, '登录态失效时前端未跳转', '只读基线 HE-0142.title');
    expectError(c, await api(zhao, 'PATCH', '/items/HE-0142', { title: 'viewer 越权改写' }), 403, 'forbidden', 'zhao PATCH HE-0142');
    // 使用通过 zod 校验的合法载荷，确保触达角色守卫（而不是先被 400 参数校验拦截）。
    expectError(c, await api(zhao, 'POST', '/items', { projectId: 'hesio', title: 'viewer 越权新建', ownerId: 'u-zhao', stageId: 'hesio:design', acceptance: [{ text: '不应创建' }] }), 403, 'forbidden', 'zhao POST /items');
    expectError(c, await api(zhao, 'POST', '/discussions', { projectId: 'hesio', title: 'viewer 越权讨论' }), 403, 'forbidden', 'zhao POST /discussions');
    expectError(c, await api(zhao, 'POST', '/changes', { projectId: 'hesio', title: 'viewer 越权变更', reason: 'x', items: [{ itemId: 'HE-0153', dueDate: '2026-01-01' }] }), 403, 'forbidden', 'zhao POST /changes');
    expectError(c, await api(zhao, 'GET', '/audit?project=hesio'), 403, 'forbidden', 'zhao GET /audit?project=hesio');
    const itemAfter = await api(zhao, 'GET', '/items/HE-0142');
    if (expectStatus(c, itemAfter, 200, 'flowD 越权尝试后读取 HE-0142')) c.eq(itemAfter.json?.title, '登录态失效时前端未跳转', '越权尝试后 HE-0142.title 不变');
    const itemsAfter = await api(zhao, 'GET', '/items?project=hesio&pageSize=100');
    if (expectPaginated(c, itemsAfter, 'flowD 越权尝试后事项列表')) c.eq(itemsAfter.json.total, 24, '越权尝试后 hesio 事项 total 不变（23 + Flow B 的 1）');
    c.note(`前置：zhou（ds owner）在 ds 建隐藏讨论「${hiddenTitle}」（${hiddenId}），zhou 搜标记词可见且 hiddenCount=0（其唯一不可见项目 campus 无该词命中）；zhao（viewer，仅 hesio+campus）搜同一标记词：matters/discussions/changes/people 全为 0、hiddenCount=1（只看到计数，不泄露隐藏讨论内容）；zhao 搜「内测」：返回 ${b.matters.length} 条可见事项（仅 hesio/campus，含 campus 的 HE-0162）+ discussions ${b.discussions.length} 条 + changes ${b.changes.length} 条，hiddenCount=1（仅 ds 隐藏标记讨论），不含隐藏 ds 讨论；zhao 读隐藏讨论详情 403、搜 ds 403、项目内搜标记词 0 条；zhao 写事项/讨论/变更 403 且无副作用；审计 403`);
  });
}

void existsSync;
