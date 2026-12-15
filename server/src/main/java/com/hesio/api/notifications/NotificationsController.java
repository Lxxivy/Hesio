package com.hesio.api.notifications;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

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

    public NotificationsController(NotificationsService notifications) {
        this.notifications = notifications;
    }

    @GetMapping("/notifications")
    public Map<String, Object> list(@RequestParam(required = false) String unread,
                                    @RequestParam(required = false) String limit) {
        AuthUser actor = AuthContext.require();
        List<Map<String, Object>> issues = new ArrayList<>();
        Integer parsedLimit = null;
        if (limit != null) {
            parsedLimit = coerceInt(limit, issues, "limit", 1, 100);
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        List<Map<String, Object>> items = notifications.listNotifications(actor.id, truthy(unread), parsedLimit);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        out.put("unread", notifications.unreadCount(actor.id));
        return out;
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
