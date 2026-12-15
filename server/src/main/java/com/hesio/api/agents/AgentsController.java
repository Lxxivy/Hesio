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
import org.springframework.web.bind.annotation.GetMapping;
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

    @PostMapping("/items/{itemId}/delegate")
    public ResponseEntity<Map<String, Object>> delegate(@PathVariable String itemId,
                                                        @RequestBody(required = false) Map<String, Object> body,
                                                        HttpServletRequest request) {
        AuthUser actor = AuthContext.require();

        Map<String, Object> row = items.getItemRow(itemId);
        if (row == null) throw ApiException.notFound("事项不存在");
        String role = items.getProjectRole(String.valueOf(row.get("project_id")), actor.id);
        if (role == null) throw ApiException.forbidden("你不是该项目成员，无权访问");
        if (!ProjectAccessService.WRITE_ROLES.contains(role)) {
            throw ApiException.forbidden("当前项目角色无权执行此操作");
        }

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

    private void requireDelegationActor(String delegationId, AuthUser actor) {
        Map<String, Object> row = agents.getDelegationRow(delegationId);
        if (actor.id.equals(row.get("to_agent_id"))) return;
        access.requireProjectAccess(String.valueOf(row.get("project_id")), actor.id, WRITE_ROLES);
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
