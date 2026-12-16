package com.hesio.api.agents;

import com.hesio.api.items.ItemsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import com.hesio.common.Web;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Port of modules/agents/routes.ts. */
@RestController
@RequestMapping("/api")
public class AgentsController {
    private static final String[] READ_ROLES = ProjectAccessService.READ_ROLES.toArray(new String[0]);
    private static final String[] WRITE_ROLES = ProjectAccessService.WRITE_ROLES.toArray(new String[0]);

    private final AgentsService agents;
    private final ItemsService items;
    private final ProjectAccessService access;

    public AgentsController(AgentsService agents, ItemsService items, ProjectAccessService access) {
        this.agents = agents;
        this.items = items;
        this.access = access;
    }

    @GetMapping("/agents")
    public Map<String, Object> listAgents(@RequestParam(required = false) String project) {
        AuthUser actor = AuthContext.require();

        List<Map<String, Object>> issues = new ArrayList<>();
        if (project != null && project.isEmpty()) {
            issues.add(issue("project", "Too small: expected string to have >=1 characters"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        if (project != null) {
            ProjectAccess granted = access.requireProjectAccess(project, actor.id, READ_ROLES);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("items", agents.listAgents(String.valueOf(granted.project().get("id"))));
            return result;
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("items", agents.listAgents(null));
        return result;
    }

    @GetMapping("/projects/{projectId}/delegations")
    public Map<String, Object> listDelegations(@PathVariable String projectId,
                                               @RequestParam(required = false) String itemId) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireProjectAccess(projectId, actor.id, READ_ROLES);

        List<Map<String, Object>> issues = new ArrayList<>();
        if (itemId != null && itemId.isEmpty()) {
            issues.add(issue("itemId", "Too small: expected string to have >=1 characters"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("items", agents.listDelegations(String.valueOf(granted.project().get("id")), itemId));
        return result;
    }

    // ------------------------------------------------------------------ AI 协作成员配置（FR-13）

    /** 可调用工具与访问权限目录（登录即可读取，供前端渲染选项）。 */
    @GetMapping("/agents/catalog")
    public Map<String, Object> catalog() {
        AuthContext.require();
        return agents.catalog();
    }

    /** 项目 AI 协作成员列表（含职责/能力/工具/访问权限/委派统计）；项目成员可读。 */
    @GetMapping("/projects/{projectId}/agents")
    public Map<String, Object> listProjectAgents(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireProjectAccess(projectId, actor.id, READ_ROLES);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("items", agents.listAgentProfiles(String.valueOf(granted.project().get("id"))));
        return result;
    }

    /** 新增 AI 协作成员：仅项目 owner。 */
    @PostMapping("/projects/{projectId}/agents")
    public ResponseEntity<Map<String, Object>> createProjectAgent(@PathVariable String projectId,
                                                                  @RequestBody(required = false) Map<String, Object> body,
                                                                  HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireWritableProjectAccess(projectId, actor.id, "owner");
        Map<String, Object> agent = agents.createAgent(actor, String.valueOf(granted.project().get("id")),
                body == null ? Map.of() : body, Web.ip(request));
        return ResponseEntity.status(201).body(agent);
    }

    /** 编辑 AI 协作成员配置（名称/角色职责/职责说明/能力标签/可调用工具/访问权限）：仅 owner。 */
    @PatchMapping("/projects/{projectId}/agents/{userId}")
    public Map<String, Object> updateProjectAgent(@PathVariable String projectId, @PathVariable String userId,
                                                  @RequestBody(required = false) Map<String, Object> body,
                                                  HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireWritableProjectAccess(projectId, actor.id, "owner");
        return agents.updateAgent(actor, String.valueOf(granted.project().get("id")), userId,
                body == null ? Map.of() : body, Web.ip(request));
    }

    /** 移除 AI 协作成员（存在待接受/已接受的委派时 409）：仅 owner。历史委派与审计保留。 */
    @DeleteMapping("/projects/{projectId}/agents/{userId}")
    public Map<String, Object> removeProjectAgent(@PathVariable String projectId, @PathVariable String userId,
                                                  HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireWritableProjectAccess(projectId, actor.id, "owner");
        return agents.removeAgent(actor, String.valueOf(granted.project().get("id")), userId, Web.ip(request));
    }

    @PostMapping("/items/{itemId}/delegate")
    public ResponseEntity<Map<String, Object>> delegate(@PathVariable String itemId,
                                                        @RequestBody(required = false) Map<String, Object> body,
                                                        HttpServletRequest request) {
        AuthUser actor = AuthContext.require();

        Map<String, Object> row = items.getItemRow(itemId);
        if (row == null) throw ApiException.notFound("事项不存在");
        access.requireWritableProjectAccess(String.valueOf(row.get("project_id")), actor.id,
                ProjectAccessService.WRITE_ROLES.toArray(new String[0]));

        Map<String, Object> input = body == null ? Map.of() : body;
        List<Map<String, Object>> issues = new ArrayList<>();

        Object agentIdRaw = input.get("agentId");
        String agentId = null;
        if (!input.containsKey("agentId")) {
            issues.add(issue("agentId", "Invalid input: expected string, received undefined"));
        } else if (!(agentIdRaw instanceof String)) {
            issues.add(issue("agentId", "Invalid input: expected string, received " + typeName(agentIdRaw)));
        } else {
            agentId = (String) agentIdRaw;
            if (agentId.isEmpty()) issues.add(issue("agentId", "agentId 不能为空"));
        }

        String note = null;
        if (input.containsKey("note")) {
            Object noteRaw = input.get("note");
            if (!(noteRaw instanceof String)) {
                issues.add(issue("note", "Invalid input: expected string, received " + typeName(noteRaw)));
            } else {
                note = (String) noteRaw;
                if (note.length() > 500) {
                    issues.add(issue("note", "Too big: expected string to have <=500 characters"));
                }
            }
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        Map<String, Object> delegation = agents.createDelegation(actor,
                String.valueOf(row.get("project_id")), String.valueOf(row.get("id")), agentId, note,
                Web.ip(request));
        return ResponseEntity.status(201).body(delegation);
    }

    @PostMapping("/agent-delegations/{delegationId}/accept")
    public Map<String, Object> accept(@PathVariable String delegationId, HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        requireDelegationActor(delegationId, actor);
        return agents.acceptDelegation(actor, delegationId, Web.ip(request));
    }

    @PostMapping("/agent-delegations/{delegationId}/complete")
    public Map<String, Object> complete(@PathVariable String delegationId,
                                        @RequestBody(required = false) Map<String, Object> body,
                                        HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        requireDelegationActor(delegationId, actor);

        Map<String, Object> input = body == null ? Map.of() : body;
        List<Map<String, Object>> issues = new ArrayList<>();
        String note = null;
        if (input.containsKey("note")) {
            Object noteRaw = input.get("note");
            if (!(noteRaw instanceof String)) {
                issues.add(issue("note", "Invalid input: expected string, received " + typeName(noteRaw)));
            } else {
                note = (String) noteRaw;
                if (note.length() > 500) {
                    issues.add(issue("note", "Too big: expected string to have <=500 characters"));
                }
            }
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        return agents.completeDelegation(actor, delegationId, note, Web.ip(request));
    }

    /** 退回委派（待接受或已接受）：写入 reason/note 作为退回原因。 */
    @PostMapping("/agent-delegations/{delegationId}/return")
    public Map<String, Object> returnDelegation(@PathVariable String delegationId,
                                                @RequestBody(required = false) Map<String, Object> body,
                                                HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        requireDelegationActor(delegationId, actor);

        Map<String, Object> input = body == null ? Map.of() : body;
        List<Map<String, Object>> issues = new ArrayList<>();
        String reason = null;
        for (String key : new String[]{"reason", "note"}) {
            if (!input.containsKey(key)) continue;
            Object raw = input.get(key);
            if (raw == null) continue;
            if (!(raw instanceof String s)) {
                issues.add(issue(key, "退回原因必须是字符串"));
            } else if (s.length() > 300) {
                issues.add(issue(key, "退回原因不能超过 300 个字符"));
            } else if (reason == null) {
                reason = s;
            }
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        return agents.returnDelegation(actor, delegationId, reason, Web.ip(request));
    }

    private void requireDelegationActor(String delegationId, AuthUser actor) {
        Map<String, Object> row = agents.getDelegationRow(delegationId);
        if (actor.id.equals(row.get("to_agent_id"))) {
            // AI 协作成员不是项目成员；仍须遵守归档冻结，禁止在已归档项目继续执行委派。
            access.assertProjectWritable(String.valueOf(row.get("project_id")));
            return;
        }
        access.requireWritableProjectAccess(String.valueOf(row.get("project_id")), actor.id, WRITE_ROLES);
    }

    private static String typeName(Object v) {
        if (v == null) return "null";
        if (v instanceof String) return "string";
        if (v instanceof Boolean) return "boolean";
        if (v instanceof Number) return "number";
        if (v instanceof Map) return "object";
        if (v instanceof Collection) return "array";
        return "object";
    }

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }
}
