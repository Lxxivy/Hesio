package com.hesio.api.canvas;

import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * FR-06 自由画布（Canvas）。
 *
 * 设计要点：画布只是「展示层布局」，与业务属性严格分离。
 *  - item 节点引用 items 表里的事项，状态/负责人/截止日期/依赖等全部实时取自事项本身；
 *    在画布中只能改坐标（拖拽），不能改业务字段；移出画布也不会删除事项。
 *  - note 节点是自由资料卡（标题/说明/链接/颜色），用来空间化整理文档、参考链接等资料，
 *    不进入事项列表、看板、依赖图，也不参与阻塞/验收计算。
 *  - 坐标、资料卡内容按项目持久化，团队成员（owner/member）共享同一画布；viewer 只读；归档项目只读。
 *  - 拖动只更新 x/y，不隐式修改负责人/日期/前置条件；每次拖拽保存记一条审计记录（含前后坐标）。
 */
@Service
public class CanvasService {
    public static final Set<String> NOTE_COLORS = new LinkedHashSet<>(List.of("slate", "amber", "blue", "green", "rose", "violet"));
    public static final double MAX_COORD = 4000d;
    private static final int MAX_LAYOUT_NODES = 500;
    private static final int MAX_TITLE = 80;
    private static final int MAX_BODY = 2000;
    private static final int MAX_LINK = 500;

    private static final String SELECT_SQL =
            "SELECT c.id, c.project_id, c.kind, c.item_id, c.title AS note_title, c.body, c.link_url, c.color, "
                    + "c.x, c.y, c.z_index, c.created_by, c.created_at, c.updated_at, u.name AS created_by_name, "
                    + "i.code AS item_code, i.title AS item_title, i.status AS item_status, i.type AS item_type, "
                    + "i.due_date AS item_due_date, i.owner_id AS item_owner_id, i.blocked AS item_blocked, "
                    + "ou.name AS item_owner_name "
                    + "FROM canvas_nodes c "
                    + "LEFT JOIN users u ON u.id = c.created_by "
                    + "LEFT JOIN items i ON i.id = c.item_id "
                    + "LEFT JOIN users ou ON ou.id = i.owner_id "
                    + "WHERE c.project_id = ? "
                    + "ORDER BY c.z_index ASC, c.created_at ASC, c.id ASC";

    private final JdbcTemplate jdbc;
    private final AuditService audit;

    public CanvasService(JdbcTemplate jdbc, AuditService audit) {
        this.jdbc = jdbc;
        this.audit = audit;
    }

    // ------------------------------------------------------------------ 查询

    public List<Map<String, Object>> listNodes(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(SELECT_SQL, projectId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(toDto(row));
        return out;
    }

    private Map<String, Object> requireNodeRow(String projectId, String nodeId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT c.*, i.code AS item_code, i.title AS item_title, i.status AS item_status, i.type AS item_type, "
                        + "i.due_date AS item_due_date, i.owner_id AS item_owner_id, i.blocked AS item_blocked, "
                        + "ou.name AS item_owner_name, u.name AS created_by_name "
                        + "FROM canvas_nodes c LEFT JOIN items i ON i.id = c.item_id "
                        + "LEFT JOIN users ou ON ou.id = i.owner_id LEFT JOIN users u ON u.id = c.created_by "
                        + "WHERE c.id = ? AND c.project_id = ?",
                nodeId, projectId);
        if (rows.isEmpty()) throw ApiException.of(404, "canvas_node_not_found", "画布节点不存在：" + nodeId);
        return rows.get(0);
    }

    private Map<String, Object> readNode(String projectId, String nodeId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                SELECT_SQL.replace("WHERE c.project_id = ?", "WHERE c.project_id = ? AND c.id = ?"),
                projectId, nodeId);
        return rows.isEmpty() ? null : toDto(rows.get(0));
    }

    private static String s(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    private static String nvl(Object value) {
        return value == null ? "" : String.valueOf(value);
    }

    private static double num(Object value) {
        return value instanceof Number n ? n.doubleValue() : 0d;
    }

    private Map<String, Object> toDto(Map<String, Object> r) {
        boolean isItem = "item".equals(s(r.get("kind")));
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("id", s(r.get("id")));
        d.put("projectId", s(r.get("project_id")));
        d.put("kind", s(r.get("kind")));
        d.put("itemId", isItem ? s(r.get("item_id")) : null);
        d.put("title", isItem ? nvl(r.get("item_title")) : nvl(r.get("note_title")));
        d.put("body", isItem ? null : nvl(r.get("body")));
        d.put("linkUrl", isItem ? null : (r.get("link_url") == null ? "" : s(r.get("link_url"))));
        d.put("color", isItem ? null : (r.get("color") == null ? "slate" : s(r.get("color"))));
        d.put("x", num(r.get("x")));
        d.put("y", num(r.get("y")));
        d.put("z", ((Number) (r.get("z_index") instanceof Number n ? n : 0)).intValue());
        d.put("createdBy", s(r.get("created_by")));
        d.put("createdByName", r.get("created_by_name") == null ? "已注销用户" : s(r.get("created_by_name")));
        d.put("createdAt", s(r.get("created_at")));
        d.put("updatedAt", s(r.get("updated_at")));
        if (isItem) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", s(r.get("item_id")));
            item.put("code", nvl(r.get("item_code")));
            item.put("title", nvl(r.get("item_title")));
            item.put("status", nvl(r.get("item_status")));
            item.put("type", nvl(r.get("item_type")));
            item.put("dueDate", nvl(r.get("item_due_date")));
            item.put("ownerId", r.get("item_owner_id") == null ? null : s(r.get("item_owner_id")));
            item.put("ownerName", r.get("item_owner_name") == null ? null : s(r.get("item_owner_name")));
            item.put("blocked", num(r.get("item_blocked")) != 0d);
            d.put("item", item);
        } else {
            d.put("item", null);
        }
        return d;
    }

    // ------------------------------------------------------------------ 新增节点

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    private static Double readCoord(List<Map<String, Object>> issues, Map<String, Object> in, String key, String path) {
        if (!in.containsKey(key) || in.get(key) == null) return null;
        Object raw = in.get(key);
        if (!(raw instanceof Number n) || !Double.isFinite(n.doubleValue())) {
            issues.add(issue(path, "坐标必须是数字"));
            return null;
        }
        double v = n.doubleValue();
        if (v < 0 || v > MAX_COORD) {
            issues.add(issue(path, "坐标必须在 0 到 " + (int) MAX_COORD + " 之间"));
            return null;
        }
        return v;
    }

    private static String cleanText(Object raw) {
        if (raw == null) return "";
        return String.valueOf(raw).replace("\r\n", "\n").replace('\r', '\n').trim();
    }

    private static String validateLink(Object raw, List<Map<String, Object>> issues, String path) {
        String link = cleanText(raw);
        if (link.isEmpty()) return "";
        if (link.length() > MAX_LINK) {
            issues.add(issue(path, "链接不能超过 " + MAX_LINK + " 个字符"));
            return "";
        }
        if (!link.matches("^https?://[^\\s]+$")) {
            issues.add(issue(path, "链接需以 http:// 或 https:// 开头"));
            return "";
        }
        return link;
    }

    @Transactional
    public Map<String, Object> createNode(AuthUser actor, String projectId, Map<String, Object> input, String ip) {
        Map<String, Object> in = input == null ? new HashMap<>() : input;
        List<Map<String, Object>> issues = new ArrayList<>();
        String kind = cleanText(in.get("kind"));
        if (!"item".equals(kind) && !"note".equals(kind)) {
            issues.add(issue("kind", "节点类型必须为 item（工作事项）或 note（资料卡）"));
        }
        Double x = readCoord(issues, in, "x", "x");
        Double y = readCoord(issues, in, "y", "y");

        Map<String, Object> itemRow = null;
        String title = "";
        String body = "";
        String linkUrl = "";
        String color = "slate";
        String itemId = null;

        if ("item".equals(kind)) {
            itemId = cleanText(in.get("itemId"));
            if (itemId.isEmpty()) {
                issues.add(issue("itemId", "请选择要放入画布的工作事项"));
            } else {
                List<Map<String, Object>> items = jdbc.queryForList(
                        "SELECT * FROM items WHERE id = ? AND project_id = ?", itemId, projectId);
                if (items.isEmpty()) {
                    issues.add(issue("itemId", "工作事项不存在或不属于该项目"));
                } else {
                    itemRow = items.get(0);
                }
            }
        } else if ("note".equals(kind)) {
            title = cleanText(in.get("title"));
            if (title.isEmpty()) {
                issues.add(issue("title", "资料卡标题不能为空"));
            } else if (title.length() > MAX_TITLE) {
                issues.add(issue("title", "资料卡标题不能超过 " + MAX_TITLE + " 个字符"));
            }
            body = cleanText(in.get("body"));
            if (body.length() > MAX_BODY) issues.add(issue("body", "资料卡说明不能超过 " + MAX_BODY + " 个字符"));
            linkUrl = validateLink(in.get("linkUrl"), issues, "linkUrl");
            if (in.get("color") != null && !cleanText(in.get("color")).isEmpty()) {
                color = cleanText(in.get("color"));
                if (!NOTE_COLORS.contains(color)) issues.add(issue("color", "不支持的资料卡颜色：" + color));
            }
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        if ("item".equals(kind)) {
            List<Map<String, Object>> dup = jdbc.queryForList(
                    "SELECT id FROM canvas_nodes WHERE project_id = ? AND item_id = ?", projectId, itemId);
            if (!dup.isEmpty()) {
                throw ApiException.of(409, "canvas_node_exists", "该工作事项已在画布中，可直接拖动调整位置");
            }
        }

        int count = jdbc.queryForObject("SELECT COUNT(*) FROM canvas_nodes WHERE project_id = ?", Integer.class, projectId);
        double px = x != null ? x : 48d + (count % 4) * 288d;
        double py = y != null ? y : 48d + (Math.floor(count / 4.0)) * 208d;
        Integer maxZ = jdbc.queryForObject("SELECT COALESCE(MAX(z_index), 0) FROM canvas_nodes WHERE project_id = ?", Integer.class, projectId);
        int z = (maxZ == null ? 0 : maxZ) + 1;
        String id = Ids.newId("cnode");
        String now = Ids.nowIso();
        String actorId = actor == null ? null : actor.id;
        String actorName = actor == null ? "系统" : actor.name;

        jdbc.update(
                "INSERT INTO canvas_nodes (id, project_id, kind, item_id, title, body, link_url, color, x, y, z_index, created_by, created_at, updated_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, projectId, kind, itemId, "note".equals(kind) ? title : null, "note".equals(kind) ? body : null,
                "note".equals(kind) ? linkUrl : null, "note".equals(kind) ? color : null, px, py, z, actorId, now, now);

        String label;
        Map<String, Object> detail = new LinkedHashMap<>();
        if ("item".equals(kind)) {
            String code = nvl(itemRow.get("code"));
            String itemTitle = nvl(itemRow.get("title"));
            label = (code + " " + itemTitle).trim();
            detail.put("message", "在自由画布中放入工作事项节点（仅展示位置，不改变事项业务属性）");
            detail.put("itemId", itemId);
            detail.put("itemCode", code);
            detail.put("itemTitleAtTime", itemTitle);
        } else {
            label = "资料卡：" + title;
            detail.put("message", "在自由画布中新增资料卡");
        }
        detail.put("nodeId", id);
        detail.put("kind", kind);
        detail.put("position", pos(px, py));
        audit.record(AuditEntry.of(actorId, actorName, "create", label)
                .target("canvas_node", id, label).project(projectId).ip(ip).detail(Json.write(detail)));
        return readNode(projectId, id);
    }

    // ------------------------------------------------------------------ 批量保存拖拽位置

    @Transactional
    public Map<String, Object> updateLayout(AuthUser actor, String projectId, Map<String, Object> input, String ip) {
        Map<String, Object> in = input == null ? new HashMap<>() : input;
        List<Map<String, Object>> issues = new ArrayList<>();
        Object rawPositions = in.get("positions");
        List<?> positions = rawPositions instanceof List<?> l ? l : null;
        if (positions == null) {
            issues.add(issue("positions", "需要提供节点位置列表 positions"));
        } else if (positions.isEmpty() || positions.size() > MAX_LAYOUT_NODES) {
            issues.add(issue("positions", "positions 需包含 1 到 " + MAX_LAYOUT_NODES + " 个节点位置"));
        }
        List<Map<String, Object>> parsed = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        if (positions != null) {
            for (int i = 0; i < positions.size(); i++) {
                Object raw = positions.get(i);
                String prefix = "positions[" + i + "]";
                if (!(raw instanceof Map<?, ?> m)) {
                    issues.add(issue(prefix, "节点位置必须是对象 {id, x, y}"));
                    continue;
                }
                Map<String, Object> entry = new LinkedHashMap<>();
                for (Map.Entry<?, ?> e : m.entrySet()) entry.put(String.valueOf(e.getKey()), e.getValue());
                String id = cleanText(entry.get("id"));
                if (id.isEmpty()) {
                    issues.add(issue(prefix + ".id", "缺少节点 id"));
                } else if (!seen.add(id)) {
                    issues.add(issue(prefix + ".id", "同一节点在本次保存中重复出现：" + id));
                }
                Double x = readCoord(issues, entry, "x", prefix + ".x");
                Double y = readCoord(issues, entry, "y", prefix + ".y");
                if (x != null && y != null) {
                    Map<String, Object> p = new LinkedHashMap<>();
                    p.put("id", id);
                    p.put("x", x);
                    p.put("y", y);
                    parsed.add(p);
                }
            }
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String actorId = actor == null ? null : actor.id;
        String actorName = actor == null ? "系统" : actor.name;
        String now = Ids.nowIso();
        int updated = 0;
        for (Map<String, Object> p : parsed) {
            String id = String.valueOf(p.get("id"));
            double nx = num(p.get("x"));
            double ny = num(p.get("y"));
            Map<String, Object> row = requireNodeRow(projectId, id);
            double ox = num(row.get("x"));
            double oy = num(row.get("y"));
            if (Math.abs(ox - nx) < 1e-9 && Math.abs(oy - ny) < 1e-9) continue;
            jdbc.update("UPDATE canvas_nodes SET x = ?, y = ?, updated_at = ? WHERE id = ? AND project_id = ?",
                    nx, ny, now, id, projectId);
            updated++;
            String label;
            if ("item".equals(s(row.get("kind")))) {
                label = (nvl(row.get("item_code")) + " " + nvl(row.get("item_title"))).trim();
            } else {
                label = "资料卡：" + nvl(row.get("title"));
            }
            audit.recordDiff(
                    AuditEntry.of(actorId, actorName, "update", label)
                            .target("canvas_node", id, label).project(projectId).ip(ip),
                    "拖动画布节点（仅更新展示坐标，不修改事项业务属性）",
                    pos(ox, oy), pos(nx, ny), null);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("ok", true);
        result.put("updated", updated);
        result.put("received", parsed.size());
        return result;
    }

    private static Map<String, Object> pos(double x, double y) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("x", x);
        m.put("y", y);
        return m;
    }

    // ------------------------------------------------------------------ 编辑资料卡

    @Transactional
    public Map<String, Object> updateNode(AuthUser actor, String projectId, String nodeId, Map<String, Object> input, String ip) {
        Map<String, Object> row = requireNodeRow(projectId, nodeId);
        if ("item".equals(s(row.get("kind")))) {
            throw ApiException.of(400, "canvas_item_readonly",
                    "工作事项节点由事项数据驱动，画布中只可调整位置；标题、状态、负责人、日期等请在事项详情中修改");
        }
        Map<String, Object> in = input == null ? new HashMap<>() : input;
        List<Map<String, Object>> issues = new ArrayList<>();
        boolean touched = false;
        String title = nvl(row.get("title"));
        String body = nvl(row.get("body"));
        String linkUrl = nvl(row.get("link_url"));
        String color = row.get("color") == null ? "slate" : s(row.get("color"));

        if (in.containsKey("title")) {
            touched = true;
            title = cleanText(in.get("title"));
            if (title.isEmpty()) issues.add(issue("title", "资料卡标题不能为空"));
            else if (title.length() > MAX_TITLE) issues.add(issue("title", "资料卡标题不能超过 " + MAX_TITLE + " 个字符"));
        }
        if (in.containsKey("body")) {
            touched = true;
            body = cleanText(in.get("body"));
            if (body.length() > MAX_BODY) issues.add(issue("body", "资料卡说明不能超过 " + MAX_BODY + " 个字符"));
        }
        if (in.containsKey("linkUrl")) {
            touched = true;
            linkUrl = validateLink(in.get("linkUrl"), issues, "linkUrl");
        }
        if (in.containsKey("color")) {
            touched = true;
            color = in.get("color") == null || cleanText(in.get("color")).isEmpty() ? "slate" : cleanText(in.get("color"));
            if (!NOTE_COLORS.contains(color)) issues.add(issue("color", "不支持的资料卡颜色：" + color));
        }
        if (!touched) {
            issues.add(issue("content", "至少提供一个可修改字段：title、body、linkUrl 或 color"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String now = Ids.nowIso();
        jdbc.update("UPDATE canvas_nodes SET title = ?, body = ?, link_url = ?, color = ?, updated_at = ? WHERE id = ? AND project_id = ?",
                title, body, linkUrl, color, now, nodeId, projectId);

        Map<String, Object> before = new LinkedHashMap<>();
        before.put("title", nvl(row.get("title")));
        before.put("body", nvl(row.get("body")));
        before.put("linkUrl", nvl(row.get("link_url")));
        before.put("color", row.get("color") == null ? "slate" : s(row.get("color")));
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("title", title);
        after.put("body", body);
        after.put("linkUrl", linkUrl);
        after.put("color", color);
        String actorId = actor == null ? null : actor.id;
        String actorName = actor == null ? "系统" : actor.name;
        String label = "资料卡：" + title;
        audit.recordDiff(
                AuditEntry.of(actorId, actorName, "update", label)
                        .target("canvas_node", nodeId, label).project(projectId).ip(ip),
                "编辑画布资料卡内容", before, after, null);
        return readNode(projectId, nodeId);
    }

    // ------------------------------------------------------------------ 移出/删除节点

    @Transactional
    public Map<String, Object> deleteNode(AuthUser actor, String projectId, String nodeId, String ip) {
        Map<String, Object> row = requireNodeRow(projectId, nodeId);
        boolean isItem = "item".equals(s(row.get("kind")));
        String label = isItem
                ? (nvl(row.get("item_code")) + " " + nvl(row.get("item_title"))).trim()
                : "资料卡：" + nvl(row.get("title"));
        jdbc.update("DELETE FROM canvas_nodes WHERE id = ? AND project_id = ?", nodeId, projectId);

        String actorId = actor == null ? null : actor.id;
        String actorName = actor == null ? "系统" : actor.name;
        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("message", isItem ? "从自由画布移出工作事项节点（仅移出展示，不删除事项及其依赖/验收记录）" : "删除画布资料卡");
        detail.put("nodeId", nodeId);
        detail.put("kind", isItem ? "item" : "note");
        if (isItem) detail.put("itemId", s(row.get("item_id")));
        else {
            detail.put("title", nvl(row.get("title")));
            detail.put("linkUrl", nvl(row.get("link_url")));
        }
        audit.record(AuditEntry.of(actorId, actorName, "update", label)
                .target("canvas_node", nodeId, label).project(projectId).ip(ip).detail(Json.write(detail)));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("ok", true);
        result.put("id", nodeId);
        return result;
    }
}
