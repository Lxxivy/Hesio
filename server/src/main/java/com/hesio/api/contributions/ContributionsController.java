package com.hesio.api.contributions;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Port of modules/contributions/routes.ts. */
@RestController
@RequestMapping("/api")
public class ContributionsController {
    private static final List<String> STATUSES = List.of("pending", "confirmed", "disputed");
    private static final String[] READ_ROLES = ProjectAccessService.READ_ROLES.toArray(new String[0]);
    private static final String[] WRITE_ROLES = ProjectAccessService.WRITE_ROLES.toArray(new String[0]);

    private final ContributionsService contributions;
    private final ProjectAccessService access;

    public ContributionsController(ContributionsService contributions, ProjectAccessService access) {
        this.contributions = contributions;
        this.access = access;
    }

    @GetMapping("/contributions")
    public Map<String, Object> list(@RequestParam(required = false) String project,
                                    @RequestParam(required = false) String member,
                                    @RequestParam(required = false) String status) {
        AuthUser actor = AuthContext.require();

        List<Map<String, Object>> issues = new ArrayList<>();
        if (project == null) {
            issues.add(issue("project", "Invalid input: expected string, received undefined"));
        } else if (project.isEmpty()) {
            issues.add(issue("project", "必须指定项目"));
        }
        if (member != null && member.isEmpty()) {
            issues.add(issue("member", "Too small: expected string to have >=1 characters"));
        }
        if (status != null && !STATUSES.contains(status)) {
            issues.add(issue("status", "Invalid option: expected one of \"pending\"|\"confirmed\"|\"disputed\""));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        ProjectAccess granted = access.requireProjectAccess(project, actor.id, READ_ROLES);
        List<Map<String, Object>> items = contributions.listContributions(
                String.valueOf(granted.project().get("id")), member, status);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        return out;
    }

    @PostMapping("/contributions/{contributionId}/confirm")
    public Map<String, Object> confirm(@PathVariable("contributionId") String contributionId,
                                       @RequestBody(required = false) Map<String, Object> body) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = contributions.getContributionRow(contributionId);
        ProjectAccess granted = access.requireWritableProjectAccess(
                String.valueOf(row.get("project_id")), actor.id, READ_ROLES);
        String note = parseDecisionNote(body == null ? Collections.emptyMap() : body);
        return contributions.confirmContribution(actor, row, granted.role(), note);
    }

    @PostMapping("/contributions/{contributionId}/dispute")
    public Map<String, Object> dispute(@PathVariable("contributionId") String contributionId,
                                       @RequestBody(required = false) Map<String, Object> body,
                                       HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = contributions.getContributionRow(contributionId);
        ProjectAccess granted = access.requireWritableProjectAccess(
                String.valueOf(row.get("project_id")), actor.id, READ_ROLES);
        // Legacy passes request.body straight to z.object(...) (no `?? {}` fallback), so a
        // missing/null body fails at the object level rather than at the `note` field.
        if (body == null) {
            boolean absent = request.getContentLengthLong() == 0;
            throw ApiException.validation(List.of(issue("",
                    "Invalid input: expected object, received " + (absent ? "undefined" : "null"))));
        }
        String note = parseDisputeNote(body);
        return contributions.disputeContribution(actor, row, granted.role(), note);
    }

    // ------------------------------------------------------------------ FR-10 贡献证据流程

    /** 成员或负责人提交一条贡献证据（manual）。 */
    @PostMapping("/contributions")
    public ResponseEntity<Map<String, Object>> create(@RequestBody(required = false) Map<String, Object> raw) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> body = bodyOrEmpty(raw);
        ProjectAccess granted = access.requireWritableProjectAccess(requireProjectRef(body), actor.id, WRITE_ROLES);
        body.put("projectId", String.valueOf(granted.project().get("id")));
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(contributions.createContribution(actor, granted.role(), body));
    }

    /** 按项目客观事实（完成事项/验收记录/已批准变更/讨论发言）为成员生成待确认的贡献证据草稿；幂等跳过已引用事实。 */
    @PostMapping("/contributions/generate")
    public Map<String, Object> generate(@RequestBody(required = false) Map<String, Object> raw) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> body = bodyOrEmpty(raw);
        ProjectAccess granted = access.requireWritableProjectAccess(requireProjectRef(body), actor.id, WRITE_ROLES);
        String projectId = String.valueOf(granted.project().get("id"));
        return contributions.generateContribution(actor, granted.role(), projectId, body);
    }

    /** 补充证据或说明（仅负责人或贡献本人；重新进入待确认）。 */
    @PostMapping("/contributions/{contributionId}/supplement")
    public Map<String, Object> supplement(@PathVariable("contributionId") String contributionId,
                                          @RequestBody(required = false) Map<String, Object> raw) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = contributions.getContributionRow(contributionId);
        ProjectAccess granted = access.requireWritableProjectAccess(
                String.valueOf(row.get("project_id")), actor.id, READ_ROLES);
        return contributions.supplementContribution(actor, row, granted.role(), bodyOrEmpty(raw));
    }

    /** 更正证据内容（仅负责人或贡献本人；逐字段记录变化，已确认记录退回待确认）。 */
    @PostMapping("/contributions/{contributionId}/correct")
    public Map<String, Object> correct(@PathVariable("contributionId") String contributionId,
                                       @RequestBody(required = false) Map<String, Object> raw) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = contributions.getContributionRow(contributionId);
        ProjectAccess granted = access.requireWritableProjectAccess(
                String.valueOf(row.get("project_id")), actor.id, READ_ROLES);
        return contributions.correctContribution(actor, row, granted.role(), bodyOrEmpty(raw));
    }

    /** 负责人处理贡献异议：确认贡献（confirmed）或退回补充（pending）。 */
    @PostMapping("/contributions/{contributionId}/resolve")
    public Map<String, Object> resolve(@PathVariable("contributionId") String contributionId,
                                       @RequestBody(required = false) Map<String, Object> raw) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = contributions.getContributionRow(contributionId);
        ProjectAccess granted = access.requireWritableProjectAccess(
                String.valueOf(row.get("project_id")), actor.id, READ_ROLES);
        return contributions.resolveContribution(actor, row, granted.role(), bodyOrEmpty(raw));
    }

    private static Map<String, Object> bodyOrEmpty(Map<String, Object> raw) {
        return raw == null ? new LinkedHashMap<>() : new LinkedHashMap<>(raw);
    }

    private static String requireProjectRef(Map<String, Object> body) {
        Object raw = body.get("projectId");
        if (raw == null) {
            throw ApiException.validation(List.of(issue("projectId", "必须指定项目")));
        }
        if (!(raw instanceof String) || ((String) raw).isBlank()) {
            throw ApiException.validation(List.of(issue("projectId", "项目标识必须为非空字符串")));
        }
        return ((String) raw).trim();
    }

    /** z.object({ note: z.string().trim().max(2000).optional() }) */
    private static String parseDecisionNote(Map<String, Object> body) {
        if (!body.containsKey("note")) return null;
        Object raw = body.get("note");
        if (!(raw instanceof String)) {
            throw ApiException.validation(List.of(issue("note",
                    "Invalid input: expected string, received " + receivedType(raw))));
        }
        String trimmed = ((String) raw).strip();
        if (trimmed.length() > 2000) {
            throw ApiException.validation(List.of(issue("note",
                    "Too big: expected string to have <=2000 characters")));
        }
        return trimmed;
    }

    /** z.object({ note: z.string().trim().min(1, '提出异议时必须填写理由').max(2000) }) */
    private static String parseDisputeNote(Map<String, Object> body) {
        if (!body.containsKey("note")) {
            throw ApiException.validation(List.of(issue("note",
                    "Invalid input: expected string, received undefined")));
        }
        Object raw = body.get("note");
        if (!(raw instanceof String)) {
            throw ApiException.validation(List.of(issue("note",
                    "Invalid input: expected string, received " + receivedType(raw))));
        }
        String trimmed = ((String) raw).strip();
        if (trimmed.isEmpty()) {
            throw ApiException.validation(List.of(issue("note", "提出异议时必须填写理由")));
        }
        if (trimmed.length() > 2000) {
            throw ApiException.validation(List.of(issue("note",
                    "Too big: expected string to have <=2000 characters")));
        }
        return trimmed;
    }

    private static String receivedType(Object v) {
        if (v == null) return "null";
        if (v instanceof String) return "string";
        if (v instanceof Boolean) return "boolean";
        if (v instanceof Number) return "number";
        if (v instanceof Map) return "object";
        if (v instanceof List) return "array";
        return "unknown";
    }

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }
}
