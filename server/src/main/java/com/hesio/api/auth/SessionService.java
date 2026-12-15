package com.hesio.api.auth;

import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Server-side sessions: only a keyed hash of the opaque cookie token is persisted. */
@Service
public class SessionService {
    public static final String COOKIE = "hesio_session";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final HexFormat HEX = HexFormat.of();

    private final JdbcTemplate jdbc;
    private final String secret;
    private final int ttlDays;
    private final boolean cookieSecure;

    public SessionService(JdbcTemplate jdbc,
                          @Value("${hesio.session.secret:}") String secret,
                          @Value("${hesio.session.ttl-days:7}") int ttlDays,
                          @Value("${hesio.session.cookie-secure:false}") boolean cookieSecure) {
        this.jdbc = jdbc;
        this.secret = secret == null ? "" : secret;
        this.ttlDays = ttlDays;
        this.cookieSecure = cookieSecure;
    }

    public String hashToken(String token) {
        try {
            byte[] bytes = token.getBytes(StandardCharsets.UTF_8);
            if (!secret.isEmpty()) {
                Mac mac = Mac.getInstance("HmacSHA256");
                mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
                return HEX.formatHex(mac.doFinal(bytes));
            }
            return HEX.formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** Create a session row and return {token, sessionId, expiresAt}. */
    public Map<String, Object> createSession(String userId, String ip, String userAgent) {
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        String sessionId = Ids.newId("sess");
        Instant now = Instant.now();
        String createdAt = now.truncatedTo(ChronoUnit.MILLIS).toString();
        String expiresAt = now.plus(ttlDays, ChronoUnit.DAYS).truncatedTo(ChronoUnit.MILLIS).toString();

        jdbc.update("DELETE FROM sessions WHERE expires_at <= ?", createdAt);
        jdbc.update(
                "INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                sessionId, userId, hashToken(token), createdAt, expiresAt, createdAt, ip, userAgent);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("token", token);
        out.put("sessionId", sessionId);
        out.put("expiresAt", expiresAt);
        return out;
    }

    /** Resolve a cookie token to the session user; expired sessions are removed. */
    public AuthUser resolve(String token, String ip) {
        if (token == null || token.isEmpty()) return null;
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT s.id AS session_id, s.expires_at AS session_expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
                hashToken(token));
        if (rows.isEmpty()) return null;
        Map<String, Object> row = rows.get(0);
        String expiresAt = String.valueOf(row.get("session_expires_at"));
        if (Instant.parse(expiresAt).isBefore(Instant.now())) {
            jdbc.update("DELETE FROM sessions WHERE id = ?", row.get("session_id"));
            return null;
        }
        return new AuthUser(
                Json.str(row.get("id")), Json.str(row.get("username")), Json.str(row.get("name")),
                Json.str(row.get("short_name")), Json.str(row.get("email")), Json.str(row.get("type")),
                Json.str(row.get("title")), Json.str(row.get("avatar_color")), Json.str(row.get("created_at")),
                Json.str(row.get("session_id")), ip);
    }

    public void deleteByToken(String token) {
        if (token == null || token.isEmpty()) return;
        jdbc.update("DELETE FROM sessions WHERE token_hash = ?", hashToken(token));
    }

    public long maxAgeSeconds() {
        return ttlDays * 24L * 60L * 60L;
    }

    public String cookieHeader(String token) {
        return cookieHeader(token, true);
    }

    /**
     * @param remember true 写入 Max-Age 成为持久 cookie；false 为会话 cookie（关闭浏览器失效）
     */
    public String cookieHeader(String token, boolean remember) {
        return COOKIE + "=" + token + "; Path=/" + (remember ? "; Max-Age=" + maxAgeSeconds() : "")
                + "; HttpOnly; SameSite=Lax"
                + (cookieSecure ? "; Secure" : "");
    }

    public String clearCookieHeader() {
        return COOKIE + "=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax" + (cookieSecure ? "; Secure" : "");
    }
}
