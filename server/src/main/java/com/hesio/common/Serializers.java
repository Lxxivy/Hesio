package com.hesio.common;

import java.util.LinkedHashMap;
import java.util.Map;

/** Row -> API DTO conversions shared by all modules. */
public final class Serializers {
    private Serializers() {}

    public static Map<String, Object> toUserRef(Map<String, Object> row) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("name", row.get("name"));
        m.put("shortName", row.get("short_name"));
        return m;
    }

    public static Map<String, Object> toUserPublic(Map<String, Object> row) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("username", row.get("username"));
        m.put("name", row.get("name"));
        m.put("shortName", row.get("short_name"));
        m.put("email", row.get("email"));
        m.put("type", "agent".equals(row.get("type")) ? "agent" : "human");
        m.put("title", row.get("title"));
        m.put("avatarColor", row.get("avatar_color"));
        m.put("createdAt", row.get("created_at"));
        return m;
    }

    public static Map<String, Object> toStage(Map<String, Object> row) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("key", row.get("stage_key"));
        m.put("name", row.get("name"));
        m.put("order", row.get("sort_order"));
        m.put("startDate", row.get("start_date"));
        m.put("endDate", row.get("end_date"));
        return m;
    }
}
