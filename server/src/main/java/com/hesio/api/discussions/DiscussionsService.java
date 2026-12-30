package com.hesio.api.discussions;

import com.hesio.api.items.ItemsService;
import com.hesio.api.notifications.NotificationsService;
import com.hesio.api.notifications.NotificationsService.NotifyInput;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Discussions (discussion -> item conversion). Port of modules/discussions/service.ts.
 */
@Service
public class DiscussionsService {
    private static final String DISCUSSION_SELECT = """
              SELECT d.id, d.project_id, d.title, d.topic, d.author_id, d.status,
                     d.converted_item_id, d.created_at, d.updated_at,
                     u.name AS a_name, u.short_name AS a_short,
                     (SELECT COUNT(*) FROM messages m WHERE m.discussion_id = d.id) AS message_count
                FROM discussions d
                LEFT JOIN users u ON u.id = d.author_id
            """;

    private static final String MESSAGE_SELECT = """
              SELECT m.id, m.discussion_id, m.author_id, m.body, m.kind, m.seq, m.created_at,
                     u.name AS a_name, u.short_name AS a_short
                FROM messages m
                LEFT JOIN users u ON u.id = m.author_id
            """;

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final ItemsService items;
    private final NotificationsService notifications;
    private final ApplicationEventPublisher events;

    public DiscussionsService(JdbcTemplate jdbc, AuditService audit, ItemsService items,
                              NotificationsService notifications, ApplicationEventPublisher events) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.items = items;
        this.notifications = notifications;
        this.events = events;
    }

    // ------------------------------------------------------------------ DTO mapping

    /** Public because the global search module also maps discussion rows through this. */
    public Map<String, Object> toDiscussionSummary(Map<String, Object> row) {
        LinkedHashMap<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", Json.str(row.get("id")));
        dto.put("projectId", Json.str(row.get("project_id")));
        dto.put("title", Json.str(row.get("title")));
        dto.put("topic", Json.str(row.get("topic")));
        dto.put("author", authorRef(row, "author_id", "a_name", "a_short"));
        dto.put("status", Json.str(row.get("status")));
        dto.put("messageCount", Json.integer(row.get("message_count"), 0));
        dto.put("convertedItemId", Json.str(row.get("converted_item_id")));
        dto.put("createdAt", Json.str(row.get("created_at")));
        dto.put("updatedAt", Json.str(row.get("updated_at")));
        return dto;
    }

    private static Map<String, Object> authorRef(Map<String, Object> row, String idKey, String nameKey,
                                                 String shortKey) {
        String id = Json.str(row.get(idKey));
        String name = Json.str(row.get(nameKey));
        if (id == null || id.isEmpty() || name == null || name.isEmpty()) return null;
        Object shortRaw = row.get(shortKey);
        String shortName = shortRaw == null ? name : String.valueOf(shortRaw);
        LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
        ref.put("id", id);
        ref.put("name", name);
        ref.put("shortName", shortName);
        return ref;
    }

    private static Map<String, Object> toMessage(Map<String, Object> row) {
        LinkedHashMap<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", Json.str(row.get("id")));
        dto.put("discussionId", Json.str(row.get("discussion_id")));
        dto.put("author", authorRef(row, "author_id", "a_name", "a_short"));
        dto.put("body", Json.str(row.get("body")));
        dto.put("kind", Json.str(row.get("kind")));
        dto.put("createdAt", Json.str(row.get("created_at")));
        return dto;
    }

    // ------------------------------------------------------------------ reads

    public Map<String, Object> listDiscussions(String projectId, String q, Integer page, Integer pageSize) {
        int p = page == null ? 1 : Math.max(page, 1);
        int ps = pageSize == null ? 20 : Math.min(Math.max(pageSize, 1), 100);

        StringBuilder where = new StringBuilder("WHERE d.project_id = ?");
        List<Object> params = new ArrayList<>();
        params.add(projectId);
        String qTrimmed = q == null ? null : jsTrim(q);
        if (qTrimmed != null && !qTrimmed.isEmpty()) {
            String like = "%" + qTrimmed + "%";
            where.append(" AND (d.title LIKE ? OR COALESCE(d.topic, '') LIKE ? OR EXISTS (")
                    .append(" SELECT 1 FROM messages mq WHERE mq.discussion_id = d.id AND mq.body LIKE ?")
                    .append("))");
            params.add(like);
            params.add(like);
            params.add(like);
        }

        Integer total = jdbc.queryForObject(
                "SELECT COUNT(*) AS n FROM discussions d " + where, Integer.class, params.toArray());

        List<Object> pageParams = new ArrayList<>(params);
        pageParams.add(ps);
        pageParams.add((p - 1) * ps);
        List<Map<String, Object>> rows = jdbc.queryForList(
                DISCUSSION_SELECT + " " + where
                        + " ORDER BY d.updated_at DESC, d.created_at DESC, d.id DESC LIMIT ? OFFSET ?",
                pageParams.toArray());

        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) items.add(toDiscussionSummary(row));

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("total", total == null ? 0 : total);
        out.put("items", items);
        out.put("page", p);
        out.put("pageSize", ps);
        return out;
    }

    public Map<String, Object> getDiscussionRow(String id) {
        List<Map<String, Object>> rows = jdbc.queryForList(DISCUSSION_SELECT + " WHERE d.id = ?", id);
        if (rows.isEmpty()) throw ApiException.notFound("讨论不存在");
        return rows.get(0);
    }

    public Map<String, Object> getDiscussion(String id) {
        Map<String, Object> summary = toDiscussionSummary(getDiscussionRow(id));
        List<Map<String, Object>> msgRows = jdbc.queryForList(
                MESSAGE_SELECT + " WHERE m.discussion_id = ? ORDER BY m.seq ASC, m.created_at ASC", id);
        List<Map<String, Object>> messages = new ArrayList<>();
        for (Map<String, Object> r : msgRows) messages.add(toMessage(r));
        summary.put("messages", messages);
        return summary;
    }

    // ------------------------------------------------------------------ writes

    @Transactional
    public Map<String, Object> createDiscussion(AuthUser actor, Map<String, Object> project,
                                                Map<String, Object> input) {
        String id = Ids.newId("disc");
        String now = Ids.nowIso();
        String title = jsTrim(Json.str(input.get("title")) == null ? "" : Json.str(input.get("title")));
        if (title.isEmpty()) throw ApiException.badRequest("讨论标题不能为空");

        String topicRaw = Json.str(input.get("topic"));
        String topic = topicRaw == null ? null : jsTrim(topicRaw);
        if (topic != null && topic.isEmpty()) topic = null;
        String bodyRaw = Json.str(input.get("body"));
        String body = bodyRaw == null ? null : jsTrim(bodyRaw);

        jdbc.update("INSERT INTO discussions"
                        + " (id, project_id, title, topic, author_id, status, converted_item_id, created_at, updated_at)"
                        + " VALUES (?, ?, ?, ?, ?, 'open', NULL, ?, ?)",
                id, project.get("id"), title, topic, actor.id, now, now);

        if (body != null && !body.isEmpty()) {
            jdbc.update("INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at)"
                            + " VALUES (?, ?, ?, ?, 'text', 1, ?)",
                    Ids.newId("msg"), id, actor.id, body, now);
        }

        audit.record(AuditEntry.of(actor.id, actor.name, "create", title)
                .target("discussion", id, title)
                .project(Json.str(project.get("id")))
                .detail("发起讨论「" + title + "」"));

        Map<String, Object> created = getDiscussion(id);
        // 事务提交后由监听器推送给当前项目成员；刚创建时客户端尚未打开详情，只通知列表刷新。
        events.publishEvent(DiscussionChangeEvent.created(Json.str(project.get("id")), id, created));
        return created;
    }

    @Transactional
    public Map<String, Object> postMessage(AuthUser actor, Map<String, Object> discussion,
                                           Map<String, Object> input) {
        String raw = Json.str(input.get("body"));
        String body = raw == null ? "" : jsTrim(raw);
        if (body.isEmpty()) throw ApiException.badRequest("消息内容不能为空");
        if ("closed".equals(Json.str(discussion.get("status")))) {
            throw ApiException.conflict("讨论已关闭，无法继续发言");
        }

        String discussionId = Json.str(discussion.get("id"));
        String title = Json.str(discussion.get("title"));
        String projectId = Json.str(discussion.get("project_id"));
        String messageId = Ids.newId("msg");
        String now = Ids.nowIso();

        int maxSeq = maxSeq(discussionId);
        jdbc.update("INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at)"
                        + " VALUES (?, ?, ?, ?, 'text', ?, ?)",
                messageId, discussionId, actor.id, body, maxSeq + 1, now);
        jdbc.update("UPDATE discussions SET updated_at = ? WHERE id = ?", now, discussionId);

        audit.record(AuditEntry.of(actor.id, actor.name, "update", title)
                .target("discussion", discussionId, title)
                .project(projectId)
                .detail("在讨论「" + title + "」发言"));

        notifyMentions(actor, discussion, body);

        List<Map<String, Object>> rows = jdbc.queryForList(MESSAGE_SELECT + " WHERE m.id = ?", messageId);
        if (rows.isEmpty()) throw new IllegalStateException("message disappeared after insert");
        Map<String, Object> message = toMessage(rows.get(0));
        // 自己的页面与同账号的其它标签页也会收到；客户端按消息 id 去重。
        events.publishEvent(DiscussionChangeEvent.updated(projectId, discussionId, message));
        return message;
    }

    /** Notify project members named in @短名 / @姓名 mentions. */
    private void notifyMentions(AuthUser actor, Map<String, Object> discussion, String body) {
        String projectId = Json.str(discussion.get("project_id"));
        String discussionId = Json.str(discussion.get("id"));
        List<Map<String, Object>> members = jdbc.queryForList(
                "SELECT u.id, u.name, u.short_name FROM project_members pm"
                        + " JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ?", projectId);

        String snippet = body.length() > 120 ? body.substring(0, 120) + "…" : body;
        for (Map<String, Object> member : members) {
            String memberId = Json.str(member.get("id"));
            if (memberId == null || memberId.equals(actor.id)) continue;
            String name = Json.str(member.get("name"));
            String shortName = Json.str(member.get("short_name"));
            boolean mentioned = (shortName != null && body.contains("@" + shortName))
                    || (name != null && body.contains("@" + name));
            if (!mentioned) continue;
            notifications.notify(new NotifyInput(memberId, "mention", actor.name + " 在讨论中提到了你")
                    .detail(snippet)
                    .linkTo("/discussions?project=" + projectId + "&discussion=" + discussionId)
                    .projectId(projectId));
        }
    }

    @Transactional
    public Map<String, Object> convertDiscussion(AuthUser actor, Map<String, Object> discussion,
                                                 Map<String, Object> project, Map<String, Object> input) {
        String discussionId = Json.str(discussion.get("id"));
        String discussionTitle = Json.str(discussion.get("title"));
        String converted = Json.str(discussion.get("converted_item_id"));
        if (converted != null && !converted.isEmpty()) {
            throw ApiException.conflict("该讨论已转化为事项，不能重复转化");
        }

        String inputTitle = Json.str(input.get("title"));
        String title = jsTrim(inputTitle != null ? inputTitle : (discussionTitle == null ? "" : discussionTitle));
        if (title.isEmpty()) throw ApiException.badRequest("事项标题不能为空");
        Object acceptanceRaw = input.get("acceptance");
        if (!(acceptanceRaw instanceof List<?> acceptance) || acceptance.isEmpty()) {
            throw ApiException.badRequest("转化事项至少需要一条验收条件");
        }

        Map<String, Object> itemInput = new LinkedHashMap<>();
        itemInput.put("title", title);
        Object type = input.get("type");
        itemInput.put("type", type == null ? "task" : type);
        itemInput.put("status", "todo");
        itemInput.put("description", "由讨论「" + discussionTitle + "」转化");
        if (input.get("stageId") != null) itemInput.put("stageId", input.get("stageId"));
        itemInput.put("ownerId", input.get("ownerId"));
        if (input.get("reviewerId") != null) itemInput.put("reviewerId", input.get("reviewerId"));
        itemInput.put("dueDate", input.get("dueDate"));
        if (input.get("tags") != null) itemInput.put("tags", input.get("tags"));
        itemInput.put("acceptance", acceptance);

        Map<String, Object> created = items.createItem(actor, project, itemInput, (String) null);

        String now = Ids.nowIso();
        jdbc.update("UPDATE discussions SET converted_item_id = ?, updated_at = ? WHERE id = ?",
                created.get("id"), now, discussionId);

        int maxSeq = maxSeq(discussionId);
        String systemMessageId = Ids.newId("msg");
        jdbc.update("INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at)"
                        + " VALUES (?, ?, ?, ?, 'system', ?, ?)",
                systemMessageId, discussionId, actor.id,
                "已转化为事项 " + created.get("code") + "：" + created.get("title"), maxSeq + 1, now);

        audit.record(AuditEntry.of(actor.id, actor.name, "update", discussionTitle)
                .target("discussion", discussionId, discussionTitle)
                .project(Json.str(project.get("id")))
                .detail("讨论转化为事项 " + created.get("code")));

        List<Map<String, Object>> systemRows = jdbc.queryForList(MESSAGE_SELECT + " WHERE m.id = ?", systemMessageId);
        if (systemRows.isEmpty()) throw new IllegalStateException("system message disappeared after insert");
        events.publishEvent(DiscussionChangeEvent.updated(Json.str(project.get("id")), discussionId,
                toMessage(systemRows.get(0))));

        LinkedHashMap<String, Object> result = new LinkedHashMap<>();
        result.put("item", created);
        result.put("discussion", getDiscussion(discussionId));
        return result;
    }

    // ------------------------------------------------------------------ helpers

    private int maxSeq(String discussionId) {
        Integer n = jdbc.queryForObject(
                "SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE discussion_id = ?",
                Integer.class, discussionId);
        return n == null ? 0 : n;
    }

    /** JavaScript String#trim equivalent (includes Unicode space separators and BOM). */
    private static String jsTrim(String s) {
        int start = 0;
        int end = s.length();
        while (start < end && isJsSpace(s.charAt(start))) start++;
        while (end > start && isJsSpace(s.charAt(end - 1))) end--;
        return s.substring(start, end);
    }

    private static boolean isJsSpace(char c) {
        return Character.isWhitespace(c) || Character.isSpaceChar(c) || c == '\uFEFF';
    }
}
