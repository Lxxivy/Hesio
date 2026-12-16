package com.hesio.api.data;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Calendar export: GET /api/projects/{projectId}/calendar.ics?scope=all|open
 * Every project member can read it; unknown projects and non-members are rejected by access service.
 */
@RestController
@RequestMapping("/api")
public class ProjectCalendarController {
    private final ProjectAccessService access;
    private final ProjectDataService data;
    private final ProjectCalendarService calendar;

    public ProjectCalendarController(ProjectAccessService access, ProjectDataService data,
                                     ProjectCalendarService calendar) {
        this.access = access;
        this.data = data;
        this.calendar = calendar;
    }

    @GetMapping("/projects/{projectId}/calendar.ics")
    public ResponseEntity<String> projectCalendar(@PathVariable String projectId,
                                                  @RequestParam(required = false) String scope) {
        AuthUser actor = AuthContext.require();
        ProjectAccess granted = access.requireProjectAccess(projectId, actor,
                ProjectAccessService.READ_ROLES.toArray(new String[0]));
        String rawScope = scope == null || scope.isBlank() ? "all" : scope.trim().toLowerCase(Locale.ROOT);
        if (!"all".equals(rawScope) && !"open".equals(rawScope)) {
            throw ApiException.badRequest("不支持的日历范围：" + scope + "（仅支持 all 或 open）");
        }
        String pid = String.valueOf(granted.project().get("id"));
        String key = data.projectKeyOf(pid).replaceAll("[^A-Za-z0-9_-]", "_");
        if (key.isEmpty()) key = "project";
        String ics = calendar.build(pid, String.valueOf(granted.project().get("name")), rawScope);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"hesio-calendar-" + key + ".ics\"")
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .contentType(new MediaType("text", "calendar", StandardCharsets.UTF_8))
                .body(ics);
    }
}
