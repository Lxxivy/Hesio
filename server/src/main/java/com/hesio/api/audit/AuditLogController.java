package com.hesio.api.audit;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/** Port of modules/audit/routes.ts. */
@RestController
@RequestMapping("/api")
public class AuditLogController {
    private static final String[] OWNER_ONLY = ProjectAccessService.OWNER_ONLY.toArray(new String[0]);

    private final AuditLogService auditLogs;
    private final ProjectAccessService access;

    public AuditLogController(AuditLogService auditLogs, ProjectAccessService access) {
        this.auditLogs = auditLogs;
        this.access = access;
    }

    @GetMapping("/audit")
    public Map<String, Object> list(@RequestParam(required = false) String project,
                                    @RequestParam(required = false) String actor,
                                    @RequestParam(required = false) String action,
                                    @RequestParam(required = false) String from,
                                    @RequestParam(required = false) String to,
                                    @RequestParam(required = false) String page,
                                    @RequestParam(required = false) String pageSize) {
        AuthUser user = AuthContext.require();

        List<Map<String, Object>> issues = new ArrayList<>();
        if (project != null && project.isEmpty()) {
            issues.add(issue("project", "Too small: expected string to have >=1 characters"));
        }
        if (action != null && !AuditLogService.AUDIT_ACTIONS.contains(action)) {
            issues.add(issue("action", "Invalid option: expected one of "
                    + AuditLogService.AUDIT_ACTIONS.stream().map(a -> "\"" + a + "\"")
                    .collect(Collectors.joining("|"))));
        }
        Integer pageNum = page == null ? Integer.valueOf(1) : coerceInt(page, issues, "page", 1, null);
        Integer pageSizeNum = pageSize == null ? Integer.valueOf(20) : coerceInt(pageSize, issues, "pageSize", 1, 100L);
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        List<String> projectIds;
        if (project != null) {
            ProjectAccess granted = access.requireProjectAccess(project, user.id, OWNER_ONLY);
            projectIds = List.of(String.valueOf(granted.project().get("id")));
        } else {
            projectIds = auditLogs.ownedProjectIds(user.id);
        }

        return auditLogs.listAuditLogs(projectIds, actor, action, from, to, pageNum, pageSizeNum);
    }

    @GetMapping(value = "/audit/export", produces = "text/csv")
    public ResponseEntity<byte[]> export(@RequestParam(required = false) String project,
                                         @RequestParam(required = false) String actor,
                                         @RequestParam(required = false) String action,
                                         @RequestParam(required = false) String from,
                                         @RequestParam(required = false) String to) {
        AuthUser user = AuthContext.require();
        List<Map<String, Object>> issues = new ArrayList<>();
        if (project != null && project.isEmpty()) {
            issues.add(issue("project", "Too small: expected string to have >=1 characters"));
        }
        if (action != null && !AuditLogService.AUDIT_ACTIONS.contains(action)) {
            issues.add(issue("action", "Invalid option: expected one of "
                    + AuditLogService.AUDIT_ACTIONS.stream().map(a -> "\"" + a + "\"")
                    .collect(Collectors.joining("|"))));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        List<String> projectIds;
        if (project != null) {
            ProjectAccess granted = access.requireProjectAccess(project, user.id, OWNER_ONLY);
            projectIds = List.of(String.valueOf(granted.project().get("id")));
        } else {
            projectIds = auditLogs.ownedProjectIds(user.id);
        }
        byte[] csv = auditLogs.exportAuditCsv(projectIds, actor, action, from, to).getBytes(StandardCharsets.UTF_8);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"hesio-audit.csv\"")
                .header("X-Content-Type-Options", "nosniff")
                .contentType(new MediaType("text", "csv", StandardCharsets.UTF_8))
                .body(csv);
    }

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    /** Mirrors z.coerce.number().int().min(min).max(max) on a query-string value. */
    private static Integer coerceInt(String raw, List<Map<String, Object>> issues, String path,
                                     long min, Long max) {
        String s = raw == null ? "" : raw.trim();
        double d;
        if (s.isEmpty()) {
            d = 0d; // Number("") === 0
        } else if (s.matches("0[xX][0-9a-fA-F]+") || s.matches("0[oO][0-7]+") || s.matches("0[bB][01]+")) {
            try {
                int radix = (s.charAt(1) == 'x' || s.charAt(1) == 'X') ? 16
                        : (s.charAt(1) == 'o' || s.charAt(1) == 'O') ? 8 : 2;
                d = Long.parseLong(s.substring(2), radix);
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
        if (Double.isInfinite(d) || d != Math.rint(d) || Math.abs(d) > 9007199254740991d) {
            issues.add(issue(path, "Invalid input: expected int, received number"));
            return null;
        }
        if (d < min) {
            issues.add(issue(path, "Too small: expected number to be >=" + min));
            return null;
        }
        if (max != null && d > max) {
            issues.add(issue(path, "Too big: expected number to be <=" + max));
            return null;
        }
        return (int) Math.min(d, Integer.MAX_VALUE);
    }
}
