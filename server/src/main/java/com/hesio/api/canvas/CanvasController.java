package com.hesio.api.canvas;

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
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * FR-06 自由画布 API（/api/projects/{projectId}/canvas…）。
 * 读取：项目任意成员（owner/member/viewer）；写入：owner/member；归档项目只读。
 */
@RestController
@RequestMapping("/api")
public class CanvasController {
    private static final String[] READ_ROLES = ProjectAccessService.READ_ROLES.toArray(new String[0]);
    private static final String[] WRITE_ROLES = ProjectAccessService.WRITE_ROLES.toArray(new String[0]);

    private final CanvasService canvas;
    private final ProjectAccessService access;

    public CanvasController(CanvasService canvas, ProjectAccessService access) {
        this.canvas = canvas;
        this.access = access;
    }

    private ProjectAccess writable(String projectId, AuthUser actor) {
        ProjectAccess granted = access.requireProjectAccess(projectId, actor.id, WRITE_ROLES);
        if ("archived".equals(String.valueOf(granted.project().get("status")))) {
            throw ApiException.of(409, "project_archived", "项目已归档，画布只读，不能新增、拖动或删除节点");
        }
        return granted;
    }

    /** GET /api/projects/{projectId}/canvas → { projectId, nodes: CanvasNode[] } */
    @GetMapping("/projects/{projectId}/canvas")
    public Map<String, Object> list(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireProjectAccess(projectId, actor.id, READ_ROLES);
        String pid = String.valueOf(granted.project().get("id"));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("projectId", pid);
        result.put("role", granted.role());
        result.put("archived", "archived".equals(String.valueOf(granted.project().get("status"))));
        result.put("nodes", canvas.listNodes(pid));
        return result;
    }

    /** POST /api/projects/{projectId}/canvas/nodes → 201 CanvasNode（item 放入事项 / note 新建资料卡） */
    @PostMapping("/projects/{projectId}/canvas/nodes")
    public ResponseEntity<Map<String, Object>> create(@PathVariable String projectId,
                                                      @RequestBody(required = false) Map<String, Object> body,
                                                      HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = writable(projectId, actor);
        Map<String, Object> node = canvas.createNode(actor, String.valueOf(granted.project().get("id")), body, Web.ip(req));
        return ResponseEntity.status(201).body(node);
    }

    /** PATCH /api/projects/{projectId}/canvas/layout { positions:[{id,x,y}] } → { ok, updated, received } */
    @PatchMapping("/projects/{projectId}/canvas/layout")
    public Map<String, Object> layout(@PathVariable String projectId,
                                      @RequestBody(required = false) Map<String, Object> body,
                                      HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = writable(projectId, actor);
        return canvas.updateLayout(actor, String.valueOf(granted.project().get("id")), body, Web.ip(req));
    }

    /** PATCH /api/projects/{projectId}/canvas/nodes/{nodeId} 编辑资料卡（事项节点 400 canvas_item_readonly） */
    @PatchMapping("/projects/{projectId}/canvas/nodes/{nodeId}")
    public Map<String, Object> update(@PathVariable String projectId, @PathVariable String nodeId,
                                      @RequestBody(required = false) Map<String, Object> body,
                                      HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = writable(projectId, actor);
        return canvas.updateNode(actor, String.valueOf(granted.project().get("id")), nodeId, body, Web.ip(req));
    }

    /** DELETE /api/projects/{projectId}/canvas/nodes/{nodeId} 移出事项节点 / 删除资料卡 */
    @DeleteMapping("/projects/{projectId}/canvas/nodes/{nodeId}")
    public Map<String, Object> delete(@PathVariable String projectId, @PathVariable String nodeId,
                                      HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = writable(projectId, actor);
        return canvas.deleteNode(actor, String.valueOf(granted.project().get("id")), nodeId, Web.ip(req));
    }
}
