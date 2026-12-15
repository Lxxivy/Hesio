package com.hesio.common;

import java.util.LinkedHashMap;
import java.util.Map;

/** The authenticated user for the current request (public profile + session meta). */
public class AuthUser {
    public final String id;
    public final String username;
    public final String name;
    public final String shortName;
    public final String email;
    public final String type;
    public final String title;
    public final String avatarColor;
    public final String createdAt;
    public final String sessionId;
    public final String ip;

    public AuthUser(String id, String username, String name, String shortName, String email, String type,
                    String title, String avatarColor, String createdAt, String sessionId, String ip) {
        this.id = id;
        this.username = username;
        this.name = name;
        this.shortName = shortName;
        this.email = email;
        this.type = type;
        this.title = title;
        this.avatarColor = avatarColor;
        this.createdAt = createdAt;
        this.sessionId = sessionId;
        this.ip = ip;
    }

    public boolean isAgent() { return "agent".equals(type); }

    public Map<String, Object> toPublic() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("username", username);
        m.put("name", name);
        m.put("shortName", shortName);
        m.put("email", email);
        m.put("type", type);
        m.put("title", title);
        m.put("avatarColor", avatarColor);
        m.put("createdAt", createdAt);
        return m;
    }

    public Map<String, Object> toRef() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("name", name);
        m.put("shortName", shortName);
        return m;
    }
}
