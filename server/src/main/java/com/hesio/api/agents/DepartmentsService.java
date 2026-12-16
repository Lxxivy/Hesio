package com.hesio.api.agents;

import com.hesio.api.items.ItemsService;
import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.ProjectAccessService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * FR-13 / UC-09 智能体部门承接与委派。
 *
 * <p>部门、经理与执行成员都是项目内已配置的 AI 成员；项目负责人把父事项交给部门，
 * 部门经理（或项目 owner/member 在系统内代办）只能把该父事项的子事项指派给部门执行成员。
 * 指派后子事项负责人变为该 AI 成员，并通知其账号。所有成功操作与越权拒绝均写审计。</p>
 */
@Service
public class DepartmentsService {
    private static final int MAX_MEMBERS = 50;

    private final JdbcTemplate jdbc;
    private final ItemsService items;
    private final NotificationsService notifications;
    private final AuditService audit;
    private final ProjectAccessService access;
    private final DepartmentDenialAuditor denials;

    public DepartmentsService(JdbcTemplate jdbc, ItemsService items, NotificationsService notifications,
                              AuditService audit, ProjectAccessService access, DepartmentDenialAuditor denials) {
        this.jdbc = jdbc;
        this.items = items;
        this.notifications = notifications;
        this.audit = audit;
        this.access = access;
        this.denials = denials;
    }

    // ------------------------------------------------------------------ departments

    public List<Map<String, Object>> listDepartments(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT d.*, u.name AS manager_name, u.short_name AS manager_short,"
                        + " pa.role_title AS manager_role_title"
                        + " FROM project_departments d JOIN users u ON u.id = d.manager_agent_id"
                        + " LEFT JOIN project_agents pa ON pa.project_id = d.project_id AND pa.user_id = d.manager_agent_id"
                        + " WHERE d.project_id = ? ORDER BY d.created_at ASC, d.id ASC", projectId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(toDepartmentDto(row));
        return out;
    }

    public Map<String, Object> getDepartment(String projectId, String departmentId) {
        return toDepartmentDto(getDepartmentRow(projectId, departmentId));
    }

    private Map<String, Object> getDepartmentRow(String projectId, String departmentId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT d.*, u.name AS manager_name, u.short_name AS manager_short,"
                        + " pa.role_title AS manager_role_title"
                        + " FROM project_departments d JOIN users u ON u.id = d.manager_agent_id"
                        + " LEFT JOIN project_agents pa ON pa.project_id = d.project_id AND pa.user_id = d.manager_agent_id"
                        + " WHERE d.project_id = ? AND d.id = ?", projectId, departmentId);
        if (rows.isEmpty()) throw new ApiException(404, "department_not_found", "部门不存在");
        return rows.get(0);
    }

    private Map<String, Object> toDepartmentDto(Map<String, Object> row) {
        String projectId = text(row.get("project_id"));
        String deptId = text(row.get("id"));
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", deptId);
        dto.put("projectId", projectId);
        dto.put("name", row.get("name"));
        dto.put("description", row.get("description") == null ? "" : row.get("description"));
        Map<String, Object> manager = new LinkedHashMap<>();
        manager.put("id", row.get("manager_agent_id"));
        manager.put("name", row.get("manager_name"));
        manager.put("shortName", row.get("manager_short"));
        manager.put("roleTitle", roleTitle(row.get("manager_role_title")));
        dto.put("managerAgentId", row.get("manager_agent_id"));
        dto.put("manager", manager);

        List<Map<String, Object>> memberRows = jdbc.queryForList(
                "SELECT u.id, u.name, u.short_name, u.title, pa.role_title"
                        + " FROM department_members dm JOIN users u ON u.id = dm.agent_id"
                        + " LEFT JOIN project_agents pa ON pa.project_id = ? AND pa.user_id = u.id"
                        + " WHERE dm.department_id = ? ORDER BY u.name ASC, u.id ASC", projectId, deptId);
        List<Map<String, Object>> members = new ArrayList<>();
        List<String> memberIds = new ArrayList<>();
        for (Map<String, Object> m : memberRows) {
            Map<String, Object> ref = new LinkedHashMap<>();
            ref.put("id", m.get("id"));
            ref.put("name", m.get("name"));
            ref.put("shortName", m.get("short_name"));
            ref.put("roleTitle", roleTitle(m.get("role_title") != null ? m.get("role_title") : m.get("title")));
            members.add(ref);
            memberIds.add(text(m.get("id")));
        }
        dto.put("members", members);
        dto.put("memberIds", memberIds);
        dto.put("memberCount", memberIds.size());
        Integer usage = jdbc.queryForObject(
                "SELECT COUNT(*) FROM department_undertakings WHERE department_id = ?", Integer.class, deptId);
        dto.put("undertakingCount", usage == null ? 0 : usage);
        dto.put("createdAt", row.get("created_at"));
        dto.put("updatedAt", row.get("updated_at"));
        return dto;
    }

    @Transactional
    public Map<String, Object> createDepartment(AuthUser actor, String projectId, Map<String, Object> input, String ip) {
        List<Map<String, Object>> issues = new ArrayList<>();
        String name = requiredText(input.get("name"), "name", "部门名称", 80, issues);
        String description = optionalText(input, "description", 500, "部门说明", issues);
        String managerId = requiredText(input.get("managerAgentId"), "managerAgentId", "部门经理", 64, issues);
        List<String> memberIds = readMemberIds(input, true, issues);
        if (!issues.isEmpty()) throw ApiException.validation(issues);
        if (departmentNameTaken(projectId, name, null)) {
            throw new ApiException(409, "department_name_exists", "项目内已存在同名部门「" + name + "」");
        }
        requireEligibleAgent(projectId, managerId, "invalid_department_manager", "部门经理必须是本项目可协作的 AI 成员");
        List<String> executors = validateExecutors(projectId, memberIds, managerId);

        String id = Ids.newId("dept");
        String now = Ids.nowIso();
        jdbc.update("INSERT INTO project_departments (id, project_id, name, description, manager_agent_id,"
                        + " created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                id, projectId, name, description == null ? "" : description, managerId, actor.id, now, now);
        saveExecutors(id, executors);
        Map<String, Object> row = getDepartmentRow(projectId, id);
        audit.record(AuditEntry.of(actor.id, actor.name, "create", clip("新增部门：" + name, 500))
                .target("department", id, clip(name, 500)).project(projectId).ip(ip)
                .detail("经理=" + row.get("manager_name") + "；执行成员=" + executorNames(projectId, executors)));
        return toDepartmentDto(row);
    }

    @Transactional
    public Map<String, Object> updateDepartment(AuthUser actor, String projectId, String departmentId,
                                                Map<String, Object> input, String ip) {
        Map<String, Object> existing = getDepartmentRow(projectId, departmentId);
        List<Map<String, Object>> issues = new ArrayList<>();
        String name = input.containsKey("name")
                ? requiredText(input.get("name"), "name", "部门名称", 80, issues)
                : text(existing.get("name"));
        String description;
        if (input.containsKey("description")) {
            description = optionalText(input, "description", 500, "部门说明", issues);
        } else {
            description = text(existing.get("description"));
        }
        String managerId = input.containsKey("managerAgentId")
                ? requiredText(input.get("managerAgentId"), "managerAgentId", "部门经理", 64, issues)
                : text(existing.get("manager_agent_id"));
        List<String> memberIds = readMemberIds(input, false, issues);
        if (!issues.isEmpty()) throw ApiException.validation(issues);
        if (!name.equals(text(existing.get("name"))) && departmentNameTaken(projectId, name, departmentId)) {
            throw new ApiException(409, "department_name_exists", "项目内已存在同名部门「" + name + "」");
        }
        requireEligibleAgent(projectId, managerId, "invalid_department_manager", "部门经理必须是本项目可协作的 AI 成员");
        List<String> executors = memberIds == null ? new ArrayList<>(currentExecutors(departmentId)) : validateExecutors(projectId, memberIds, managerId);
        // 经理是独立岗位，不重复占执行成员席位。managerAgentId 改派给原执行成员时，
        // 即使请求没有显式提交 memberIds，也应把该成员从执行成员中移除，避免出现「既是经理又是下属」。
        boolean membersChanged = memberIds != null;
        if (memberIds == null && executors.removeIf(managerId::equals)) membersChanged = true;

        String now = Ids.nowIso();
        jdbc.update("UPDATE project_departments SET name = ?, description = ?, manager_agent_id = ?, updated_at = ?"
                + " WHERE id = ? AND project_id = ?", name, description, managerId, now, departmentId, projectId);
        if (membersChanged) saveExecutors(departmentId, executors);
        // 经理取消-executor 身份时同步已有指派记录无需改动（每条指派保存了自己的经理/成员）；
        // 更新只影响之后的授权判定。
        Map<String, Object> row = getDepartmentRow(projectId, departmentId);
        audit.record(AuditEntry.of(actor.id, actor.name, "update", clip("更新部门：" + name, 500))
                .target("department", departmentId, clip(name, 500)).project(projectId).ip(ip)
                .detail("经理=" + row.get("manager_name") + "；执行成员=" + executorNames(projectId, executors)));
        return toDepartmentDto(row);
    }

    @Transactional
    public Map<String, Object> deleteDepartment(AuthUser actor, String projectId, String departmentId, String ip) {
        Map<String, Object> row = getDepartmentRow(projectId, departmentId);
        Integer used = jdbc.queryForObject(
                "SELECT COUNT(*) FROM department_undertakings WHERE department_id = ?", Integer.class, departmentId);
        if (used != null && used > 0) {
            throw new ApiException(409, "department_in_use",
                    "该部门已有承接记录，不能删除；可调整经理与执行成员，历史承接关系会继续保留");
        }
        jdbc.update("DELETE FROM project_departments WHERE id = ? AND project_id = ?", departmentId, projectId);
        audit.record(AuditEntry.of(actor.id, actor.name, "delete", clip("删除部门：" + row.get("name"), 500))
                .target("department", departmentId, clip(text(row.get("name")), 500))
                .project(projectId).ip(ip).detail("部门及岗位配置已删除（无历史承接）"));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("id", departmentId);
        return out;
    }

    private boolean departmentNameTaken(String projectId, String name, String excludeId) {
        Integer n;
        if (excludeId == null) {
            n = jdbc.queryForObject("SELECT COUNT(*) FROM project_departments WHERE project_id = ? AND name = ?",
                    Integer.class, projectId, name);
        } else {
            n = jdbc.queryForObject("SELECT COUNT(*) FROM project_departments WHERE project_id = ? AND name = ? AND id <> ?",
                    Integer.class, projectId, name, excludeId);
        }
        return n != null && n > 0;
    }

    private void saveExecutors(String departmentId, List<String> memberIds) {
        jdbc.update("DELETE FROM department_members WHERE department_id = ?", departmentId);
        String now = Ids.nowIso();
        for (String memberId : memberIds) {
            jdbc.update("INSERT INTO department_members (department_id, agent_id, created_at) VALUES (?, ?, ?)",
                    departmentId, memberId, now);
        }
    }

    private List<String> currentExecutors(String departmentId) {
        return new ArrayList<>(jdbc.queryForList(
                "SELECT agent_id FROM department_members WHERE department_id = ? ORDER BY created_at ASC, agent_id ASC",
                String.class, departmentId));
    }

    private List<String> validateExecutors(String projectId, List<String> memberIds, String managerId) {
        List<String> executors = new ArrayList<>();
        if (memberIds == null) return executors;
        for (String id : memberIds) {
            if (id.equals(managerId)) continue; // 经理由独立岗位字段表达，不重复占执行成员名额
            requireEligibleAgent(projectId, id, "invalid_department_member", "执行成员必须是本项目可协作的 AI 成员");
            executors.add(id);
        }
        return executors;
    }

    private String executorNames(String projectId, List<String> ids) {
        if (ids == null || ids.isEmpty()) return "无";
        List<String> names = new ArrayList<>();
        for (String id : ids) {
            Map<String, Object> a = findAgent(projectId, id);
            names.add(a == null ? id : text(a.get("name")));
        }
        return String.join("、", names);
    }

    // ------------------------------------------------------------------ undertakings & assignments

    public List<Map<String, Object>> listUndertakings(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(UNDERTAKING_SELECT
                + " WHERE d.project_id = ? ORDER BY d.created_at DESC, d.id DESC", projectId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(toUndertakingDto(row));
        return out;
    }

    public Map<String, Object> getUndertakingRow(String id) {
        List<Map<String, Object>> rows = jdbc.queryForList(UNDERTAKING_SELECT + " WHERE d.id = ?", id);
        if (rows.isEmpty()) throw new ApiException(404, "undertaking_not_found", "部门承接记录不存在");
        return rows.get(0);
    }

    @Transactional
    public Map<String, Object> createUndertaking(AuthUser actor, String projectId, String itemId,
                                                 Map<String, Object> input, String ip) {
        List<Map<String, Object>> issues = new ArrayList<>();
        String departmentId = requiredText(input.get("departmentId"), "departmentId", "承接部门", 64, issues);
        String note = optionalText(input, "note", 500, "承接说明", issues);
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        Map<String, Object> item = items.getItemRow(itemId);
        if (item == null || !Objects.equals(text(item.get("project_id")), projectId)) {
            throw new ApiException(404, "item_not_found", "事项不存在");
        }
        String status = text(item.get("status"));
        if ("done".equals(status) || "cancelled".equals(status)) {
            throw new ApiException(409, "item_not_open", "已完成或已取消的事项不能交由部门承接");
        }
        Map<String, Object> dept = getDepartmentRow(projectId, departmentId);
        if (!departmentId.equals(text(dept.get("id")))) {
            throw new ApiException(404, "department_not_found", "部门不存在");
        }
        Integer duplicate = jdbc.queryForObject(
                "SELECT COUNT(*) FROM department_undertakings WHERE item_id = ?", Integer.class, itemId);
        if (duplicate != null && duplicate > 0) {
            throw new ApiException(409, "undertaking_exists", "该事项已有承接部门，一个事项至多由一个组织单元牵头");
        }
        String managerId = text(dept.get("manager_agent_id"));
        requireEligibleAgent(projectId, managerId, "department_manager_unavailable",
                "部门经理已不是本项目可协作的 AI 成员，请先调整部门配置");

        // 承接后由部门经理对父事项负责；任务本身的层级、状态与验收流程保持不变。
        if (!managerId.equals(text(item.get("owner_id")))) {
            items.updateItem(actor, item, Map.of("ownerId", managerId), ip);
        }
        String id = Ids.newId("du");
        String now = Ids.nowIso();
        jdbc.update("INSERT INTO department_undertakings (id, project_id, item_id, department_id,"
                        + " manager_agent_id, requested_by, status, note, created_at, updated_at)"
                        + " VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)",
                id, projectId, itemId, departmentId, managerId, actor.id, note, now, now);
        Map<String, Object> row = getUndertakingRow(id);
        String label = clip("部门承接：" + item.get("code") + " " + item.get("title") + " → " + dept.get("name"), 500);
        audit.record(AuditEntry.of(actor.id, actor.name, "create", label)
                .target("department_undertaking", id, label).project(projectId).ip(ip)
                .detail("承接部门=" + dept.get("name") + "；经理=" + dept.get("manager_name")
                        + (note == null || note.isBlank() ? "" : "；说明=" + note)));
        notifications.notify(new NotificationsService.NotifyInput(managerId, "assign",
                "部门收到承接事项：" + item.get("code") + " " + item.get("title"))
                .detail("「" + dept.get("name") + "」经理岗位收到项目负责人的承接委托"
                        + (note == null || note.isBlank() ? "" : "：" + note))
                .linkTo("/items/" + itemId).projectId(projectId).dedupeWindowMs(0L));
        return toUndertakingDto(row);
    }

    @Transactional
    public Map<String, Object> assign(AuthUser actor, String undertakingId, Map<String, Object> input, String ip) {
        Map<String, Object> undertaking = getUndertakingRow(undertakingId);
        String projectId = text(undertaking.get("project_id"));
        String managerId = text(undertaking.get("manager_agent_id"));
        String deptId = text(undertaking.get("department_id"));
        String deptName = text(undertaking.get("department_name"));
        String role = access.roleOf(projectId, actor.id);
        boolean managerActor = actor.id.equals(managerId);
        if (!managerActor && (role == null || !ProjectAccessService.WRITE_ROLES.contains(role))) {
            deny(actor, projectId, undertakingId, clip("拒绝部门指派：非部门经理或项目写角色", 500),
                    "操作人不是部门经理，也没有项目 owner/member 代办权限", ip);
            throw ApiException.forbidden("只有部门经理或项目 owner/member 可以指派部门执行成员");
        }
        // 归档只读：经理本人和 owner/member 都不能再改事项负责人。
        access.assertProjectWritable(projectId);

        List<Map<String, Object>> issues = new ArrayList<>();
        String childId = requiredText(input.get("childItemId"), "childItemId", "子事项", 64, issues);
        String assigneeId = requiredText(input.get("assigneeId"), "assigneeId", "执行成员", 64, issues);
        String note = optionalText(input, "note", 500, "指派说明", issues);
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        Map<String, Object> child = items.getItemRow(childId);
        if (child == null || !Objects.equals(text(child.get("project_id")), projectId)) {
            throw new ApiException(404, "item_not_found", "子事项不存在或不属于该项目");
        }
        if (!Objects.equals(text(child.get("parent_id")), text(undertaking.get("item_id")))) {
            deny(actor, projectId, undertakingId, "拒绝部门指派：事项不在本部门承接范围内",
                    "子事项 " + child.get("code") + " 不是承接父事项的直接子事项", ip);
            throw new ApiException(403, "child_outside_undertaking",
                    "只能指派本部门所承接父事项下的子事项");
        }
        String childStatus = text(child.get("status"));
        if ("done".equals(childStatus) || "cancelled".equals(childStatus)) {
            throw new ApiException(409, "child_not_open", "该子事项已完成或已取消，不能再次指派");
        }
        Map<String, Object> assignee = findAgent(projectId, assigneeId);
        if (assignee == null) {
            deny(actor, projectId, undertakingId, "拒绝部门指派：执行成员不在本部门",
                    "目标成员不是本项目代理成员", ip);
            throw new ApiException(403, "assignee_not_in_department", "只能指派给本部门的执行成员");
        }
        if (!"project".equals(text(assignee.get("access_scope")))) {
            deny(actor, projectId, undertakingId, "拒绝部门指派：执行成员缺少项目协作权限",
                    "目标成员 " + assignee.get("name") + " 的访问权限不是 project", ip);
            throw new ApiException(403, "agent_scope_denied", "该 AI 成员的访问权限不包含承接事项");
        }
        Integer member = jdbc.queryForObject(
                "SELECT COUNT(*) FROM department_members WHERE department_id = ? AND agent_id = ?",
                Integer.class, deptId, assigneeId);
        if (member == null || member == 0) {
            deny(actor, projectId, undertakingId, "拒绝部门指派：执行成员不在本部门",
                    "目标成员 " + assignee.get("name") + " 不是部门「" + deptName + "」的执行成员", ip);
            throw new ApiException(403, "assignee_not_in_department", "只能指派给本部门的执行成员");
        }
        Integer already = jdbc.queryForObject(
                "SELECT COUNT(*) FROM department_assignments WHERE child_item_id = ? AND revoked_at IS NULL",
                Integer.class, childId);
        if (already != null && already > 0) {
            throw new ApiException(409, "child_already_assigned", "该子事项已有部门指派记录，不能重复指派");
        }

        // 执行成员承接子事项：负责人改为该 AI 成员；父事项仍由部门经理负责，避免责任混在一起。
        // 记录指派前负责人，便于撤回时仅撤销本次指派造成的负责人变更。
        String previousOwnerId = text(child.get("owner_id"));
        if (!assigneeId.equals(text(child.get("owner_id")))) {
            items.updateItem(actor, child, Map.of("ownerId", assigneeId), ip);
        }
        String id = Ids.newId("da");
        String now = Ids.nowIso();
        jdbc.update("INSERT INTO department_assignments (id, undertaking_id, project_id, child_item_id,"
                        + " assignee_id, manager_agent_id, assigned_by, previous_owner_id, note, created_at)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, undertakingId, projectId, childId, assigneeId, managerId, actor.id, previousOwnerId, note, now);
        String label = clip("部门指派：" + child.get("code") + " " + child.get("title") + " → "
                + assignee.get("name"), 500);
        audit.record(AuditEntry.of(actor.id, actor.name, "create", label)
                .target("department_assignment", id, label).project(projectId).ip(ip)
                .detail("承接部门=" + deptName + "；经理=" + undertaking.get("manager_name")
                        + "；执行成员=" + assignee.get("name")
                        + (note == null || note.isBlank() ? "" : "；说明=" + note)));
        notifications.notify(new NotificationsService.NotifyInput(assigneeId, "assign",
                "部门指派新任务：" + child.get("code") + " " + child.get("title"))
                .detail("来自「" + deptName + "」经理的指派" + (note == null || note.isBlank() ? "" : "：" + note))
                .linkTo("/items/" + childId).projectId(projectId).dedupeWindowMs(0L));
        return toAssignmentDto(getAssignmentRow(id));
    }

    /**
     * 撤回一条仍在生效的部门指派。历史记录不删除，撤回后同一子事项可重新指派。
     * 仅当事项负责人仍是本次指派的执行成员且原负责人仍是项目成员时，恢复指派前负责人；
     * 若期间负责人已被他人手动改派，则保留当前负责人，避免撤回操作覆盖后续人工决定。
     */
    @Transactional
    public Map<String, Object> revoke(AuthUser actor, String assignmentId, Map<String, Object> input, String ip) {
        List<Map<String, Object>> found = jdbc.queryForList(ASSIGNMENT_SELECT + " WHERE a.id = ?", assignmentId);
        if (found.isEmpty()) throw new ApiException(404, "assignment_not_found", "部门指派记录不存在");
        Map<String, Object> assignment = found.get(0);
        String projectId = text(assignment.get("project_id"));
        String undertakingId = text(assignment.get("undertaking_id"));
        Map<String, Object> undertaking = getUndertakingRow(undertakingId);
        String managerId = text(undertaking.get("manager_agent_id"));
        String deptName = text(undertaking.get("department_name"));
        String role = access.roleOf(projectId, actor.id);
        boolean managerActor = actor.id.equals(managerId);
        if (!managerActor && (role == null || !ProjectAccessService.WRITE_ROLES.contains(role))) {
            deny(actor, projectId, undertakingId, clip("拒绝撤回部门指派：非部门经理或项目写角色", 500),
                    "操作人不是部门经理，也没有项目 owner/member 代办权限", ip);
            throw ApiException.forbidden("只有部门经理或项目 owner/member 可以撤回部门指派");
        }
        // 归档只读：撤回会恢复负责人并释放子事项，须与指派共用同一归档屏障。
        access.assertProjectWritable(projectId);

        List<Map<String, Object>> issues = new ArrayList<>();
        String reason = requiredText(input.get("reason"), "reason", "撤回原因", 500, issues);
        if (!issues.isEmpty()) throw ApiException.validation(issues);
        if (assignment.get("revoked_at") != null) {
            throw new ApiException(409, "assignment_already_revoked", "该部门指派已撤回，不能重复撤回");
        }

        String childId = text(assignment.get("child_item_id"));
        String assigneeId = text(assignment.get("assignee_id"));
        String assigneeName = text(assignment.get("assignee_name"));
        Map<String, Object> child = items.getItemRow(childId);
        if (child == null || !Objects.equals(text(child.get("project_id")), projectId)) {
            throw new ApiException(404, "item_not_found", "子事项不存在或不属于该项目");
        }
        String childStatus = text(child.get("status"));
        if ("done".equals(childStatus) || "cancelled".equals(childStatus)) {
            throw new ApiException(409, "child_not_open", "该子事项已完成或已取消，不能撤回指派");
        }

        String now = Ids.nowIso();
        String previousOwnerId = text(assignment.get("previous_owner_id"));
        // 兼容升级前创建的指派：当时没有记录负责人，能确认的最近岗位责任人是冻结的部门经理。
        if (previousOwnerId.isEmpty()) previousOwnerId = text(assignment.get("manager_agent_id"));
        String currentOwnerId = text(child.get("owner_id"));
        boolean ownerRestored = false;
        if (assigneeId.equals(currentOwnerId) && !previousOwnerId.isEmpty()
                && !previousOwnerId.equals(assigneeId) && isProjectMember(projectId, previousOwnerId)) {
            items.updateItem(actor, child, Map.of("ownerId", previousOwnerId), ip);
            ownerRestored = true;
        }

        int changed = jdbc.update("UPDATE department_assignments SET revoked_at = ?, revoked_by = ?, revoke_reason = ?"
                        + " WHERE id = ? AND revoked_at IS NULL", now, actor.id, reason, assignmentId);
        if (changed == 0) throw new ApiException(409, "assignment_already_revoked", "该部门指派已撤回，不能重复撤回");

        String label = clip("撤回部门指派：" + child.get("code") + " " + child.get("title") + " ← " + assigneeName, 500);
        audit.record(AuditEntry.of(actor.id, actor.name, "update", label)
                .target("department_assignment", assignmentId, label).project(projectId).ip(ip)
                .detail("承接部门=" + deptName + "；原执行成员=" + assigneeName + "；撤回原因=" + reason
                        + "；负责人恢复=" + (ownerRestored ? "是" : "否（负责人已被改派或原负责人不可用）")));
        notifications.notify(new NotificationsService.NotifyInput(assigneeId, "change",
                "部门撤回指派：" + child.get("code") + " " + child.get("title"))
                .detail("来自「" + deptName + "」的指派已撤回：" + reason)
                .linkTo("/items/" + childId).projectId(projectId).dedupeWindowMs(0L));

        Map<String, Object> out = new LinkedHashMap<>(toAssignmentDto(getAssignmentRow(assignmentId)));
        out.put("ownerRestored", ownerRestored);
        out.put("restoredOwnerId", ownerRestored ? previousOwnerId : null);
        return out;
    }

    private boolean isProjectMember(String projectId, String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId);
        return !rows.isEmpty();
    }

    private void deny(AuthUser actor, String projectId, String undertakingId, String label, String detail, String ip) {
        denials.record(actor, projectId, "department_undertaking", undertakingId, label, detail, ip);
    }

    private Map<String, Object> getAssignmentRow(String id) {
        List<Map<String, Object>> rows = jdbc.queryForList(ASSIGNMENT_SELECT + " WHERE a.id = ?", id);
        if (rows.isEmpty()) throw new ApiException(404, "assignment_not_found", "部门指派记录不存在");
        return rows.get(0);
    }

    private static final String UNDERTAKING_SELECT =
            "SELECT d.*, dep.name AS department_name, i.code AS item_code, i.title AS item_title,"
                    + " i.status AS item_status, i.parent_id AS item_parent_id,"
                    + " mu.name AS manager_name, mu.short_name AS manager_short,"
                    + " pa.role_title AS manager_role_title,"
                    + " ru.name AS requester_name, ru.short_name AS requester_short"
                    + " FROM department_undertakings d"
                    + " JOIN project_departments dep ON dep.id = d.department_id"
                    + " JOIN items i ON i.id = d.item_id"
                    + " JOIN users mu ON mu.id = d.manager_agent_id"
                    + " JOIN users ru ON ru.id = d.requested_by"
                    + " LEFT JOIN project_agents pa ON pa.project_id = d.project_id AND pa.user_id = d.manager_agent_id";

    private static final String ASSIGNMENT_SELECT =
            "SELECT a.*, i.code AS child_code, i.title AS child_title, i.status AS child_status,"
                    + " au.name AS assignee_name, au.short_name AS assignee_short,"
                    + " pa.role_title AS assignee_role_title,"
                    + " mu.name AS manager_name, mu.short_name AS manager_short,"
                    + " bu.name AS actor_name, bu.short_name AS actor_short,"
                    + " ru.name AS revoker_name, ru.short_name AS revoker_short,"
                    + " pu.name AS previous_owner_name, pu.short_name AS previous_owner_short"
                    + " FROM department_assignments a"
                    + " JOIN items i ON i.id = a.child_item_id"
                    + " JOIN users au ON au.id = a.assignee_id"
                    + " JOIN users mu ON mu.id = a.manager_agent_id"
                    + " JOIN users bu ON bu.id = a.assigned_by"
                    + " LEFT JOIN users ru ON ru.id = a.revoked_by"
                    + " LEFT JOIN users pu ON pu.id = a.previous_owner_id"
                    + " LEFT JOIN project_agents pa ON pa.project_id = a.project_id AND pa.user_id = a.assignee_id";

    private Map<String, Object> toUndertakingDto(Map<String, Object> row) {
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", row.get("id"));
        dto.put("projectId", row.get("project_id"));
        dto.put("departmentId", row.get("department_id"));
        dto.put("departmentName", row.get("department_name"));
        dto.put("itemId", row.get("item_id"));
        dto.put("itemCode", row.get("item_code"));
        dto.put("itemTitle", row.get("item_title"));
        dto.put("itemStatus", row.get("item_status"));
        dto.put("itemParentId", row.get("item_parent_id"));
        dto.put("managerAgentId", row.get("manager_agent_id"));
        dto.put("manager", agentRef(row.get("manager_agent_id"), row.get("manager_name"),
                row.get("manager_short"), roleTitle(row.get("manager_role_title"))));
        dto.put("requestedBy", agentRef(row.get("requested_by"), row.get("requester_name"),
                row.get("requester_short"), null));
        dto.put("status", row.get("status"));
        dto.put("note", row.get("note"));
        dto.put("createdAt", row.get("created_at"));
        dto.put("updatedAt", row.get("updated_at"));
        List<Map<String, Object>> assignmentRows = jdbc.queryForList(
                ASSIGNMENT_SELECT + " WHERE a.undertaking_id = ? ORDER BY a.created_at ASC, a.id ASC",
                row.get("id"));
        List<Map<String, Object>> assignments = new ArrayList<>();
        int activeCount = 0;
        for (Map<String, Object> a : assignmentRows) assignments.add(toAssignmentDto(a));
        for (Map<String, Object> a : assignments) {
            if ("active".equals(a.get("status"))) activeCount++;
        }
        dto.put("assignments", assignments);
        dto.put("activeAssignmentCount", activeCount);
        return dto;
    }

    private Map<String, Object> toAssignmentDto(Map<String, Object> row) {
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", row.get("id"));
        dto.put("undertakingId", row.get("undertaking_id"));
        dto.put("projectId", row.get("project_id"));
        dto.put("childItemId", row.get("child_item_id"));
        dto.put("childCode", row.get("child_code"));
        dto.put("childTitle", row.get("child_title"));
        dto.put("childStatus", row.get("child_status"));
        dto.put("assigneeId", row.get("assignee_id"));
        dto.put("assignee", agentRef(row.get("assignee_id"), row.get("assignee_name"),
                row.get("assignee_short"), roleTitle(row.get("assignee_role_title"))));
        dto.put("managerAgentId", row.get("manager_agent_id"));
        dto.put("manager", agentRef(row.get("manager_agent_id"), row.get("manager_name"),
                row.get("manager_short"), null));
        dto.put("assignedBy", agentRef(row.get("assigned_by"), row.get("actor_name"),
                row.get("actor_short"), null));
        String previousOwnerId = text(row.get("previous_owner_id"));
        dto.put("previousOwnerId", previousOwnerId.isEmpty() ? null : previousOwnerId);
        dto.put("previousOwner", previousOwnerId.isEmpty() ? null
                : agentRef(row.get("previous_owner_id"), row.get("previous_owner_name"),
                        row.get("previous_owner_short"), null));
        dto.put("note", row.get("note"));
        dto.put("createdAt", row.get("created_at"));
        boolean revoked = row.get("revoked_at") != null;
        dto.put("status", revoked ? "revoked" : "active");
        dto.put("revokedAt", revoked ? row.get("revoked_at") : null);
        String revokedBy = text(row.get("revoked_by"));
        dto.put("revokedBy", revoked && !revokedBy.isEmpty()
                ? agentRef(row.get("revoked_by"), row.get("revoker_name"),
                        row.get("revoker_short"), null) : null);
        dto.put("revokeReason", revoked ? row.get("revoke_reason") : null);
        return dto;
    }

    private static Map<String, Object> agentRef(Object id, Object name, Object shortName, Object roleTitle) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("name", name);
        m.put("shortName", shortName);
        m.put("roleTitle", roleTitle);
        return m;
    }

    // ------------------------------------------------------------------ validation & agent lookup

    private Map<String, Object> findAgent(String projectId, String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT u.id, u.name, u.short_name, u.type, pa.access_scope, pa.role_title"
                        + " FROM users u JOIN project_members pm ON pm.user_id = u.id"
                        + " JOIN project_agents pa ON pa.project_id = pm.project_id AND pa.user_id = u.id"
                        + " WHERE pm.project_id = ? AND u.id = ? AND u.type = 'agent'", projectId, userId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private Map<String, Object> requireEligibleAgent(String projectId, String userId, String code, String message) {
        Map<String, Object> row = findAgent(projectId, userId);
        if (row == null) throw new ApiException(400, code, message);
        if (!"project".equals(text(row.get("access_scope")))) {
            throw new ApiException(403, "agent_scope_denied", "AI 成员的访问权限不包含项目协作，不能担任部门岗位");
        }
        return row;
    }

    private List<String> readMemberIds(Map<String, Object> input, boolean create, List<Map<String, Object>> issues) {
        if (!input.containsKey("memberIds")) return create ? new ArrayList<>() : null;
        Object raw = input.get("memberIds");
        if (raw == null) {
            if (create) return new ArrayList<>();
            issues.add(issue("memberIds", "执行成员列表必须是数组"));
            return null;
        }
        if (!(raw instanceof List<?> list)) {
            issues.add(issue("memberIds", "执行成员列表必须是数组"));
            return null;
        }
        Set<String> seen = new LinkedHashSet<>();
        for (Object o : list) {
            if (!(o instanceof String s) || s.trim().isEmpty()) {
                issues.add(issue("memberIds", "执行成员必须是有效的 AI 成员 id"));
                continue;
            }
            seen.add(s.trim());
        }
        if (seen.size() > MAX_MEMBERS) issues.add(issue("memberIds", "执行成员最多 " + MAX_MEMBERS + " 位"));
        return new ArrayList<>(seen);
    }

    private static String requiredText(Object raw, String field, String label, int max, List<Map<String, Object>> issues) {
        if (!(raw instanceof String s)) {
            issues.add(issue(field, label + "必须是字符串"));
            return "";
        }
        String value = s.trim();
        if (value.isEmpty()) {
            issues.add(issue(field, label + "不能为空"));
            return "";
        }
        if (value.length() > max) {
            issues.add(issue(field, label + "不能超过 " + max + " 个字符"));
        }
        return value;
    }

    private static String optionalText(Map<String, Object> input, String field, int max, String label,
                                       List<Map<String, Object>> issues) {
        if (!input.containsKey(field) || input.get(field) == null) return null;
        Object raw = input.get(field);
        if (!(raw instanceof String s)) {
            issues.add(issue(field, label + "必须是字符串"));
            return null;
        }
        String value = s.trim();
        if (value.length() > max) issues.add(issue(field, label + "不能超过 " + max + " 个字符"));
        return value;
    }

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    private static String text(Object v) {
        return v == null ? "" : String.valueOf(v);
    }

    private static String roleTitle(Object v) {
        String s = text(v).trim();
        return s.isEmpty() ? "AI 协作成员" : s;
    }

    private static String clip(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max);
    }
}
