package com.hesio.api.notifications;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Port of modules/notifications/routes.ts. */
@RestController
@RequestMapping("/api")
public class NotificationsController {
    private final NotificationsService notifications;
    private final NotificationEventHub eventHub;

    public NotificationsController(NotificationsService notifications, NotificationEventHub eventHub) {
        this.notifications = notifications;
        this.eventHub = eventHub;
    }

    @GetMapping("/notifications")
    public Map<String, Object> list(@RequestParam(required = false) String unread,
                                    @RequestParam(required = false) String limit,
                                    @RequestParam(required = false) String kind,
                                    @RequestParam(required = false) String projectId) {
        AuthUser actor = AuthContext.require();
        List<Map<String, Object>> issues = new ArrayList<>();
        Integer parsedLimit = null;
        if (limit != null) {
            parsedLimit = coerceInt(limit, issues, "limit", 1, 100);
        }
        String kindFilter = kind == null ? "" : kind.trim();
        String projectFilter = projectId == null ? "" : projectId.trim();
        if (!kindFilter.isEmpty() && !NotificationsService.KINDS.contains(kindFilter)) {
            issues.add(issue("kind", "未知的通知事件类型：" + kindFilter));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        List<Map<String, Object>> items = notifications.listNotifications(actor.id, truthy(unread), kindFilter,
                projectFilter, parsedLimit);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        out.put("unread", notifications.unreadCount(actor.id));
        return out;
    }

    /**
     * 当前登录用户的实时通知事件流（SSE，单实例内存广播，不保存历史事件）。
     * 连接建立后立即推送命名事件 ready，data 为
     * {"type":"ready","unread":当前未读数,"heartbeatMs":心跳毫秒,"connectionId":"非敏感短id"}；
     * 之后仅在通知真正新建/标已读/标未读/全部已读且所属事务提交后推送命名事件 notification。
     * 客户端只能订阅自己的频道（频道键为 AuthContext 解析出的 actor.id，不接受 userId 参数）。
     */
    @GetMapping(value = "/notifications/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter events(HttpServletResponse response) {
        AuthUser actor = AuthContext.require();
        // 超限、未启用或初始化失败时在这里抛出（此时尚未返回 SSE，也未提交响应/写响应头），交给全局异常处理器返回 JSON。
        SseEmitter emitter = eventHub.open(actor.id);
        // 显式设置 SSE 响应头，避免代理缓冲与转换，并确保 Content-Type 精确为 text/event-stream;charset=UTF-8。
        response.setContentType("text/event-stream;charset=UTF-8");
        response.setCharacterEncoding("UTF-8");
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-cache, no-transform");
        response.setHeader("X-Accel-Buffering", "no");
        return emitter;
    }

    @PostMapping("/notifications/read-all")
    public Map<String, Object> readAll() {
        AuthUser actor = AuthContext.require();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("updated", notifications.markAllRead(actor.id));
        return out;
    }

    @PostMapping("/notifications/{notificationId}/read")
    public Map<String, Object> read(@PathVariable("notificationId") String notificationId) {
        AuthUser actor = AuthContext.require();
        return notifications.markRead(actor.id, notificationId);
    }

    /** FR-11：把一条已读通知标回未读（只改通知，不影响事项）。 */
    @PostMapping("/notifications/{notificationId}/unread")
    public Map<String, Object> unread(@PathVariable("notificationId") String notificationId) {
        AuthUser actor = AuthContext.require();
        return notifications.markUnread(actor.id, notificationId);
    }

    /** FR-11：当前用户按「项目 × 事件类型」的订阅设置目录。 */
    @GetMapping("/notifications/subscriptions")
    public Map<String, Object> subscriptions() {
        AuthUser actor = AuthContext.require();
        return notifications.listSubscriptions(actor.id);
    }

    /** FR-11：保存某项目的通知订阅开关（仅项目成员可改自己的订阅）。 */
    @PutMapping("/notifications/subscriptions/{projectId}")
    public Map<String, Object> saveSubscriptions(@PathVariable String projectId,
                                                 @RequestBody(required = false) Map<String, Object> body) {
        AuthUser actor = AuthContext.require();
        return notifications.saveSubscriptions(actor.id, projectId, body == null ? Map.of() : body);
    }

    private static boolean truthy(String value) {
        if (value == null) return false;
        String lower = value.toLowerCase(Locale.ROOT);
        return lower.equals("1") || lower.equals("true") || lower.equals("yes");
    }

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    /** Mirrors z.coerce.number().int().min(min).max(max) on a query-string value. */
    private static Integer coerceInt(String raw, List<Map<String, Object>> issues, String path, int min, int max) {
        String s = raw == null ? "" : raw.trim();
        double d;
        if (s.isEmpty()) {
            d = 0d; // Number("") === 0
        } else if (s.matches("0[xX][0-9a-fA-F]+") || s.matches("0[oO][0-7]+") || s.matches("0[bB][01]+")) {
            try {
                d = Long.parseLong(s.substring(2), s.charAt(1) == 'x' || s.charAt(1) == 'X' ? 16
                        : s.charAt(1) == 'o' || s.charAt(1) == 'O' ? 8 : 2);
            } catch (Exception e) {
                d = Double.NaN;
            }
        } else if (s.matches("[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?")) {
            try {
                d = Double.parseDouble(s);
            } catch (Exception e) {
                d = Double.NaN;
            }
        } else {
            d = Double.NaN;
        }

        if (Double.isNaN(d)) {
            issues.add(issue(path, "Invalid input: expected number, received NaN"));
            return null;
        }
        if (Double.isInfinite(d) || d != Math.rint(d)) {
            issues.add(issue(path, "Invalid input: expected int, received number"));
            return null;
        }
        if (d < min) {
            issues.add(issue(path, "Too small: expected number to be >=" + min));
            return null;
        }
        if (d > max) {
            issues.add(issue(path, "Too big: expected number to be <=" + max));
            return null;
        }
        return (int) d;
    }
}
