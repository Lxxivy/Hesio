package com.hesio.api.items;

import com.hesio.common.AuthUser;
import com.hesio.common.Json;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * FR-07 任务位置与影响分析（只读）。
 *
 * <p>以事项依赖图（前置 → 下游）为唯一权威，返回：上下游范围、最长下游路径、直接前置/下游中
 * 尚未完成的等待对象、结构性关键卡口，以及基于计划日期的交付时间提示。所有结论都来自已登记
 * 数据；没有工期、产能或资源负载数据时，不推断交付是否“可行”。</p>
 */
@Service
public class ImpactService {

    private static final List<String> READ_ROLES = List.of("owner", "member", "viewer");
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");

    private final JdbcTemplate jdbc;
    private final ItemsService items;

    public ImpactService(JdbcTemplate jdbc, ItemsService items) {
        this.jdbc = jdbc;
        this.items = items;
    }

    /** 图中一个事项节点的只读快照。 */
    private static final class Node {
        String id;
        String code;
        String title;
        String type;
        String status;
        String ownerId;
        String ownerName;
        String ownerShort;
        String stageId;
        String stageName;
        String dueDateRaw;
        LocalDate dueDate;
        boolean blocked;
        String blockReason;
        String waitingOn;
        String releaseCondition;

        boolean isDone() {
            return "done".equals(status);
        }

        boolean isCancelled() {
            return "cancelled".equals(status);
        }

        /** 终态（完成或取消）不再作为待处理前置/下游，也不会阻塞交付时间。 */
        boolean isClosed() {
            return isDone() || isCancelled();
        }

        Map<String, Object> summary() {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("id", id);
            m.put("code", code);
            m.put("title", title);
            m.put("type", type);
            m.put("status", status);
            if (ownerId != null && !ownerId.isEmpty() && ownerName != null) {
                LinkedHashMap<String, Object> owner = new LinkedHashMap<>();
                owner.put("id", ownerId);
                owner.put("name", ownerName);
                owner.put("shortName", ownerShort == null ? ownerName : ownerShort);
                m.put("owner", owner);
            } else {
                m.put("owner", null);
            }
            if (stageId != null && !stageId.isEmpty() && stageName != null) {
                LinkedHashMap<String, Object> stage = new LinkedHashMap<>();
                stage.put("id", stageId);
                stage.put("name", stageName);
                m.put("stage", stage);
            } else {
                m.put("stage", null);
            }
            m.put("dueDate", dueDateRaw);
            m.put("blocked", blocked);
            m.put("blockReason", blocked ? blockReason : null);
            m.put("waitingOn", blocked ? waitingOn : null);
            m.put("releaseCondition", blocked ? releaseCondition : null);
            return m;
        }
    }

    /**
     * GET /api/items/{itemId}/impact。任何可读取该事项的项目成员（含 viewer）可读取。
     */
    public Map<String, Object> impact(AuthUser actor, String itemId) {
        items.requireItemAccess(itemId, actor.id, READ_ROLES);
        // 再次从数据库取整行，避免调用方传入的只是鉴权时的旧快照。
        Map<String, Object> focusRow = items.requireItem(itemId);
        String projectId = Json.str(focusRow.get("project_id"));

        LinkedHashMap<String, Node> nodes = loadNodes(projectId);
        Node focus = nodes.get(itemId);
        if (focus == null) throw new IllegalStateException("focus item missing from its project graph");

        Map<String, List<String>> up = new HashMap<>();
        Map<String, List<String>> down = new HashMap<>();
        for (String id : nodes.keySet()) {
            up.put(id, new ArrayList<>());
            down.put(id, new ArrayList<>());
        }
        List<Map<String, Object>> dependencyRows = jdbc.queryForList(
                "SELECT d.item_id AS item_id, d.depends_on_item_id AS depends_on_item_id "
                        + "FROM item_dependencies d "
                        + "JOIN items child ON child.id = d.item_id "
                        + "JOIN items parent ON parent.id = d.depends_on_item_id "
                        + "WHERE child.project_id = ? AND parent.project_id = ?",
                projectId, projectId);
        for (Map<String, Object> r : dependencyRows) {
            String child = Json.str(r.get("item_id"));
            String parent = Json.str(r.get("depends_on_item_id"));
            if (child == null || parent == null || child.equals(parent)) continue;
            if (!nodes.containsKey(child) || !nodes.containsKey(parent)) continue;
            up.get(child).add(parent);
            down.get(parent).add(child);
        }
        Comparator<String> byCode = (a, b) -> {
            int c = nodes.get(a).code.compareTo(nodes.get(b).code);
            return c != 0 ? c : a.compareTo(b);
        };
        for (List<String> list : up.values()) list.sort(byCode);
        for (List<String> list : down.values()) list.sort(byCode);

        List<String> directUp = up.get(itemId);
        List<String> directDown = down.get(itemId);
        List<String> upReach = reachable(itemId, up);
        List<String> downReach = reachable(itemId, down);
        upReach.sort(byCode);
        downReach.sort(byCode);
        Set<String> affected = new HashSet<>(downReach);
        affected.add(itemId);

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("projectId", projectId);
        out.put("generatedAt", java.time.OffsetDateTime.now(ZONE).truncatedTo(ChronoUnit.SECONDS).toString());
        out.put("focus", focus.summary());
        out.put("upstream", relationBlock(directUp, upReach, nodes));
        out.put("downstream", relationBlock(directDown, downReach, nodes));

        // 最长下游路径：以「依赖条数」最大为准，同长度按事项编号字典序选定，保证结果稳定。
        Map<String, List<String>> memo = new HashMap<>();
        List<String> longest = downReach.isEmpty()
                ? List.of()
                : longestFrom(itemId, down, nodes, memo, new HashSet<>());
        LinkedHashMap<String, Object> path = new LinkedHashMap<>();
        path.put("hops", longest.isEmpty() ? 0 : longest.size() - 1);
        path.put("items", summaries(longest, nodes));
        out.put("longestPath", path);

        List<Map<String, Object>> waitingFor = new ArrayList<>();
        for (String id : directUp) {
            Node n = nodes.get(id);
            if (!n.isClosed()) waitingFor.add(n.summary());
        }
        List<Map<String, Object>> waitingBy = new ArrayList<>();
        if (!focus.isClosed()) {
            for (String id : directDown) {
                Node n = nodes.get(id);
                if (!n.isClosed()) waitingBy.add(n.summary());
            }
        }
        out.put("waitingFor", waitingFor);
        out.put("waitingBy", waitingBy);
        out.put("bottlenecks", bottlenecks(focus, downReach, affected, up, down, nodes));
        out.put("schedule", schedule(focus, downReach, nodes));
        return out;
    }

    private LinkedHashMap<String, Node> loadNodes(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT i.id, i.code, i.title, i.type, i.status, i.owner_id, i.stage_id, i.due_date, "
                        + "i.blocked, i.block_reason, i.waiting_on, i.block_release_condition, "
                        + "o.name AS owner_name, o.short_name AS owner_short, s.name AS stage_name "
                        + "FROM items i "
                        + "LEFT JOIN users o ON o.id = i.owner_id "
                        + "LEFT JOIN stages s ON s.id = i.stage_id "
                        + "WHERE i.project_id = ? ORDER BY i.code ASC, i.id ASC",
                projectId);
        LinkedHashMap<String, Node> nodes = new LinkedHashMap<>();
        for (Map<String, Object> r : rows) {
            Node n = new Node();
            n.id = Json.str(r.get("id"));
            n.code = Json.str(r.get("code"));
            n.title = Json.str(r.get("title"));
            n.type = Json.str(r.get("type"));
            n.status = Json.str(r.get("status"));
            n.ownerId = Json.str(r.get("owner_id"));
            n.ownerName = Json.str(r.get("owner_name"));
            n.ownerShort = Json.str(r.get("owner_short"));
            n.stageId = Json.str(r.get("stage_id"));
            n.stageName = Json.str(r.get("stage_name"));
            n.dueDateRaw = Json.str(r.get("due_date"));
            n.dueDate = parseDueDate(n.dueDateRaw);
            n.blocked = Json.bool(r.get("blocked"));
            n.blockReason = Json.str(r.get("block_reason"));
            n.waitingOn = Json.str(r.get("waiting_on"));
            n.releaseCondition = Json.str(r.get("block_release_condition"));
            nodes.put(n.id, n);
        }
        return nodes;
    }

    private static LocalDate parseDueDate(String raw) {
        if (raw == null || !raw.matches("\\d{4}-\\d{2}-\\d{2}")) return null;
        try {
            return LocalDate.parse(raw);
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    private static Map<String, Object> relationBlock(List<String> direct, List<String> reach, LinkedHashMap<String, Node> nodes) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("directCount", direct.size());
        m.put("reachableCount", reach.size());
        m.put("items", summaries(reach, nodes));
        return m;
    }

    private static List<Map<String, Object>> summaries(Collection<String> ids, LinkedHashMap<String, Node> nodes) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (String id : ids) {
            Node n = nodes.get(id);
            if (n != null) out.add(n.summary());
        }
        return out;
    }

    /** 从 start 出发沿有向边可达的节点（不含 start），按编号排序，环形保护。 */
    private static List<String> reachable(String start, Map<String, List<String>> adj) {
        Set<String> seen = new HashSet<>();
        seen.add(start);
        Deque<String> queue = new ArrayDeque<>();
        queue.add(start);
        List<String> out = new ArrayList<>();
        while (!queue.isEmpty()) {
            String current = queue.poll();
            for (String next : adj.getOrDefault(current, List.of())) {
                if (seen.add(next)) {
                    queue.add(next);
                    out.add(next);
                }
            }
        }
        out.sort(String::compareTo);
        return out;
    }

    /**
     * 从 start 出发跳数最多的下游路径（含 start）。同样长取事项编号字典序更小者。
     * 图由数据库触发器保证无环；visiting 仍作为防御，遇到回边不展开。
     */
    private static List<String> longestFrom(String id,
                                           Map<String, List<String>> down,
                                           LinkedHashMap<String, Node> nodes,
                                           Map<String, List<String>> memo,
                                           Set<String> visiting) {
        List<String> cached = memo.get(id);
        if (cached != null) return cached;
        if (!visiting.add(id)) return List.of(id);
        List<String> best = List.of(id);
        for (String next : down.getOrDefault(id, List.of())) {
            List<String> tail = longestFrom(next, down, nodes, memo, visiting);
            List<String> candidate = new ArrayList<>();
            candidate.add(id);
            candidate.addAll(tail);
            if (candidate.size() > best.size()
                    || (candidate.size() == best.size() && compareCodes(candidate, best, nodes) < 0)) {
                best = candidate;
            }
        }
        visiting.remove(id);
        memo.put(id, best);
        return best;
    }

    private static int compareCodes(List<String> a, List<String> b, LinkedHashMap<String, Node> nodes) {
        int len = Math.min(a.size(), b.size());
        for (int i = 0; i < len; i++) {
            int c = nodes.get(a.get(i)).code.compareTo(nodes.get(b.get(i)).code);
            if (c != 0) return c;
        }
        return Integer.compare(a.size(), b.size());
    }

    /**
     * 结构性关键卡口（只在下游可达范围内找）：
     * - blocked：登记了阻塞；
     * - convergence：至少两个直接前置都落在「当前事项 + 其下游闭包」内，多路交付在此汇聚；
     * - branching：有至少两个直接下游，完成后才能推进多条工作线。
     */
    private static List<Map<String, Object>> bottlenecks(Node focus,
                                                         List<String> downReach,
                                                         Set<String> affected,
                                                         Map<String, List<String>> up,
                                                         Map<String, List<String>> down,
                                                         LinkedHashMap<String, Node> nodes) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (String id : downReach) {
            Node n = nodes.get(id);
            if (n.isCancelled()) continue;
            List<String> kinds = new ArrayList<>();
            List<String> evidence = new ArrayList<>();
            int prereqSources = 0;
            for (String p : up.getOrDefault(id, List.of())) {
                if (affected.contains(p)) prereqSources += 1;
            }
            int branches = down.getOrDefault(id, List.of()).size();
            if (n.blocked) {
                kinds.add("blocked");
                String what = n.blockReason == null || n.blockReason.isBlank() ? "原因未填写" : n.blockReason;
                String waiting = n.waitingOn == null || n.waitingOn.isBlank() ? "" : "；等待：" + n.waitingOn;
                evidence.add("已登记阻塞：" + what + waiting);
            }
            if (prereqSources >= 2) {
                kinds.add("convergence");
                evidence.add("有 " + prereqSources + " 个直接前置受 " + focus.code + " 影响，多路交付在此汇聚");
            }
            if (branches >= 2) {
                kinds.add("branching");
                evidence.add("完成后才能推进 " + branches + " 项直接下游");
            }
            if (kinds.isEmpty()) continue;
            LinkedHashMap<String, Object> b = new LinkedHashMap<>();
            b.put("item", n.summary());
            b.put("kinds", kinds);
            b.put("evidence", evidence);
            b.put("affectedPrereqCount", prereqSources);
            b.put("directDownstreamCount", branches);
            b.put("reachableDownstreamCount", reachable(id, down).size());
            out.add(b);
        }
        return out;
    }

    /**
     * 时间影响：只比较已登记的 YYYY-MM-DD 计划日期，不把缺少排期的下游当成“无风险”，
     * 也不把日期顺序当成工期或产能承诺。
     */
    private static Map<String, Object> schedule(Node focus, List<String> downReach, LinkedHashMap<String, Node> nodes) {
        LocalDate asOf = LocalDate.now(ZONE);
        List<Node> pending = new ArrayList<>();
        for (String id : downReach) {
            Node n = nodes.get(id);
            if (!n.isClosed()) pending.add(n);
        }
        boolean focusOverdue = !focus.isClosed() && focus.dueDate != null && focus.dueDate.isBefore(asOf);

        List<Map<String, Object>> conflicts = new ArrayList<>();
        List<Map<String, Object>> unscheduled = new ArrayList<>();
        int dated = 0;
        for (Node n : pending) {
            if (n.dueDate == null) {
                if (!focus.isClosed()) unscheduled.add(n.summary());
            } else {
                dated += 1;
                if (!focus.isClosed() && focus.dueDate != null && n.dueDate.isBefore(focus.dueDate)) {
                    LinkedHashMap<String, Object> c = new LinkedHashMap<>();
                    c.put("item", n.summary());
                    c.put("focusDueDate", focus.dueDate.toString());
                    c.put("downstreamDueDate", n.dueDate.toString());
                    c.put("daysEarly", ChronoUnit.DAYS.between(n.dueDate, focus.dueDate));
                    conflicts.add(c);
                }
            }
        }

        String status;
        String summary;
        if (focus.isCancelled()) {
            status = "cancelled";
            summary = "当前事项已取消，不再推进，也不占用下游交付时间；如保留了下游依赖，请重开事项或移除相关依赖。";
            conflicts = List.of();
            unscheduled = List.of();
        } else if (focus.isDone()) {
            status = "done";
            summary = "当前事项已完成，不再阻塞下游交付；时间影响已解除。";
            conflicts = List.of();
            unscheduled = List.of();
        } else if (pending.isEmpty()) {
            status = "clear";
            summary = (focusOverdue
                    ? "当前事项计划完成日 " + focus.dueDate + " 已早于评估日 " + asOf + "，且尚未完成。"
                    : "")
                    + "没有未完成的下游事项，当前没有需要评估的下游交付时间冲突。";
        } else if (focus.dueDate == null) {
            status = "undetermined";
            summary = "当前事项未设置有效计划日期，无法比较 " + pending.size() + " 项未完成下游事项的时间窗口，时间影响尚不能确定。";
        } else {
            String overdue = focusOverdue
                    ? "当前事项计划完成日 " + focus.dueDate + " 已早于评估日 " + asOf + "，且尚未完成。"
                    : "";
            if (!conflicts.isEmpty()) {
                status = "conflict";
                summary = overdue + "发现 " + conflicts.size() + " 项未完成下游事项的计划日期早于当前事项计划完成日 "
                        + focus.dueDate + "，交付时间存在冲突"
                        + (unscheduled.isEmpty() ? "。" : "；另有 " + unscheduled.size() + " 项未排期，其时间影响尚不能确定。");
            } else if (!unscheduled.isEmpty()) {
                status = "undetermined";
                summary = overdue + "有 " + unscheduled.size() + " 项未完成下游事项未设置有效计划日期，时间影响尚不能确定。";
            } else {
                status = "ordered";
                summary = overdue + "未完成下游事项均有有效计划日期，且不早于当前事项计划完成日 " + focus.dueDate
                        + "；但未估算工期与资源产能，交付可行性尚不能确认。";
            }
        }

        LinkedHashMap<String, Object> s = new LinkedHashMap<>();
        s.put("asOf", asOf.toString());
        s.put("status", status);
        s.put("summary", summary);
        s.put("focusDueDate", focus.dueDate == null ? null : focus.dueDate.toString());
        s.put("focusOverdue", focusOverdue);
        s.put("pendingDownstreamCount", pending.size());
        s.put("datedDownstreamCount", dated);
        s.put("conflicts", conflicts);
        s.put("unscheduled", unscheduled);
        return s;
    }
}
