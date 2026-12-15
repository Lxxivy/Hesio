package com.hesio.api.agents;

import com.hesio.api.items.ItemsService;
import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Serializers;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Port of modules/agents/service.ts: AI members and item delegations. */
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

    private final JdbcTemplate jdbc;
    private final ItemsService items;
    private final NotificationsService notifications;
    private final AuditService audit;

    public AgentsService(JdbcTemplate jdbc, ItemsService items, NotificationsService notifications,
                         AuditService audit) {
        this.jdbc = jdbc;
        this.items = items;
        this.notifications = notifications;
        this.audit = audit;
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

        List<Map<String, Object>> duplicate = jdbc.queryForList(
                "SELECT id FROM agent_delegations"
                        + " WHERE item_id = ? AND to_agent_id = ? AND status = 'pending'",
                itemId, agentId);
        if (!duplicate.isEmpty()) {
            throw new ApiException(409, "delegation_exists", "该事项已存在待接受的委派");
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
                .linkTo("/items/" + item.get("id")));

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
                .linkTo(row.get("item_id") != null ? "/items/" + row.get("item_id") : null));

        return toDelegationDto(getDelegationRow(delegationId));
    }

    @Transactional
    public Map<String, Object> completeDelegation(AuthUser actor, String delegationId, String note, String ip) {
        Map<String, Object> row = getDelegationRow(delegationId);
        if (!"accepted".equals(row.get("status"))) {
            throw new ApiException(409, "invalid_delegation_status", "只有已接受的委派可以完成");
        }
        String now = Ids.nowIso();
        jdbc.update(
                "UPDATE agent_delegations"
                        + " SET status = 'returned', action = 'returned', note = COALESCE(?, note), updated_at = ?"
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
                .linkTo(row.get("item_id") != null ? "/items/" + row.get("item_id") : null));

        return toDelegationDto(getDelegationRow(delegationId));
    }
}
