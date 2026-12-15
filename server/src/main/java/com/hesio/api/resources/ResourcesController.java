package com.hesio.api.resources;

import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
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

import java.util.Map;

/**
 * FR-05 资料库 API。
 *  - GET/POST   /api/projects/{projectId}/resources
 *  - GET/PATCH/DELETE /api/resources/{resourceId}
 *  - POST       /api/resources/{resourceId}/links
 *  - DELETE     /api/resource-links/{linkId}
 *  - GET        /api/items/{itemId}/resources
 */
@RestController
@RequestMapping("/api")
public class ResourcesController {
    private final ResourcesService resources;

    public ResourcesController(ResourcesService resources) {
        this.resources = resources;
    }

    @GetMapping("/projects/{projectId}/resources")
    public Map<String, Object> list(@PathVariable String projectId,
                                    @RequestParam(required = false) String q,
                                    @RequestParam(required = false) String kind) {
        AuthUser actor = AuthContext.require();
        return resources.list(projectId, actor, q, kind);
    }

    @PostMapping("/projects/{projectId}/resources")
    public ResponseEntity<Map<String, Object>> create(@PathVariable String projectId,
                                                      @RequestBody(required = false) Map<String, Object> body,
                                                      HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        return ResponseEntity.status(201).body(resources.create(projectId, actor, body, Web.ip(req)));
    }

    @GetMapping("/resources/{resourceId}")
    public Map<String, Object> get(@PathVariable String resourceId) {
        return resources.detail(resourceId, AuthContext.require());
    }

    @PatchMapping("/resources/{resourceId}")
    public Map<String, Object> update(@PathVariable String resourceId,
                                      @RequestBody(required = false) Map<String, Object> body,
                                      HttpServletRequest req) {
        return resources.update(resourceId, AuthContext.require(), body, Web.ip(req));
    }

    @DeleteMapping("/resources/{resourceId}")
    public Map<String, Object> delete(@PathVariable String resourceId, HttpServletRequest req) {
        return resources.delete(resourceId, AuthContext.require(), Web.ip(req));
    }

    @PostMapping("/resources/{resourceId}/links")
    public ResponseEntity<Map<String, Object>> link(@PathVariable String resourceId,
                                                    @RequestBody(required = false) Map<String, Object> body,
                                                    HttpServletRequest req) {
        return ResponseEntity.status(201).body(resources.link(resourceId, AuthContext.require(), body, Web.ip(req)));
    }

    @DeleteMapping("/resource-links/{linkId}")
    public Map<String, Object> unlink(@PathVariable String linkId, HttpServletRequest req) {
        return resources.unlink(linkId, AuthContext.require(), Web.ip(req));
    }

    @GetMapping("/items/{itemId}/resources")
    public Map<String, Object> itemResources(@PathVariable String itemId) {
        return resources.itemResources(itemId, AuthContext.require());
    }
}
