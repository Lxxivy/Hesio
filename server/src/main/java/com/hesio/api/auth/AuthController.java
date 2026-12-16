package com.hesio.api.auth;

import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ApiException;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.common.Maps;
import com.hesio.common.Serializers;
import com.hesio.common.Web;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

@RestController
@RequestMapping("/api/auth")
public class AuthController {
    private static final String[] AVATAR_COLORS = {
            "#4F46E5", "#0EA5E9", "#F59E0B", "#10B981", "#EF4444", "#8B5CF6", "#14B8A6", "#EC4899"
    };

    private final JdbcTemplate jdbc;
    private final SessionService sessions;
    private final AuditService audit;
    private final PasswordEncoder encoder = new BCryptPasswordEncoder();

    public AuthController(JdbcTemplate jdbc, SessionService sessions, AuditService audit) {
        this.jdbc = jdbc;
        this.sessions = sessions;
        this.audit = audit;
    }

    @PostMapping("/login")
    public ResponseEntity<Map<String, Object>> login(@RequestBody(required = false) Map<String, Object> body,
                                                     HttpServletRequest req) {
        Object rawUsername = body == null ? null : body.get("username");
        Object rawPassword = body == null ? null : body.get("password");
        List<Map<String, Object>> issues = new ArrayList<>();
        String username = null;
        String password = null;
        if (!(rawUsername instanceof String s) || s.trim().isEmpty()) {
            issues.add(Maps.of("path", "username", "message", "请输入用户名"));
        } else {
            username = s.trim();
            if (username.length() > 120) issues.add(Maps.of("path", "username", "message", "用户名过长"));
        }
        if (!(rawPassword instanceof String p) || p.isEmpty()) {
            issues.add(Maps.of("path", "password", "message", "请输入密码"));
        } else {
            password = p;
            if (password.length() > 200) issues.add(Maps.of("path", "password", "message", "密码过长"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM users WHERE type = 'human' AND (username = ? OR email = ?)", username, username);
        Map<String, Object> user = rows.isEmpty() ? null : rows.get(0);
        String hash = user == null ? null : Json.str(user.get("password_hash"));
        if (user == null || hash == null || !encoder.matches(password, hash)) {
            throw new ApiException(401, "invalid_credentials", "用户名或密码不正确");
        }

        String previousToken = Web.cookie(req, SessionService.COOKIE);
        sessions.deleteByToken(previousToken);

        // remember 缺省为 true（保持原行为）；显式 false 则不写 Max-Age，关闭浏览器即失效
        Object rawRemember = body == null ? null : body.get("remember");
        boolean remember = !(rawRemember instanceof Boolean b) || b;

        String ip = Web.ip(req);
        String userAgent = req.getHeader("User-Agent");
        Map<String, Object> session = sessions.createSession(Json.str(user.get("id")), ip, userAgent);

        audit.record(AuditEntry.of(Json.str(user.get("id")), Json.str(user.get("name")), "login", "登录 " + user.get("username"))
                .target("session", Json.str(session.get("sessionId")), "登录 " + user.get("username"))
                .ip(ip).detail(userAgent));

        HttpHeaders headers = new HttpHeaders();
        headers.add(HttpHeaders.SET_COOKIE, sessions.cookieHeader(Json.str(session.get("token")), remember));
        return new ResponseEntity<>(Maps.of("user", Serializers.toUserPublic(user)), headers, HttpStatus.OK);
    }

    @PostMapping("/logout")
    public ResponseEntity<Void> logout(HttpServletRequest req) {
        AuthUser user = AuthContext.get();
        if (user != null) {
            audit.record(AuditEntry.of(user.id, user.name, "logout", "登出 " + user.username)
                    .target("session", user.sessionId, "登出 " + user.username)
                    .ip(Web.ip(req)));
            sessions.deleteByToken(Web.cookie(req, SessionService.COOKIE));
        }
        HttpHeaders headers = new HttpHeaders();
        headers.add(HttpHeaders.SET_COOKIE, sessions.clearCookieHeader());
        return new ResponseEntity<>(headers, HttpStatus.NO_CONTENT);
    }

    /** 公开注册：创建 human 账号并直接建立会话（注册即登录）。 */
    @PostMapping("/register")
    public ResponseEntity<Map<String, Object>> register(@RequestBody(required = false) Map<String, Object> body,
                                                        HttpServletRequest req) {
        Object rawUsername = body == null ? null : body.get("username");
        Object rawName = body == null ? null : body.get("name");
        Object rawPassword = body == null ? null : body.get("password");
        Object rawEmail = body == null ? null : body.get("email");
        List<Map<String, Object>> issues = new ArrayList<>();
        String username = null;
        String name = null;
        String password = null;
        String email = null;
        if (!(rawUsername instanceof String s) || s.trim().isEmpty()) {
            issues.add(Maps.of("path", "username", "message", "请输入用户名"));
        } else {
            username = s.trim();
            if (!username.matches("[A-Za-z0-9_]{3,32}")) {
                issues.add(Maps.of("path", "username", "message", "用户名需为 3–32 位字母、数字或下划线"));
            }
        }
        if (!(rawName instanceof String n) || n.trim().isEmpty()) {
            issues.add(Maps.of("path", "name", "message", "请输入姓名"));
        } else {
            name = n.trim();
            if (name.length() > 40) issues.add(Maps.of("path", "name", "message", "姓名不能超过 40 个字符"));
        }
        if (!(rawPassword instanceof String p) || p.isEmpty()) {
            issues.add(Maps.of("path", "password", "message", "请输入密码"));
        } else {
            password = p;
            if (password.length() < 6) issues.add(Maps.of("path", "password", "message", "密码至少 6 位"));
            if (password.length() > 100) issues.add(Maps.of("path", "password", "message", "密码过长"));
        }
        if (rawEmail != null && !(rawEmail instanceof String es && es.trim().isEmpty())) {
            if (!(rawEmail instanceof String e2)) {
                issues.add(Maps.of("path", "email", "message", "邮箱格式不正确"));
            } else {
                email = e2.trim();
                if (email.length() > 255 || !email.matches("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")) {
                    issues.add(Maps.of("path", "email", "message", "邮箱格式不正确"));
                }
            }
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        Integer usernameTaken = jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE username = ?", Integer.class, username);
        if (usernameTaken != null && usernameTaken > 0) throw new ApiException(409, "username_taken", "用户名已被使用");
        if (email != null) {
            Integer emailTaken = jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE email = ?", Integer.class, email);
            if (emailTaken != null && emailTaken > 0) throw new ApiException(409, "email_taken", "邮箱已被注册");
        }

        String userId = Ids.newId("u");
        String shortName = name.substring(0, 1).toUpperCase();
        String avatarColor = AVATAR_COLORS[Math.floorMod(name.hashCode(), AVATAR_COLORS.length)];
        String now = Ids.nowIso();
        jdbc.update("INSERT INTO users (id, username, name, short_name, email, password_hash, type, title, avatar_color, created_at, updated_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, 'human', NULL, ?, ?, ?)",
                userId, username, name, shortName, email, encoder.encode(password), avatarColor, now, now);

        String ip = Web.ip(req);
        String userAgent = req.getHeader("User-Agent");
        audit.record(AuditEntry.of(userId, name, "create", "注册账号 " + username)
                .target("user", userId, username).ip(ip));

        Map<String, Object> user = jdbc.queryForMap("SELECT * FROM users WHERE id = ?", userId);
        Map<String, Object> session = sessions.createSession(userId, ip, userAgent);
        audit.record(AuditEntry.of(userId, name, "login", "登录 " + username)
                .target("session", Json.str(session.get("sessionId")), "登录 " + username)
                .ip(ip).detail(userAgent));

        HttpHeaders headers = new HttpHeaders();
        headers.add(HttpHeaders.SET_COOKIE, sessions.cookieHeader(Json.str(session.get("token"))));
        return new ResponseEntity<>(Maps.of("user", Serializers.toUserPublic(user)), headers, HttpStatus.CREATED);
    }

    @GetMapping("/me")
    public Map<String, Object> me() {
        return Maps.of("user", AuthContext.require().toPublic());
    }

    /**
     * 修改当前人类账号自己的显示姓名和邮箱；用户名、账号类型等身份字段不可自助修改。
     * 姓名为空/超长或邮箱格式不正确时整体拒绝；邮箱传 null 或空白串表示清空。
     * 姓名变化时同步 short_name（头像缩写与 @ 提及使用的派生简称），头像颜色保持不变。
     */
    @PatchMapping("/me")
    @Transactional
    public Map<String, Object> updateProfile(@RequestBody(required = false) Map<String, Object> body,
                                             HttpServletRequest req) {
        AuthUser me = AuthContext.require();
        if (!"human".equals(me.type)) throw new ApiException(403, "forbidden", "仅人类账号可修改个人资料");
        List<Map<String, Object>> issues = new ArrayList<>();
        if (body == null || body.isEmpty()) {
            issues.add(Maps.of("path", "profile", "message", "请提供要修改的姓名或邮箱"));
        } else {
            for (String key : body.keySet()) {
                if (!"name".equals(key) && !"email".equals(key)) {
                    issues.add(Maps.of("path", key, "message", "该字段不支持修改，仅可修改姓名和邮箱"));
                }
            }
        }
        boolean touchesName = body != null && body.containsKey("name");
        boolean touchesEmail = body != null && body.containsKey("email");
        String newName = me.name;
        String newEmail = me.email;
        if (touchesName) {
            Object rawName = body.get("name");
            if (!(rawName instanceof String n) || n.trim().isEmpty()) {
                issues.add(Maps.of("path", "name", "message", "请输入姓名"));
            } else if (n.trim().length() > 40) {
                issues.add(Maps.of("path", "name", "message", "姓名不能超过 40 个字符"));
            } else {
                newName = n.trim();
            }
        }
        if (touchesEmail) {
            Object rawEmail = body.get("email");
            if (rawEmail == null) {
                newEmail = null;
            } else if (rawEmail instanceof String es) {
                String trimmed = es.trim();
                if (trimmed.isEmpty()) {
                    newEmail = null;
                } else if (trimmed.length() > 255 || !trimmed.matches("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")) {
                    issues.add(Maps.of("path", "email", "message", "邮箱格式不正确"));
                } else {
                    newEmail = trimmed;
                }
            } else {
                issues.add(Maps.of("path", "email", "message", "邮箱格式不正确"));
            }
        }
        if (issues.isEmpty() && !touchesName && !touchesEmail) {
            issues.add(Maps.of("path", "profile", "message", "请提供要修改的姓名或邮箱"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        if (!touchesName && !touchesEmail) {
            return Maps.of("user", queryProfile(me.id));
        }
        if (newName == null) newName = me.name;
        boolean changed = !Objects.equals(newName, me.name) || !Objects.equals(newEmail, me.email);
        if (!changed) return Maps.of("user", queryProfile(me.id));

        if (newEmail != null) {
            Integer emailTaken = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM users WHERE email = ? AND id <> ?", Integer.class, newEmail, me.id);
            if (emailTaken != null && emailTaken > 0) throw new ApiException(409, "email_taken", "邮箱已被注册");
        }
        String newShortName = newName.substring(0, 1).toUpperCase();
        String now = Ids.nowIso();
        int updated = jdbc.update(
                "UPDATE users SET name = ?, short_name = ?, email = ?, updated_at = ? "
                        + "WHERE id = ? AND type = 'human'", newName, newShortName, newEmail, now, me.id);
        if (updated == 0) throw ApiException.unauthorized();
        Map<String, Object> before = new LinkedHashMap<>();
        before.put("name", me.name);
        before.put("email", me.email);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("name", newName);
        after.put("email", newEmail);
        audit.recordDiff(AuditEntry.of(me.id, newName, "update", "更新个人资料")
                        .target("user", me.id, me.username).ip(Web.ip(req)),
                "更新个人资料", before, after, null);
        return Maps.of("user", queryProfile(me.id));
    }

    private Map<String, Object> queryProfile(String userId) {
        Map<String, Object> row = jdbc.queryForMap("SELECT * FROM users WHERE id = ? AND type = 'human'", userId);
        return Serializers.toUserPublic(row);
    }

    /** 登录设备：只返回当前账号自己的有效会话，绝不返回令牌或令牌哈希。 */
    @GetMapping("/sessions")
    public Map<String, Object> listSessions() {
        AuthUser me = AuthContext.require();
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, created_at, expires_at, ip, user_agent FROM sessions "
                        + "WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, id DESC",
                me.id, Ids.nowIso());
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            String id = Json.str(row.get("id"));
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("id", id);
            out.put("createdAt", Json.str(row.get("created_at")));
            out.put("expiresAt", Json.str(row.get("expires_at")));
            out.put("ip", Json.str(row.get("ip")));
            out.put("userAgent", Json.str(row.get("user_agent")));
            out.put("current", id != null && id.equals(me.sessionId));
            items.add(out);
        }
        return Maps.of("items", items);
    }

    /**
     * 修改当前账号密码：校验现有密码与新密码规则，成功后保留当前会话并撤销其他会话。
     * 密码只以 BCrypt 哈希落库，审计中仅记录撤销数量，不记录密码或哈希。
     */
    @PostMapping("/password")
    @Transactional
    public Map<String, Object> changePassword(@RequestBody(required = false) Map<String, Object> body,
                                              HttpServletRequest req) {
        AuthUser me = AuthContext.require();
        Object rawCurrent = body == null ? null : body.get("currentPassword");
        Object rawNew = body == null ? null : body.get("newPassword");
        List<Map<String, Object>> issues = new ArrayList<>();
        String currentPassword = null;
        String newPassword = null;
        if (!(rawCurrent instanceof String c) || c.isEmpty()) {
            issues.add(Maps.of("path", "currentPassword", "message", "请输入当前密码"));
        } else {
            currentPassword = c;
            if (currentPassword.length() > 100) issues.add(Maps.of("path", "currentPassword", "message", "当前密码过长"));
        }
        if (!(rawNew instanceof String n) || n.isEmpty()) {
            issues.add(Maps.of("path", "newPassword", "message", "请输入新密码"));
        } else {
            newPassword = n;
            if (newPassword.length() < 6) issues.add(Maps.of("path", "newPassword", "message", "新密码至少 6 位"));
            if (newPassword.length() > 100) issues.add(Maps.of("path", "newPassword", "message", "新密码过长"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT password_hash FROM users WHERE id = ? AND type = 'human'", me.id);
        String hash = rows.isEmpty() ? null : Json.str(rows.get(0).get("password_hash"));
        if (hash == null || !encoder.matches(currentPassword, hash)) {
            throw new ApiException(400, "invalid_current_password", "当前密码不正确");
        }
        if (currentPassword.equals(newPassword)) {
            throw new ApiException(400, "password_unchanged", "新密码不能与当前密码相同");
        }

        int revoked = jdbc.update("DELETE FROM sessions WHERE user_id = ? AND id <> ?", me.id, me.sessionId);
        jdbc.update("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
                encoder.encode(newPassword), Ids.nowIso(), me.id);
        audit.record(AuditEntry.of(me.id, me.name, "update", "修改登录密码")
                .target("user", me.id, me.username)
                .ip(Web.ip(req))
                .detail("修改登录密码，撤销其他设备会话 " + revoked + " 个"));
        return Maps.of("ok", true, "revokedOtherSessions", revoked);
    }

    /** 仅允许退出自己的其他登录设备；当前会话请通过 /auth/logout 退出。 */
    @DeleteMapping("/sessions/{sessionId}")
    @Transactional
    public ResponseEntity<Void> revokeSession(@PathVariable String sessionId, HttpServletRequest req) {
        AuthUser me = AuthContext.require();
        if (sessionId != null && sessionId.equals(me.sessionId)) {
            throw new ApiException(409, "current_session", "不能在此处退出当前设备，请使用「退出登录」");
        }
        int deleted = jdbc.update("DELETE FROM sessions WHERE id = ? AND user_id = ? AND expires_at > ?",
                sessionId, me.id, Ids.nowIso());
        if (deleted == 0) throw new ApiException(404, "session_not_found", "登录设备不存在或已失效");
        audit.record(AuditEntry.of(me.id, me.name, "delete", "退出登录设备")
                .target("session", sessionId, "登录会话")
                .ip(Web.ip(req))
                .detail("主动撤销其他登录设备的会话"));
        return ResponseEntity.noContent().build();
    }
}
