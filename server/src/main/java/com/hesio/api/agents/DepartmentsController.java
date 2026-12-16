package com.hesio.api.agents;

import com.hesio.api.items.ItemsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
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
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * FR-13 / UC-09：部门配置、承接登记、部门内子事项指派及指派撤回。
 *
 * <p>部门读写供全部项目成员查阅（含只读）；部门配置与承接登记仅项目 owner。
 * 指派由部门经理（若其有可认证接入）或项目 owner/member 在系统内代办，服务层继续校验
 * 子事项必须属于承接父事项、执行成员必须任职于本部门且具备 project 授权。</p>
 */
@RestController
@RequestMapping("/api")
public class DepartmentsController {
    private static final String[] READ_ROLES = ProjectAccessService.READ_ROLES.toArray(new String[0]);
    private static final String[] OWNER_ONLY = new String[]{"owner"};

    private final DepartmentsService departments;
    private final ItemsService items;
    private final ProjectAccessService access;

    public DepartmentsController(DepartmentsService departments, ItemsService items, ProjectAccessService access) {
        this.departments = departments;
        this.items = items;
        this.access = access;
    }

    @GetMapping("/projects/{projectId}/departments")
    public Map<String, Object> list(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        access.requireProjectAccess(projectId, actor.id, READ_ROLES);
        return Map.of("items", departments.listDepartments(projectId));
    }

    @PostMapping("/projects/{projectId}/departments")
    public ResponseEntity<Map<String, Object>> create(@PathVariable String projectId,
                                                       @RequestBody(required = false) Map<String, Object> body,
                                                       HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        access.requireWritableProjectAccess(projectId, actor.id, OWNER_ONLY);
        Map<String, Object> input = body == null ? Map.of() : body;
        return ResponseEntity.status(201).body(departments.createDepartment(actor, projectId, input, Web.ip(request)));
    }

    @PatchMapping("/projects/{projectId}/departments/{departmentId}")
    public Map<String, Object> update(@PathVariable String projectId, @PathVariable String departmentId,
                                      @RequestBody(required = false) Map<String, Object> body,
                                      HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        access.requireWritableProjectAccess(projectId, actor.id, OWNER_ONLY);
        Map<String, Object> input = body == null ? Map.of() : body;
        return departments.updateDepartment(actor, projectId, departmentId, input, Web.ip(request));
    }

    @DeleteMapping("/projects/{projectId}/departments/{departmentId}")
    public Map<String, Object> delete(@PathVariable String projectId, @PathVariable String departmentId,
                                      HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        access.requireWritableProjectAccess(projectId, actor.id, OWNER_ONLY);
        return departments.deleteDepartment(actor, projectId, departmentId, Web.ip(request));
    }

    @GetMapping("/projects/{projectId}/department-undertakings")
    public Map<String, Object> listUndertakings(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        access.requireProjectAccess(projectId, actor.id, READ_ROLES);
        return Map.of("items", departments.listUndertakings(projectId));
    }

    @PostMapping("/items/{itemId}/department-undertaking")
    public ResponseEntity<Map<String, Object>> undertake(@PathVariable String itemId,
                                                         @RequestBody(required = false) Map<String, Object> body,
                                                         HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> item = items.getItemRow(itemId);
        if (item == null) throw new ApiException(404, "item_not_found", "事项不存在");
        String projectId = String.valueOf(item.get("project_id"));
        access.requireWritableProjectAccess(projectId, actor.id, OWNER_ONLY);
        Map<String, Object> input = body == null ? Map.of() : body;
        return ResponseEntity.status(201).body(
                departments.createUndertaking(actor, projectId, itemId, input, Web.ip(request)));
    }

    @PostMapping("/department-undertakings/{undertakingId}/assignments")
    public ResponseEntity<Map<String, Object>> assign(@PathVariable String undertakingId,
                                                       @RequestBody(required = false) Map<String, Object> body,
                                                       HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> input = body == null ? Map.of() : body;
        return ResponseEntity.status(201).body(departments.assign(actor, undertakingId, input, Web.ip(request)));
    }

    @PostMapping("/department-assignments/{assignmentId}/revoke")
    public Map<String, Object> revoke(@PathVariable String assignmentId,
                                      @RequestBody(required = false) Map<String, Object> body,
                                      HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> input = body == null ? Map.of() : body;
        return departments.revoke(actor, assignmentId, input, Web.ip(request));
    }
}
