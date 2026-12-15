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
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/auth")
public class AuthController {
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

        String ip = Web.ip(req);
        String userAgent = req.getHeader("User-Agent");
        Map<String, Object> session = sessions.createSession(Json.str(user.get("id")), ip, userAgent);

        audit.record(AuditEntry.of(Json.str(user.get("id")), Json.str(user.get("name")), "login", "登录 " + user.get("username"))
                .target("session", Json.str(session.get("sessionId")), "登录 " + user.get("username"))
                .ip(ip).detail(userAgent));

        HttpHeaders headers = new HttpHeaders();
        headers.add(HttpHeaders.SET_COOKIE, sessions.cookieHeader(Json.str(session.get("token"))));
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

    @GetMapping("/me")
    public Map<String, Object> me() {
        return Maps.of("user", AuthContext.require().toPublic());
    }
}
