package com.hesio.api.search;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ProjectAccessService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Port of modules/search/routes.ts. */
@RestController
@RequestMapping("/api")
public class SearchController {
    private static final String[] READ_ROLES = ProjectAccessService.READ_ROLES.toArray(new String[0]);

    private final SearchService searchService;
    private final ProjectAccessService access;

    public SearchController(SearchService searchService, ProjectAccessService access) {
        this.searchService = searchService;
        this.access = access;
    }

    @GetMapping("/search")
    public Map<String, Object> search(@RequestParam(required = false) String q,
                                      @RequestParam(required = false) String project) {
        AuthUser user = AuthContext.require();

        List<Map<String, Object>> issues = new ArrayList<>();
        if (q == null) {
            issues.add(issue("q", "Invalid input: expected string, received undefined"));
        } else {
            String trimmed = q.strip();
            if (trimmed.isEmpty()) {
                issues.add(issue("q", "搜索关键词不能为空"));
            } else if (trimmed.length() > 100) {
                issues.add(issue("q", "Too big: expected string to have <=100 characters"));
            }
        }
        if (project != null && project.isEmpty()) {
            issues.add(issue("project", "Too small: expected string to have >=1 characters"));
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String projectId = null;
        if (project != null) {
            projectId = String.valueOf(access.requireProjectAccess(project, user.id, READ_ROLES).project().get("id"));
        }
        return searchService.search(q == null ? "" : q.strip(), projectId, user.id);
    }

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }
}
