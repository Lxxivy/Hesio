package com.hesio.api.data;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import com.hesio.common.Web;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;

/**
 * FR-12 数据可携带接口：
 *   GET  /api/projects/{projectId}/export?format=json|csv   项目成员（owner/member/viewer）
 *   GET  /api/projects/{projectId}/backup                   仅项目 owner（带校验和的完整备份）
 *   GET  /api/projects/{projectId}/backup-package           仅项目 owner（含成果附件本体的 ZIP 备份包）
 *   POST /api/projects/restore                              已登录成员账号；从备份新建项目
 *   POST /api/projects/restore-package                      已登录成员账号；从含附件 ZIP 备份包新建项目
 */
@RestController
@RequestMapping("/api")
public class ProjectDataController {
    private final ProjectAccessService access;
    private final ProjectDataService data;

    public ProjectDataController(ProjectAccessService access, ProjectDataService data) {
        this.access = access;
        this.data = data;
    }

    private static String safeFilePart(String raw) {
        String s = raw == null ? "" : raw.replaceAll("[^A-Za-z0-9_-]", "_");
        return s.isEmpty() ? "project" : s;
    }

    @GetMapping("/projects/{projectId}/export")
    public ResponseEntity<Object> exportProject(@PathVariable String projectId,
                                                @RequestParam(required = false) String format) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireProjectAccess(projectId, actor,
                ProjectAccessService.READ_ROLES.toArray(new String[0]));
        String pid = String.valueOf(granted.project().get("id"));
        String fmt = format == null || format.isBlank() ? "json" : format.trim().toLowerCase(Locale.ROOT);
        String key = safeFilePart(data.projectKeyOf(pid));
        if ("json".equals(fmt)) {
            boolean owner = "owner".equals(granted.role());
            Map<String, Object> body = data.exportBundle(pid, actor, owner);
            return ResponseEntity.ok()
                    .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"hesio-export-" + key + ".json\"")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(body);
        }
        if ("csv".equals(fmt)) {
            String csv = data.exportItemsCsv(pid);
            return ResponseEntity.ok()
                    .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"hesio-items-" + key + ".csv\"")
                    .contentType(new MediaType("text", "csv", StandardCharsets.UTF_8))
                    .body(csv);
        }
        throw ApiException.badRequest("不支持的导出格式：" + format + "（仅支持 json 或 csv）");
    }

    @GetMapping("/projects/{projectId}/backup")
    public ResponseEntity<Object> backupProject(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireProjectAccess(projectId, actor,
                ProjectAccessService.OWNER_ONLY.toArray(new String[0]));
        String pid = String.valueOf(granted.project().get("id"));
        String key = safeFilePart(data.projectKeyOf(pid));
        Map<String, Object> body = data.backupBundle(pid, actor);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"hesio-backup-" + key + ".json\"")
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    @GetMapping("/projects/{projectId}/backup-package")
    public ResponseEntity<byte[]> backupProjectPackage(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireProjectAccess(projectId, actor,
                ProjectAccessService.OWNER_ONLY.toArray(new String[0]));
        String pid = String.valueOf(granted.project().get("id"));
        String key = safeFilePart(data.projectKeyOf(pid));
        byte[] body = data.backupPackage(pid, actor);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"hesio-backup-package-" + key + ".zip\"")
                .contentType(MediaType.parseMediaType("application/zip"))
                .contentLength(body.length)
                .body(body);
    }

    @PostMapping("/projects/restore")
    public ResponseEntity<Object> restoreProject(@RequestBody(required = false) String raw,
                                                 HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        if (actor.isAgent()) throw ApiException.forbidden("AI 协作成员账号不能执行备份恢复");
        Map<String, Object> out = data.restore(actor, raw, Web.ip(request));
        return ResponseEntity.status(201).body(out);
    }

    @PostMapping("/projects/restore-package")
    public ResponseEntity<Object> restoreProjectPackage(@RequestBody(required = false) byte[] raw,
                                                        HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        if (actor.isAgent()) throw ApiException.forbidden("AI 协作成员账号不能执行备份恢复");
        Map<String, Object> out = data.restorePackage(actor, raw, Web.ip(request));
        return ResponseEntity.status(201).body(out);
    }
}
