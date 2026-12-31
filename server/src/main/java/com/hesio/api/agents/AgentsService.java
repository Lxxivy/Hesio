package com.hesio.api.agents;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.hesio.api.items.ItemsService;
import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.api.ai.UserAiKeysService;
import com.hesio.common.Serializers;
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
import java.util.UUID;

/**
 * Port of modules/agents/service.ts: AI members, per-project agent profiles and item delegations.
 *
 * <p>AI 协作成员（FR-13）身份落在 users(type='agent') + project_members；职责、能力范围、可调用工具与
 * 访问权限存放在 project_agents（按项目配置）。项目 owner 可新增/编辑/移除；可承接事项的成员被委派后，
 * 事项 owner 变为该 agent，委派状态机：pending → accepted → completed，pending/accepted 可 returned（退回）。</p>
 */
@Service
public class AgentsService {
    private static final String DELEGATION_SELECT =
            "SELECT d.id, d.project_id, d.item_id, d.from_user_id, d.to_agent_id, d.action,"
                    + " d.status, d.note, d.created_at, d.updated_at,"
                    + " fu.name AS from_name, fu.short_name AS from_short,"
                    + " ag.name AS agent_name, ag.short_name AS agent_short"
                    + " FROM agent_delegations d"
                    + " LEFT JOIN users fu ON fu.id = d.from_user_id"
                    + " LEFT JOIN users ag ON ag.id = d.to_agent_id";

    private static final String AGENT_SELECT =
            "SELECT u.id, u.username, u.name, u.short_name, u.email, u.type, u.title, u.avatar_color,"
                    + " u.created_at, pa.role_title, pa.responsibilities, pa.capabilities, pa.tools,"
                    + " pa.access_scope, pa.user_ai_key_id, pa.created_by, pa.created_at AS profile_created_at,"
                    + " k.name AS ai_key_name, k.model AS ai_key_model,"
                    + " pa.updated_at AS profile_updated_at"
                    + " FROM users u"
                    + " JOIN project_members pm ON pm.user_id = u.id"
                    + " LEFT JOIN project_agents pa ON pa.project_id = pm.project_id AND pa.user_id = u.id"
                    + " LEFT JOIN user_ai_keys k ON k.id = pa.user_ai_key_id"
                    + " WHERE pm.project_id = ? AND u.type = 'agent'";

    private static final String[] AVATAR_COLORS = {"#6B8AFF", "#22C55E", "#F59E0B", "#A78BFA", "#EC4899", "#14B8A6"};

    /** 可调用工具目录：新增/编辑 AI 成员时只能从这里选择，避免写入无法解释的自由文本工具。 */
    public static final List<Map<String, Object>> TOOL_CATALOG = List.of(
            catalogItem("summarize_discussion", "讨论摘要", "汇总讨论进展、结论与未决问题"),
            catalogItem("extract_tasks", "事项提取", "从讨论中提取待审核的任务建议"),
            catalogItem("search_context", "项目检索", "检索项目内的事项、讨论与交付物"),
            catalogItem("analyze_dependencies", "依赖分析", "识别事项之间的前置依赖与阻塞风险"),
            catalogItem("draft_acceptance", "验收起草", "为任务起草可核对的验收标准"));

    /** 访问权限：project 才可承接事项；analysis/readonly 只能做分析或检索。 */
    public static final List<Map<String, Object>> ACCESS_SCOPES = List.of(
            catalogItem("project", "项目协作", "可读取项目资料，可承接事项委派并推进"),
            catalogItem("analysis", "仅分析", "可读取讨论与事项并给出提取/分析建议，不可承接事项"),
            catalogItem("readonly", "只读检索", "仅可检索项目资料，不可承接事项或写入"));

    private static final Set<String> TOOL_IDS = Set.copyOf(ids(TOOL_CATALOG));
    private static final Set<String> SCOPE_IDS = Set.copyOf(ids(ACCESS_SCOPES));

    private final JdbcTemplate jdbc;
    private final ItemsService items;
    private final NotificationsService notifications;
    private final AuditService audit;
    private final UserAiKeysService userAiKeys;

    public AgentsService(JdbcTemplate jdbc, ItemsService items, NotificationsService notifications,
                         AuditService audit, UserAiKeysService userAiKeys) {
        this.jdbc = jdbc;
        this.items = items;
        this.notifications = notifications;
        this.audit = audit;
        this.userAiKeys = userAiKeys;
    }

    private static Map<String, Object> catalogItem(String id, String name, String description) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("name", name);
        m.put("description", description);
        return m;
    }

    private static List<String> ids(List<Map<String, Object>> catalog) {
        List<String> out = new ArrayList<>();
        for (Map<String, Object> item : catalog) out.add(String.valueOf(item.get("id")));
        return out;
    }

    public Map<String, Object> catalog() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("tools", TOOL_CATALOG);
        out.put("accessScopes", ACCESS_SCOPES);
        return out;
    }

    public Map<String, Object> toDelegationDto(Map<String, Object> row) {
        Map<String, Object> fromUser = null;
        if (row.get("from_name") != null) {
            fromUser = Serializers.toUserRef(userRefRow(row.get("from_user_id"), row.get("from_name"),
                    row.get("from_short")));
        }
        Map<String, Object> toAgent = null;
        if (row.get("agent_name") != null) {
            toAgent = Serializers.toUserRef(userRefRow(row.get("to_agent_id"), row.get("agent_name"),
                    row.get("agent_short")));
        }
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", row.get("id"));
        dto.put("projectId", row.get("project_id"));
        dto.put("itemId", row.get("item_id"));
        dto.put("fromUser", fromUser);
        dto.put("toAgent", toAgent);
        dto.put("action", row.get("action"));
        dto.put("status", row.get("status"));
        dto.put("note", row.get("note"));
        dto.put("createdAt", row.get("created_at"));
        dto.put("updatedAt", row.get("updated_at"));
        return dto;
    }

    private static Map<String, Object> userRefRow(Object id, Object name, Object shortName) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("name", name);
        m.put("short_name", shortName != null ? shortName : name);
        return m;
    }

    // ------------------------------------------------------------------ AI 协作成员配置（FR-13）

    /** Members whose type is "agent" (eligible owners / delegation targets). */
    public List<Map<String, Object>> listAgents(String projectId) {
        List<Map<String, Object>> rows;
        if (projectId != null) {
            rows = jdbc.queryForList(
                    "SELECT u.* FROM users u"
                            + " JOIN project_members pm ON pm.user_id = u.id"
                            + " WHERE pm.project_id = ? AND u.type = 'agent'"
                            + " ORDER BY u.name ASC",
                    projectId);
        } else {
            rows = jdbc.queryForList("SELECT * FROM users WHERE type = 'agent' ORDER BY name ASC");
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(Serializers.toUserPublic(row));
        return out;
    }

    /** 项目内 AI 成员 + 配置 + 委派统计（viewer 可读）。种子里的历史 agent 没有配置行时返回默认值且 configured=false。 */
    public List<Map<String, Object>> listAgentProfiles(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(AGENT_SELECT + " ORDER BY u.name ASC", projectId);
        Map<String, Map<String, Integer>> stats = new LinkedHashMap<>();
        List<Map<String, Object>> statRows = jdbc.queryForList(
                "SELECT to_agent_id, status, COUNT(*) AS n FROM agent_delegations"
                        + " WHERE project_id = ? GROUP BY to_agent_id, status", projectId);
        for (Map<String, Object> r : statRows) {
            stats.computeIfAbsent(String.valueOf(r.get("to_agent_id")), k -> new LinkedHashMap<>())
                    .put(String.valueOf(r.get("status")), ((Number) r.get("n")).intValue());
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(toAgentDto(row, stats.get(String.valueOf(row.get("id")))));
        return out;
    }

    public Map<String, Object> getAgentRow(String projectId, String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList(AGENT_SELECT + " AND u.id = ?", projectId, userId);
        if (rows.isEmpty()) throw new ApiException(404, "agent_not_found", "AI 协作成员不存在");
        return rows.get(0);
    }

    public Map<String, Object> getAgentProfile(String projectId, String userId) {
        Map<String, Object> row = getAgentRow(projectId, userId);
        List<Map<String, Object>> statRows = jdbc.queryForList(
                "SELECT status, COUNT(*) AS n FROM agent_delegations WHERE project_id = ? AND to_agent_id = ? GROUP BY status",
                projectId, userId);
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (Map<String, Object> r : statRows) counts.put(String.valueOf(r.get("status")), ((Number) r.get("n")).intValue());
        return toAgentDto(row, counts);
    }

    public Map<String, Object> toAgentDto(Map<String, Object> row, Map<String, Integer> counts) {
        Map<String, Object> dto = Serializers.toUserPublic(row);
        String roleTitle = row.get("role_title") == null || String.valueOf(row.get("role_title")).isBlank()
                ? "AI 协作成员" : String.valueOf(row.get("role_title"));
        dto.put("roleTitle", roleTitle);
        dto.put("title", roleTitle);
        dto.put("responsibilities", row.get("responsibilities") == null ? "" : String.valueOf(row.get("responsibilities")));
        dto.put("capabilities", parseStringList(row.get("capabilities")));
        dto.put("tools", parseStringList(row.get("tools")));
        dto.put("accessScope", row.get("access_scope") == null ? "project" : String.valueOf(row.get("access_scope")));
        dto.put("apiKeyId", row.get("user_ai_key_id"));
        dto.put("apiKeyName", row.get("ai_key_name"));
        dto.put("apiKeyModel", row.get("ai_key_model"));
        dto.put("configured", row.get("profile_created_at") != null);
        dto.put("updatedAt", row.get("profile_updated_at"));
        Map<String, Object> st = new LinkedHashMap<>();
        int total = 0;
        for (String k : List.of("pending", "accepted", "completed", "returned")) {
            int n = counts == null ? 0 : counts.getOrDefault(k, 0);
            st.put(k, n);
            total += n;
        }
        st.put("total", total);
        dto.put("delegationStats", st);
        return dto;
    }

    private static List<String> parseStringList(Object raw) {
        List<String> out = new ArrayList<>();
        if (raw == null) return out;
        String text = String.valueOf(raw).trim();
        if (text.isEmpty()) return out;
        try {
            for (Object item : Json.readList(text)) {
                if (item != null) out.add(String.valueOf(item));
            }
        } catch (RuntimeException ignored) {
            // 历史脏数据不影响成员列表读取
        }
        return out;
    }

    private static String writeList(List<String> list) {
        try {
            return Json.M.writeValueAsString(list);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String text(Object v) {
        return v == null ? "" : String.valueOf(v);
    }

    private static String shortNameOf(String name) {
        int cp = name.codePointCount(0, name.length());
        return cp <= 2 ? name : name.substring(0, name.offsetByCodePoints(0, 2));
    }

    private static final class ProfileFields {
        String name = "";
        String roleTitle = "AI 协作成员";
        String responsibilities = "";
        List<String> capabilities = new ArrayList<>();
        List<String> tools = new ArrayList<>();
        String accessScope = "project";
        String apiKeyId = null;

        ProfileFields copy() {
            ProfileFields f = new ProfileFields();
            f.name = name;
            f.roleTitle = roleTitle;
            f.responsibilities = responsibilities;
            f.capabilities = new ArrayList<>(capabilities);
            f.tools = new ArrayList<>(tools);
            f.accessScope = accessScope;
            f.apiKeyId = apiKeyId;
            return f;
        }
    }

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    private static ProfileFields readProfile(Map<String, Object> input, ProfileFields base, boolean create,
                                             List<Map<String, Object>> issues) {
        ProfileFields f = base.copy();
        if (create || input.containsKey("name")) {
            Object raw = input.get("name");
            if (!(raw instanceof String)) {
                issues.add(issue("name", "名称必须是字符串"));
            } else {
                String v = ((String) raw).trim();
                if (v.isEmpty()) issues.add(issue("name", "名称不能为空"));
                else if (v.length() > 40) issues.add(issue("name", "名称不能超过 40 个字符"));
                else f.name = v;
            }
        }
        if (create || input.containsKey("roleTitle")) {
            Object raw = input.get("roleTitle");
            if (raw != null && !(raw instanceof String)) {
                issues.add(issue("roleTitle", "角色/职责必须是字符串"));
            } else {
                String v = raw == null ? "" : ((String) raw).trim();
                if (v.length() > 60) issues.add(issue("roleTitle", "角色/职责不能超过 60 个字符"));
                else f.roleTitle = v.isEmpty() ? "AI 协作成员" : v;
            }
        }
        if (create || input.containsKey("responsibilities")) {
            Object raw = input.get("responsibilities");
            if (raw != null && !(raw instanceof String)) {
                issues.add(issue("responsibilities", "职责说明必须是字符串"));
            } else {
                String v = raw == null ? "" : ((String) raw).trim();
                if (v.length() > 500) issues.add(issue("responsibilities", "职责说明不能超过 500 个字符"));
                else f.responsibilities = v;
            }
        }
        if (create || input.containsKey("capabilities")) {
            Object raw = input.get("capabilities");
            if (raw == null) {
                f.capabilities = new ArrayList<>();
            } else if (!(raw instanceof List<?> list)) {
                issues.add(issue("capabilities", "能力范围必须是字符串数组"));
            } else {
                Set<String> tags = new LinkedHashSet<>();
                boolean bad = false;
                for (Object item : list) {
                    if (!(item instanceof String s)) {
                        issues.add(issue("capabilities", "能力标签必须是字符串"));
                        bad = true;
                        break;
                    }
                    String v = s.trim();
                    if (v.isEmpty()) {
                        issues.add(issue("capabilities", "能力标签不能为空"));
                        bad = true;
                        break;
                    }
                    if (v.length() > 40) {
                        issues.add(issue("capabilities", "单个能力标签不能超过 40 个字符"));
                        bad = true;
                        break;
                    }
                    tags.add(v);
                }
                if (!bad && tags.size() > 8) {
                    issues.add(issue("capabilities", "能力标签最多 8 个"));
                    bad = true;
                }
                if (!bad) f.capabilities = new ArrayList<>(tags);
            }
        }
        if (create || input.containsKey("tools")) {
            Object raw = input.get("tools");
            if (raw == null) {
                f.tools = new ArrayList<>();
            } else if (!(raw instanceof List<?> list)) {
                issues.add(issue("tools", "可调用工具必须是字符串数组"));
            } else {
                Set<String> picked = new LinkedHashSet<>();
                boolean bad = false;
                for (Object item : list) {
                    if (!(item instanceof String s) || !TOOL_IDS.contains(s)) {
                        issues.add(issue("tools", "不支持的可调用工具：" + item));
                        bad = true;
                        break;
                    }
                    picked.add(s);
                }
                if (!bad) f.tools = new ArrayList<>(picked);
            }
        }
        if (create || input.containsKey("accessScope")) {
            Object raw = input.get("accessScope");
            if (raw == null) {
                if (create) f.accessScope = "project";
                else issues.add(issue("accessScope", "访问权限必须是字符串"));
            } else if (!(raw instanceof String s) || !SCOPE_IDS.contains(s)) {
                issues.add(issue("accessScope", "不支持的访问权限：" + raw));
            } else {
                f.accessScope = s;
            }
        }
        if (create || input.containsKey("apiKeyId")) {
            Object raw = input.get("apiKeyId");
            if (raw == null) {
                f.apiKeyId = null;
            } else if (!(raw instanceof String s)) {
                issues.add(issue("apiKeyId", "个人 API 密钥必须是字符串"));
            } else {
                String v = s.trim();
                f.apiKeyId = v.isEmpty() ? null : v;
            }
        }
        return f;
    }

    @Transactional
    public Map<String, Object> createAgent(AuthUser actor, String projectId, Map<String, Object> input, String ip) {
        List<Map<String, Object>> issues = new ArrayList<>();
        ProfileFields f = readProfile(input, new ProfileFields(), true, issues);
        if (f.apiKeyId != null && !userAiKeys.isOwnedBy(actor.id, f.apiKeyId)) {
            issues.add(issue("apiKeyId", "所选个人 API 密钥不存在或不属于当前账号"));
        }
        // 同一项目内不允许同名 AI 成员，避免负责人在委派下拉/成员卡/通知里无法区分
        if (issues.isEmpty() && nameTaken(projectId, f.name, null)) {
            issues.add(issue("name", "项目内已存在同名 AI 成员「" + f.name + "」，请换一个名称"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String id = Ids.newId("u-ai");
        String username;
        do {
            username = "ai_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        } while (jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE username = ?", Integer.class, username) > 0);

        String now = Ids.nowIso();
        String color = AVATAR_COLORS[Math.floorMod(Objects.hash(projectId, f.name), AVATAR_COLORS.length)];
        jdbc.update("INSERT INTO users (id, username, name, short_name, email, password_hash, type, title, avatar_color, created_at, updated_at)"
                        + " VALUES (?, ?, ?, ?, NULL, NULL, 'agent', ?, ?, ?, ?)",
                id, username, f.name, shortNameOf(f.name), f.roleTitle, color, now, now);
        jdbc.update("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
                projectId, id, now);
        jdbc.update("INSERT INTO project_agents (project_id, user_id, role_title, responsibilities, capabilities,"
                        + " tools, access_scope, user_ai_key_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                projectId, id, f.roleTitle, f.responsibilities, writeList(f.capabilities), writeList(f.tools),
                f.accessScope, f.apiKeyId, actor.id, now, now);

        audit.record(AuditEntry.of(actor.id, actor.name, "create", "新增 AI 协作成员：" + f.name)
                .target("project_agent", id, f.name)
                .project(projectId)
                .ip(ip)
                .detail("角色=" + f.roleTitle + "；权限=" + f.accessScope + "；工具=" + String.join(",", f.tools)));
        return getAgentProfile(projectId, id);
    }

    @Transactional
    public Map<String, Object> updateAgent(AuthUser actor, String projectId, String userId, Map<String, Object> input,
                                           String ip) {
        Map<String, Object> row = getAgentRow(projectId, userId);
        ProfileFields base = new ProfileFields();
        base.name = text(row.get("name"));
        String existingTitle = text(row.get("role_title")).trim();
        base.roleTitle = existingTitle.isEmpty() ? "AI 协作成员" : existingTitle;
        base.responsibilities = text(row.get("responsibilities"));
        base.capabilities = parseStringList(row.get("capabilities"));
        base.tools = parseStringList(row.get("tools"));
        base.accessScope = row.get("access_scope") == null ? "project" : text(row.get("access_scope"));
        base.apiKeyId = row.get("user_ai_key_id") == null ? null : text(row.get("user_ai_key_id"));

        List<Map<String, Object>> issues = new ArrayList<>();
        ProfileFields f = readProfile(input, base, false, issues);
        if (f.apiKeyId != null && !userAiKeys.isOwnedBy(actor.id, f.apiKeyId)) {
            issues.add(issue("apiKeyId", "所选个人 API 密钥不存在或不属于当前账号"));
        }
        if (issues.isEmpty() && nameTaken(projectId, f.name, userId)) {
            issues.add(issue("name", "项目内已存在同名 AI 成员「" + f.name + "」，请换一个名称"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String now = Ids.nowIso();
        jdbc.update("UPDATE users SET name = ?, short_name = ?, title = ?, updated_at = ? WHERE id = ?",
                f.name, shortNameOf(f.name), f.roleTitle, now, userId);
        jdbc.update("INSERT INTO project_agents (project_id, user_id, role_title, responsibilities, capabilities,"
                        + " tools, access_scope, user_ai_key_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                        + " ON DUPLICATE KEY UPDATE role_title = VALUES(role_title), responsibilities = VALUES(responsibilities),"
                        + " capabilities = VALUES(capabilities), tools = VALUES(tools), access_scope = VALUES(access_scope),"
                        + " user_ai_key_id = VALUES(user_ai_key_id),"
                        + " updated_at = VALUES(updated_at)",
                projectId, userId, f.roleTitle, f.responsibilities, writeList(f.capabilities), writeList(f.tools),
                f.accessScope, f.apiKeyId, actor.id, now, now);

        audit.record(AuditEntry.of(actor.id, actor.name, "update", "更新 AI 协作成员：" + f.name)
                .target("project_agent", userId, f.name)
                .project(projectId)
                .ip(ip)
                .detail("角色=" + f.roleTitle + "；权限=" + f.accessScope + "；工具=" + String.join(",", f.tools)));
        return getAgentProfile(projectId, userId);
    }

    @Transactional
    public Map<String, Object> removeAgent(AuthUser actor, String projectId, String userId, String ip) {
        Map<String, Object> row = getAgentRow(projectId, userId);
        Integer active = jdbc.queryForObject(
                "SELECT COUNT(*) FROM agent_delegations WHERE project_id = ? AND to_agent_id = ? AND status IN ('pending', 'accepted')",
                Integer.class, projectId, userId);
        if (active != null && active > 0) {
            throw new ApiException(409, "agent_has_active_delegations",
                    "该 AI 成员仍有 " + active + " 条待接受或进行中的委派，请先完成或退回后再移除");
        }
        // 保留 users 行与历史委派/审计（用户名不复用）；仅解除项目成员关系与项目级配置。
        jdbc.update("DELETE FROM project_agents WHERE project_id = ? AND user_id = ?", projectId, userId);
        jdbc.update("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId);

        String name = text(row.get("name"));
        audit.record(AuditEntry.of(actor.id, actor.name, "update", "移除 AI 协作成员：" + name)
                .target("project_agent", userId, name)
                .project(projectId)
                .ip(ip)
                .detail("解除项目成员关系并删除成员配置；历史委派与审计保留"));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("id", userId);
        return out;
    }

    /** 项目内是否已有同名 AI 成员（忽略大小写与首尾空白；excludeUserId 用于编辑时排除自己）。 */
    private boolean nameTaken(String projectId, String name, String excludeUserId) {
        Integer n = jdbc.queryForObject(
                "SELECT COUNT(*) FROM project_agents pa JOIN users u ON u.id = pa.user_id"
                        + " WHERE pa.project_id = ? AND LOWER(TRIM(u.name)) = LOWER(?)"
                        + (excludeUserId == null ? "" : " AND pa.user_id <> ?"),
                Integer.class, excludeUserId == null
                        ? new Object[]{projectId, name.trim()}
                        : new Object[]{projectId, name.trim(), excludeUserId});
        return n != null && n > 0;
    }

    // ------------------------------------------------------------------ 委派（agent_delegations）

    public List<Map<String, Object>> listDelegations(String projectId, String itemId) {
        List<Map<String, Object>> rows;
        if (itemId != null) {
            rows = jdbc.queryForList(
                    DELEGATION_SELECT + " WHERE d.project_id = ? AND d.item_id = ?"
                            + " ORDER BY d.created_at DESC, d.id DESC",
                    projectId, itemId);
        } else {
            rows = jdbc.queryForList(
                    DELEGATION_SELECT + " WHERE d.project_id = ?"
                            + " ORDER BY d.created_at DESC, d.id DESC",
                    projectId);
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(toDelegationDto(row));
        return out;
    }

    public Map<String, Object> getDelegationRow(String id) {
        List<Map<String, Object>> rows = jdbc.queryForList(DELEGATION_SELECT + " WHERE d.id = ?", id);
        if (rows.isEmpty()) throw new ApiException(404, "delegation_not_found", "委派记录不存在");
        return rows.get(0);
    }

    /**
     * A delegation records a "delegated" action and makes the agent the item owner.
     * The item state machine stays in the items domain's updateItem.
     *
     * <p>访问权限校验：只有 accessScope=project 的 AI 成员可以承接事项；analysis/readonly 成员被拒绝（403）。</p>
     */
    @Transactional
    public Map<String, Object> createDelegation(AuthUser actor, String projectId, String itemId,
                                                String agentId, String note, String ip) {
        Map<String, Object> item = items.getItemRow(itemId);
        if (item == null || !Objects.equals(item.get("project_id"), projectId)) {
            throw new ApiException(404, "item_not_found", "事项不存在");
        }

        List<Map<String, Object>> agentRows = jdbc.queryForList(
                "SELECT u.* FROM users u"
                        + " WHERE u.id = ? AND u.type = 'agent'"
                        + " AND EXISTS (SELECT 1 FROM project_members pm"
                        + " WHERE pm.project_id = ? AND pm.user_id = u.id)",
                agentId, projectId);
        if (agentRows.isEmpty()) {
            throw new ApiException(400, "agent_not_found", "该智能体不是本项目的成员");
        }
        Map<String, Object> agent = agentRows.get(0);

        List<Map<String, Object>> profileRows = jdbc.queryForList(
                "SELECT access_scope FROM project_agents WHERE project_id = ? AND user_id = ?", projectId, agentId);
        if (!profileRows.isEmpty()) {
            String scope = text(profileRows.get(0).get("access_scope"));
            if (!"project".equals(scope)) {
                throw new ApiException(403, "agent_scope_denied", "该 AI 成员的访问权限不包含承接事项");
            }
        }

        // 同一事项同时只允许一条未结束（待接受或进行中）的委派，避免负责人被并发改写。
        List<Map<String, Object>> duplicate = jdbc.queryForList(
                "SELECT id FROM agent_delegations"
                        + " WHERE item_id = ? AND status IN ('pending', 'accepted')",
                itemId);
        if (!duplicate.isEmpty()) {
            throw new ApiException(409, "delegation_exists", "该事项已有待接受或进行中的委派");
        }

        if (!Objects.equals(item.get("owner_id"), agentId)) {
            items.updateItem(actor, item, Map.of("ownerId", agentId), ip);
        }

        String id = Ids.newId("dlg");
        String now = Ids.nowIso();
        jdbc.update(
                "INSERT INTO agent_delegations"
                        + " (id, project_id, item_id, from_user_id, to_agent_id, action, status, note, created_at, updated_at)"
                        + " VALUES (?, ?, ?, ?, ?, 'delegated', 'pending', ?, ?, ?)",
                id, projectId, item.get("id"), actor.id, agentId, note, now, now);

        String label = item.get("code") + " " + item.get("title") + " → " + agent.get("name");
        audit.record(AuditEntry.of(actor.id, actor.name, "create", label)
                .target("agent_delegation", id, label)
                .project(projectId)
                .ip(ip)
                .detail(note));
        notifications.notify(new NotificationsService.NotifyInput(
                agentId, "assign", "你收到新的委派：" + item.get("code") + " " + item.get("title"))
                .detail(note)
                .linkTo("/items/" + item.get("id"))
                .projectId(projectId)
                // 委派生命周期事件不参与 60s 去重：同一事项的连续委派/退回都是独立事件
                .dedupeWindowMs(0L));

        return toDelegationDto(getDelegationRow(id));
    }

    @Transactional
    public Map<String, Object> acceptDelegation(AuthUser actor, String delegationId, String ip) {
        Map<String, Object> row = getDelegationRow(delegationId);
        if (!"pending".equals(row.get("status"))) {
            throw new ApiException(409, "invalid_delegation_status", "只有待接受的委派可以接受");
        }
        String now = Ids.nowIso();
        jdbc.update(
                "UPDATE agent_delegations SET status = 'accepted', action = 'accepted', updated_at = ?"
                        + " WHERE id = ?",
                now, delegationId);

        String label = row.get("note") != null ? String.valueOf(row.get("note")) : delegationId;
        audit.record(AuditEntry.of(actor.id, actor.name, "accept", label)
                .target("agent_delegation", delegationId, label)
                .project(String.valueOf(row.get("project_id")))
                .ip(ip));
        notifications.notify(new NotificationsService.NotifyInput(String.valueOf(row.get("from_user_id")), "system", "委派已被接受")
                .detail(row.get("note") != null ? String.valueOf(row.get("note")) : null)
                .linkTo(row.get("item_id") != null ? "/items/" + row.get("item_id") : null)
                .projectId(String.valueOf(row.get("project_id")))
                .dedupeWindowMs(0L));

        return toDelegationDto(getDelegationRow(delegationId));
    }

    /** 承接方完成委派：status/action 均为 completed（此前误写为 returned，已修正）。 */
    @Transactional
    public Map<String, Object> completeDelegation(AuthUser actor, String delegationId, String note, String ip) {
        Map<String, Object> row = getDelegationRow(delegationId);
        if (!"accepted".equals(row.get("status"))) {
            throw new ApiException(409, "invalid_delegation_status", "只有已接受的委派可以完成");
        }
        String now = Ids.nowIso();
        jdbc.update(
                "UPDATE agent_delegations"
                        + " SET status = 'completed', action = 'completed', note = COALESCE(?, note), updated_at = ?"
                        + " WHERE id = ?",
                note, now, delegationId);

        Object label = note != null ? note : (row.get("note") != null ? row.get("note") : delegationId);
        audit.record(AuditEntry.of(actor.id, actor.name, "update", label == null ? null : String.valueOf(label))
                .target("agent_delegation", delegationId, label == null ? null : String.valueOf(label))
                .project(String.valueOf(row.get("project_id")))
                .ip(ip)
                .detail(note));
        notifications.notify(new NotificationsService.NotifyInput(String.valueOf(row.get("from_user_id")), "system", "委派已完成")
                .detail(note)
                .linkTo(row.get("item_id") != null ? "/items/" + row.get("item_id") : null)
                .projectId(String.valueOf(row.get("project_id")))
                .dedupeWindowMs(0L));

        return toDelegationDto(getDelegationRow(delegationId));
    }

    /**
     * 退回委派（pending 或 accepted）：status/action 均为 returned，保留原备注并追加退回原因；
     * 若事项当前负责人仍是该 agent，则把负责人交还给委派人。审计动作记为 reject，并通知委派人。
     */
    @Transactional
    public Map<String, Object> returnDelegation(AuthUser actor, String delegationId, String reason, String ip) {
        Map<String, Object> row = getDelegationRow(delegationId);
        Object status = row.get("status");
        if (!"pending".equals(status) && !"accepted".equals(status)) {
            throw new ApiException(409, "invalid_delegation_status", "只有待接受或已接受的委派可以退回");
        }
        String existingNote = row.get("note") == null ? "" : String.valueOf(row.get("note"));
        String cleanReason = reason == null ? "" : reason.trim();
        String newNote;
        if (cleanReason.isEmpty()) {
            newNote = existingNote.isEmpty() ? null : existingNote;
        } else if (existingNote.isBlank()) {
            newNote = "退回原因：" + cleanReason;
        } else {
            newNote = existingNote + "\n退回原因：" + cleanReason;
        }
        String now = Ids.nowIso();
        jdbc.update(
                "UPDATE agent_delegations SET status = 'returned', action = 'returned', note = ?, updated_at = ? WHERE id = ?",
                newNote, now, delegationId);

        String projectId = String.valueOf(row.get("project_id"));
        Object itemId = row.get("item_id");
        Object fromUserId = row.get("from_user_id");
        if (itemId != null && fromUserId != null) {
            Map<String, Object> item = items.getItemRow(String.valueOf(itemId));
            if (item != null && Objects.equals(item.get("owner_id"), row.get("to_agent_id"))) {
                items.updateItem(actor, item, Map.of("ownerId", fromUserId), ip);
            }
        }

        String label = cleanReason.isEmpty() ? (newNote == null ? delegationId : newNote) : cleanReason;
        audit.record(AuditEntry.of(actor.id, actor.name, "reject", label)
                .target("agent_delegation", delegationId, label)
                .project(projectId)
                .ip(ip)
                .detail(cleanReason.isEmpty() ? "退回委派" : "退回委派：" + cleanReason));
        notifications.notify(new NotificationsService.NotifyInput(String.valueOf(fromUserId), "system", "委派被退回")
                .detail(cleanReason.isEmpty() ? null : cleanReason)
                .linkTo(itemId != null ? "/items/" + itemId : null)
                .projectId(projectId)
                .dedupeWindowMs(0L));

        return toDelegationDto(getDelegationRow(delegationId));
    }
}
