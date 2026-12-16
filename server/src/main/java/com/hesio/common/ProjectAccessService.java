package com.hesio.common;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.Arrays;
import java.util.List;
import java.util.Map;

/** Project resolution + role based access control (port of modules/collab/access.ts). */
@Service
public class ProjectAccessService {
    public static final List<String> READ_ROLES = List.of("owner", "member", "viewer");
    public static final List<String> WRITE_ROLES = List.of("owner", "member");
    public static final List<String> OWNER_ONLY = List.of("owner");

    private final JdbcTemplate jdbc;

    public ProjectAccessService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Resolve a project by id, falling back to its human-readable project_key (e.g. HES). */
    public Map<String, Object> findProject(String ref) {
        if (ref == null) return null;
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM projects WHERE id = ? OR project_key = ? LIMIT 1", ref, ref);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public Map<String, Object> requireProject(String ref) {
        Map<String, Object> p = findProject(ref);
        if (p == null) throw ApiException.notFound("项目不存在");
        return p;
    }

    public String roleOf(String projectId, String userId) {
        if (userId == null) return null;
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId);
        return rows.isEmpty() ? null : String.valueOf(rows.get(0).get("role"));
    }

    /** Same as {@link #roleOf}; convenience alias for code ported from items/service.ts. */
    public String getProjectRole(String projectId, String userId) {
        return roleOf(projectId, userId);
    }

    /** Enforce that the caller holds one of `roles` (empty/omitted = any read role). */
    public ProjectAccess requireProjectAccess(String ref, String userId, String... roles) {
        Map<String, Object> project = requireProject(ref);
        String role = roleOf(String.valueOf(project.get("id")), userId);
        if (role == null) throw ApiException.forbidden("你不是该项目成员，无权访问");
        List<String> allowed = (roles == null || roles.length == 0) ? READ_ROLES : Arrays.asList(roles);
        if (!allowed.contains(role)) throw ApiException.forbidden("当前项目角色无权执行此操作");
        return new ProjectAccess(project, role);
    }

    public ProjectAccess requireProjectAccess(String ref, AuthUser user, String... roles) {
        return requireProjectAccess(ref, user == null ? null : user.id, roles);
    }

    /** FR-12：归档项目的写入保护。个人通知/订阅开关不属于项目内容，仍可管理。 */
    public static boolean isArchived(Map<String, Object> project) {
        return project != null && "archived".equals(String.valueOf(project.get("status")));
    }

    public static void assertWritable(Map<String, Object> project) {
        if (isArchived(project)) {
            throw ApiException.of(409, "project_archived",
                    "项目已归档，仅支持只读查阅；请由项目负责人先解除归档再修改");
        }
    }

    public void assertProjectWritable(Map<String, Object> project) {
        assertWritable(project);
    }

    public void assertProjectWritable(String projectId) {
        assertWritable(requireProject(projectId));
    }

    /** 与 {@link #requireProjectAccess} 相同，但只允许对未归档项目执行写操作（409 project_archived）。 */
    public ProjectAccess requireWritableProjectAccess(String ref, String userId, String... roles) {
        ProjectAccess granted = requireProjectAccess(ref, userId, roles);
        assertWritable(granted.project());
        return granted;
    }

    public ProjectAccess requireWritableProjectAccess(String ref, AuthUser user, String... roles) {
        return requireWritableProjectAccess(ref, user == null ? null : user.id, roles);
    }

    /** Project ids the user is a member of (used by global search / audit fallbacks). */
    public List<String> listMemberProjectIds(String userId) {
        return jdbc.queryForList("SELECT project_id FROM project_members WHERE user_id = ?", String.class, userId);
    }
}
