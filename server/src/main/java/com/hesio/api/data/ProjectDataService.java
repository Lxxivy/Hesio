package com.hesio.api.data;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.hesio.api.items.DeliverableStorage;
import com.hesio.api.projects.ProjectsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.dao.DataAccessException;
import org.springframework.core.io.Resource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * FR-12 项目数据可携带：导出（JSON/CSV）、 owner 备份（带校验和）与备份恢复。
 *
 * 安全边界：
 *  - 导出仅包含项目范围内的业务记录，不含会话/密码/AI 密钥/钱包；审计记录只随 owner 导出。
 *  - 备份仅项目 owner 可下载；恢复只接受本系统生成的 hesio.backup.v1 且校验和一致的文件。
 *  - 恢复永远新建一个归调用者所有的项目（不覆盖任何已有项目），所有主键重新生成；
 *    原成员/负责人按用户名映射到现有账号，无法映射的成员跳过并在结果中报告。
 */
@Service
public class ProjectDataService {
    public static final String EXPORT_FORMAT = "hesio.export.v1";
    public static final String BACKUP_FORMAT = "hesio.backup.v1";
    public static final String PACKAGE_FORMAT = "hesio.backup.package.v1";
    public static final int BACKUP_VERSION = 1;
    public static final int PACKAGE_VERSION = 1;

    /** 含附件备份包的边界：清单保持 JSON 可读，附件仍遵守单文件 20 MiB 的原上传上限。 */
    public static final long PACKAGE_MAX_ATTACHMENT_BYTES = DeliverableStorage.MAX_BYTES;
    public static final long PACKAGE_MAX_ATTACHMENTS_BYTES = 64L * 1024L * 1024L;
    public static final long PACKAGE_MAX_MANIFEST_BYTES = 32L * 1024L * 1024L;
    public static final long PACKAGE_MAX_ZIP_BYTES = 96L * 1024L * 1024L;
    private static final String PACKAGE_MANIFEST_NAME = "backup.json";
    private static final String PACKAGE_ATTACHMENT_PREFIX = "attachments/";

    private static final Set<String> ITEM_TYPES = Set.of("task", "milestone", "decision", "issue");
    private static final Set<String> ITEM_STATUSES = Set.of("draft", "todo", "doing", "review", "done", "cancelled");
    private static final Set<String> MEMBER_ROLES = Set.of("owner", "member", "viewer");
    private static final Set<String> RESOURCE_KINDS = Set.of("doc", "decision", "outcome");
    private static final Set<String> DELEGATION_ACTIONS = Set.of("delegated", "accepted", "completed", "returned");
    private static final Set<String> DELEGATION_STATUSES = Set.of("pending", "accepted", "completed", "returned", "cancelled");

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final ProjectsService projects;
    private final DeliverableStorage deliverableStorage;

    public ProjectDataService(JdbcTemplate jdbc, AuditService audit, ProjectsService projects,
                              DeliverableStorage deliverableStorage) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.projects = projects;
        this.deliverableStorage = deliverableStorage;
    }

    // ------------------------------------------------------------------ export

    public String projectKeyOf(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT project_key FROM projects WHERE id = ?", projectId);
        return rows.isEmpty() ? "project" : String.valueOf(rows.get(0).get("project_key"));
    }

    public Map<String, Object> exportBundle(String projectId, AuthUser actor, boolean includeAudit) {
        Map<String, Object> data = collectData(projectId, includeAudit);
        Map<String, Object> project = castMap(data.get("project"));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("format", EXPORT_FORMAT);
        out.put("exportedAt", Ids.nowIso());
        out.put("exportedBy", briefUser(actor));
        out.put("scope", includeAudit ? "owner" : "read");
        out.put("project", projectHeader(project));
        out.put("summary", summaryOf(data));
        out.put("data", data);
        return out;
    }

    public Map<String, Object> backupBundle(String projectId, AuthUser actor) {
        Map<String, Object> data = collectData(projectId, true);
        Map<String, Object> project = castMap(data.get("project"));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("format", BACKUP_FORMAT);
        out.put("version", BACKUP_VERSION);
        out.put("exportedAt", Ids.nowIso());
        out.put("exportedBy", briefUser(actor));
        out.put("project", projectHeader(project));
        out.put("summary", summaryOf(data));
        out.put("checksum", checksum(data));
        out.put("data", data);
        return out;
    }

    /**
     * 生成含成果附件本体的 ZIP 备份包。清单是带 SHA-256 校验和的 {@value #PACKAGE_FORMAT}，
     * 二进制只以交付物来源 ID 命名，不包含数据库中的随机存储键；恢复时为文件重新生成随机键。
     * 旧 JSON 备份保持原样，仍是不含附件本体的数据快照。
     */
    @Transactional(readOnly = true)
    public byte[] backupPackage(String projectId, AuthUser actor) {
        Map<String, Object> data = collectData(projectId, true);
        List<Map<String, Object>> attachments = collectDeliverableFiles(projectId);
        data.put("deliverableFiles", attachments);
        Map<String, Object> project = castMap(data.get("project"));
        LinkedHashMap<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("format", PACKAGE_FORMAT);
        manifest.put("version", PACKAGE_VERSION);
        manifest.put("exportedAt", Ids.nowIso());
        manifest.put("exportedBy", briefUser(actor));
        manifest.put("project", projectHeader(project));
        manifest.put("summary", summaryOf(data));
        manifest.put("checksum", checksum(data));
        manifest.put("data", data);
        String manifestText = Json.write(manifest);
        if (manifestText.getBytes(StandardCharsets.UTF_8).length > PACKAGE_MAX_MANIFEST_BYTES) {
            throw packageTooLarge("项目数据清单超过 32 MB，无法生成含附件的备份包");
        }
        Map<String, String> storageKeys = new HashMap<>();
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT f.deliverable_id, f.storage_key FROM item_deliverable_files f "
                        + "JOIN item_deliverables d ON d.id = f.deliverable_id JOIN items i ON i.id = d.item_id "
                        + "WHERE i.project_id = ? ORDER BY i.position ASC, i.code ASC, d.created_at ASC", projectId)) {
            storageKeys.put(str(r.get("deliverable_id")), str(r.get("storage_key")));
        }
        long total = 0;
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(bytes, StandardCharsets.UTF_8)) {
            zip.putNextEntry(new ZipEntry(PACKAGE_MANIFEST_NAME));
            zip.write(manifestText.getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
            for (Map<String, Object> row : attachments) {
                String oldId = str(row.get("deliverable_id"));
                String storageKey = storageKeys.get(oldId);
                Resource resource;
                try {
                    resource = deliverableStorage.load(storageKey);
                } catch (IOException e) {
                    throw ApiException.of(409, "deliverable_file_unavailable",
                            "交付物附件文件缺失，无法生成包含附件的备份包：" + oldId);
                }
                long declaredSize = longVal(row.get("file_size"), -1);
                long availableSize;
                try {
                    availableSize = resource.contentLength();
                } catch (IOException e) {
                    availableSize = -1;
                }
                if (availableSize < 0 || availableSize != declaredSize || declaredSize < 0
                        || declaredSize > PACKAGE_MAX_ATTACHMENT_BYTES) {
                    throw ApiException.of(409, "deliverable_file_corrupt",
                            "交付物附件文件与清单不一致，无法生成包含附件的备份包：" + oldId);
                }
                total += declaredSize;
                if (total > PACKAGE_MAX_ATTACHMENTS_BYTES) {
                    throw packageTooLarge("含附件备份包中的附件合计超过 64 MB，暂不支持生成");
                }
                zip.putNextEntry(new ZipEntry(PACKAGE_ATTACHMENT_PREFIX + oldId + ".bin"));
                MessageDigest digest;
                try {
                    digest = MessageDigest.getInstance("SHA-256");
                } catch (Exception e) {
                    throw new IllegalStateException("SHA-256 不可用", e);
                }
                long actualSize = 0;
                try (InputStream in = new DigestInputStream(resource.getInputStream(), digest)) {
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        actualSize += read;
                        zip.write(buffer, 0, read);
                    }
                }
                zip.closeEntry();
                String actualSha = HexFormat.of().formatHex(digest.digest());
                if (actualSize != declaredSize || !actualSha.equalsIgnoreCase(str(row.get("sha256")))) {
                    throw ApiException.of(409, "deliverable_file_corrupt",
                            "交付物附件文件与清单不一致，无法生成包含附件的备份包：" + oldId);
                }
            }
        } catch (IOException e) {
            throw new IllegalStateException("生成含附件备份包失败", e);
        }
        return bytes.toByteArray();
    }

    /** 仅导出事项明细的扁平 CSV（UTF-8 BOM 便于表格软件识别中文）。 */
    public String exportItemsCsv(String projectId) {
        List<Map<String, Object>> items = jdbc.queryForList(
                "SELECT i.*, o.name AS owner_name, s.name AS stage_name, par.code AS parent_code FROM items i "
                        + "LEFT JOIN users o ON o.id = i.owner_id LEFT JOIN stages s ON s.id = i.stage_id "
                        + "LEFT JOIN items par ON par.id = i.parent_id "
                        + "WHERE i.project_id = ? ORDER BY i.position ASC, i.code ASC", projectId);
        Map<String, String> accept = new HashMap<>();
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT a.item_id, SUM(CASE WHEN a.done = 1 THEN 1 ELSE 0 END) AS done_count, COUNT(*) AS total_count "
                        + "FROM item_acceptance a JOIN items i ON i.id = a.item_id WHERE i.project_id = ? GROUP BY a.item_id",
                projectId)) {
            accept.put(String.valueOf(r.get("item_id")), num(r.get("done_count")) + "/" + num(r.get("total_count")));
        }
        Map<String, List<String>> deps = new HashMap<>();
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT d.item_id, dep.code AS dep_code FROM item_dependencies d "
                        + "JOIN items dep ON dep.id = d.depends_on_item_id JOIN items i ON i.id = d.item_id "
                        + "WHERE i.project_id = ? ORDER BY d.item_id, dep.code", projectId)) {
            deps.computeIfAbsent(String.valueOf(r.get("item_id")), k -> new ArrayList<>())
                    .add(String.valueOf(r.get("dep_code")));
        }
        StringBuilder sb = new StringBuilder("\uFEFF");
        sb.append(String.join(",", List.of("编号", "标题", "类型", "状态", "阶段", "负责人", "验收完成/总数",
                "依赖", "截止日期", "是否阻塞", "阻塞原因", "创建时间", "更新时间", "上级事项"))).append("\r\n");
        for (Map<String, Object> it : items) {
            String id = str(it.get("id"));
            Object[] cells = {
                    it.get("code"), it.get("title"), it.get("type"), it.get("status"), it.get("stage_name"),
                    it.get("owner_name"), accept.getOrDefault(id, "0/0"),
                    deps.containsKey(id) ? String.join("; ", deps.get(id)) : "",
                    it.get("due_date"), flag(it.get("blocked")) == 1 ? "是" : "否", it.get("block_reason"),
                    it.get("created_at"), it.get("updated_at"),
                    it.get("parent_code") == null ? "" : it.get("parent_code"),
            };
            StringBuilder line = new StringBuilder();
            for (int i = 0; i < cells.length; i++) {
                if (i > 0) line.append(',');
                line.append(csvCell(cells[i]));
            }
            sb.append(line).append("\r\n");
        }
        return sb.toString();
    }

    // ------------------------------------------------------------------ restore

    @Transactional
    public Map<String, Object> restore(AuthUser actor, String raw, String ip) {
        if (raw == null || raw.isBlank()) throw invalidBackup("备份文件为空，请选择有效的 Hesio 备份 JSON 文件");
        JsonNode root;
        try {
            root = Json.M.readTree(raw);
        } catch (Exception e) {
            throw invalidBackup("备份文件不是有效的 JSON");
        }
        if (root == null || !root.isObject()) throw invalidBackup("备份文件格式不正确");
        String format = root.path("format").asText("");
        if (!BACKUP_FORMAT.equals(format)) {
            throw invalidBackup("不支持的备份格式：仅接受 Hesio 生成的 " + BACKUP_FORMAT + " 备份文件");
        }
        if (root.path("version").asInt(0) != BACKUP_VERSION) throw invalidBackup("不支持的备份版本");
        JsonNode dataNode = root.get("data");
        if (dataNode == null || !dataNode.isObject()) throw invalidBackup("备份文件缺少 data 数据");
        String given = root.path("checksum").asText("");
        String actual = checksumNode(dataNode);
        if (given.isEmpty() || !MessageDigest.isEqual(given.getBytes(StandardCharsets.UTF_8), actual.getBytes(StandardCharsets.UTF_8))) {
            throw invalidBackup("备份校验失败：文件可能已被修改或损坏");
        }
        Map<String, Object> source;
        try {
            source = Json.M.convertValue(dataNode, new TypeReference<LinkedHashMap<String, Object>>() {});
        } catch (Exception e) {
            throw invalidBackup("备份数据结构无法解析");
        }
        try {
            return restoreVerified(actor, root, source, actual, ip, null);
        } catch (DataAccessException e) {
            Throwable cause = e.getMostSpecificCause() != null ? e.getMostSpecificCause() : e;
            String msg = cause.getMessage() == null ? "数据约束冲突" : cause.getMessage().split("\n")[0];
            throw invalidBackup("备份数据无法恢复：" + msg);
        }
    }

    /**
     * 从含成果附件本体的 ZIP 备份包恢复。只接受本服务生成的包装格式和校验和；zip 内只允许
     * 根清单 backup.json 与 attachments/{旧交付物ID}.bin，不接受目录、未知条目或重复条目。
     * 恢复始终新建项目和全新文件；任一步失败会回滚数据库并清理本次已写入的随机命名文件。
     */
    @Transactional
    public Map<String, Object> restorePackage(AuthUser actor, byte[] raw, String ip) {
        if (raw == null || raw.length == 0) throw invalidBackup("备份包为空，请选择有效的 Hesio 含附件备份 ZIP 文件");
        if (raw.length > PACKAGE_MAX_ZIP_BYTES) throw packageTooLarge("含附件备份包超过 96 MB，无法恢复");
        JsonNode root;
        byte[] manifestBytes = null;
        Map<String, byte[]> attachments = new LinkedHashMap<>();
        long totalAttachmentBytes = 0;
        try (ZipInputStream zin = new ZipInputStream(new ByteArrayInputStream(raw), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zin.getNextEntry()) != null) {
                String name = entry.getName();
                if (entry.isDirectory()) throw invalidBackup("备份包格式不正确：不允许目录条目");
                if (PACKAGE_MANIFEST_NAME.equals(name)) {
                    if (manifestBytes != null) throw invalidBackup("备份包包含重复的 backup.json 清单");
                    manifestBytes = readPackageEntry(zin, PACKAGE_MAX_MANIFEST_BYTES,
                            "备份包内的项目数据清单超过 32 MB，无法恢复");
                } else if (name.startsWith(PACKAGE_ATTACHMENT_PREFIX) && name.endsWith(".bin")) {
                    String oldId = name.substring(PACKAGE_ATTACHMENT_PREFIX.length(), name.length() - 4);
                    if (!oldId.matches("[A-Za-z0-9_-]{1,80}")) {
                        throw invalidBackup("备份包包含不安全的附件文件名");
                    }
                    if (attachments.containsKey(oldId)) throw invalidBackup("备份包包含重复的附件：" + oldId);
                    byte[] payload = readPackageEntry(zin, PACKAGE_MAX_ATTACHMENT_BYTES,
                            "备份包中的单个附件超过 20 MB 上限");
                    totalAttachmentBytes += payload.length;
                    if (totalAttachmentBytes > PACKAGE_MAX_ATTACHMENTS_BYTES) {
                        throw packageTooLarge("含附件备份包中的附件合计超过 64 MB，无法恢复");
                    }
                    attachments.put(oldId, payload);
                } else {
                    throw invalidBackup("备份包包含未知条目：" + slice(name, 120));
                }
            }
        } catch (ApiException e) {
            throw e;
        } catch (IOException e) {
            throw invalidBackup("备份包不是有效的 ZIP 文件");
        }
        if (manifestBytes == null) throw invalidBackup("备份包缺少 backup.json 数据清单");
        try {
            root = Json.M.readTree(new String(manifestBytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw invalidBackup("备份包内的数据清单不是有效的 JSON");
        }
        if (root == null || !root.isObject()) throw invalidBackup("备份包内的数据清单格式不正确");
        String format = root.path("format").asText("");
        if (!PACKAGE_FORMAT.equals(format)) {
            throw invalidBackup("不支持的备份包格式：仅接受 Hesio 生成的 " + PACKAGE_FORMAT + " 文件");
        }
        if (root.path("version").asInt(0) != PACKAGE_VERSION) throw invalidBackup("不支持的备份包版本");
        JsonNode dataNode = root.get("data");
        if (dataNode == null || !dataNode.isObject()) throw invalidBackup("备份包缺少 data 数据");
        String actual = checksumNode(dataNode);
        String given = root.path("checksum").asText("");
        if (given.isEmpty() || !MessageDigest.isEqual(given.getBytes(StandardCharsets.UTF_8), actual.getBytes(StandardCharsets.UTF_8))) {
            throw invalidBackup("备份包校验失败：数据清单可能已被修改或损坏");
        }
        Map<String, Object> source;
        try {
            source = Json.M.convertValue(dataNode, new TypeReference<LinkedHashMap<String, Object>>() {});
        } catch (Exception e) {
            throw invalidBackup("备份包数据结构无法解析");
        }
        if (!(source.get("deliverableFiles") instanceof List<?>)) {
            throw invalidBackup("备份包清单缺少交付物附件元数据");
        }
        try {
            return restoreVerified(actor, root, source, actual, ip, attachments);
        } catch (DataAccessException e) {
            Throwable cause = e.getMostSpecificCause() != null ? e.getMostSpecificCause() : e;
            String msg = cause.getMessage() == null ? "数据约束冲突" : cause.getMessage().split("\n")[0];
            throw invalidBackup("备份包无法恢复：" + msg);
        }
    }

    private static byte[] readPackageEntry(ZipInputStream zin, long maxBytes, String tooLargeMessage) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        long total = 0;
        int read;
        while ((read = zin.read(buffer)) != -1) {
            total += read;
            if (total > maxBytes) throw packageTooLarge(tooLargeMessage);
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private Map<String, Object> restoreVerified(AuthUser actor, JsonNode root, Map<String, Object> data,
                                                 String checksum, String ip, Map<String, byte[]> attachments) {
        Map<String, Object> srcProject = mapOf(data, "project");
        if (srcProject.isEmpty()) throw invalidBackup("备份文件缺少项目信息");
        String now = Ids.nowIso();
        String sourceKey = cleanKey(str(srcProject.get("project_key")));
        String newKey = uniqueProjectKey(sourceKey);
        String newId = uniqueProjectId(newKey);
        String sourceName = str(srcProject.get("name"));
        String name = sourceName == null || sourceName.isBlank() ? "恢复的项目" : sourceName;
        String createdAt = nowOr(srcProject.get("created_at"), now);

        jdbc.update("INSERT INTO projects (id, project_key, name, goal, description, color, status, owner_id, "
                        + "current_stage, start_date, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, NULL, ?, ?, ?, ?)",
                newId, newKey, name, str(srcProject.get("goal")), str(srcProject.get("description")),
                str(srcProject.get("color")), actor.id, str(srcProject.get("start_date")), str(srcProject.get("due_date")),
                createdAt, now);

        // ----- target user directory + source snapshot (username based portability)
        Map<String, String> targetIdByUsername = new HashMap<>();
        Map<String, String> targetUsernameById = new HashMap<>();
        for (Map<String, Object> u : jdbc.queryForList("SELECT id, username FROM users")) {
            targetIdByUsername.put(str(u.get("username")), str(u.get("id")));
            targetUsernameById.put(str(u.get("id")), str(u.get("username")));
        }
        Map<String, Map<String, Object>> snapshot = new HashMap<>();
        for (Map<String, Object> u : rowsOf(data, "users")) {
            if (u.get("id") != null) snapshot.put(str(u.get("id")), u);
        }

        // ----- stages
        Map<String, String> stageMap = new LinkedHashMap<>();
        Set<String> usedStageKeys = new HashSet<>();
        int stageIdx = 0;
        for (Map<String, Object> st : rowsOf(data, "stages")) {
            String key = str(st.get("stage_key"));
            if (key == null || key.isBlank() || usedStageKeys.contains(key)) key = "stage-" + (stageIdx + 1);
            while (usedStageKeys.contains(key)) key = key + "-" + (stageIdx + 1);
            usedStageKeys.add(key);
            String stageId = newId + ":" + key;
            stageMap.put(str(st.get("id")), stageId);
            jdbc.update("INSERT INTO stages (id, project_id, stage_key, name, sort_order, start_date, end_date) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    stageId, newId, key, nowOr(st.get("name"), "阶段 " + (stageIdx + 1)),
                    intVal(st.get("sort_order"), stageIdx), str(st.get("start_date")), str(st.get("end_date")));
            stageIdx++;
        }
        String oldCurrent = str(srcProject.get("current_stage"));
        if (oldCurrent != null && stageMap.containsKey(oldCurrent)) {
            jdbc.update("UPDATE projects SET current_stage = ? WHERE id = ?", stageMap.get(oldCurrent), newId);
        }

        // ----- members: caller becomes owner; original owner (if different & resolvable) is kept as member
        Set<String> restoredUsers = new LinkedHashSet<>();
        jdbc.update("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)",
                newId, actor.id, now);
        restoredUsers.add(actor.id);
        List<Map<String, Object>> skippedMembers = new ArrayList<>();
        for (Map<String, Object> m : rowsOf(data, "members")) {
            String sourceUserId = str(m.get("user_id"));
            String targetUserId = mapUser(sourceUserId, snapshot, targetIdByUsername, targetUsernameById);
            if (targetUserId == null || restoredUsers.contains(targetUserId)) {
                if (targetUserId == null) {
                    LinkedHashMap<String, Object> skipped = new LinkedHashMap<>();
                    skipped.put("userId", sourceUserId);
                    skipped.put("username", str(m.get("username")));
                    skipped.put("role", str(m.get("role")));
                    skippedMembers.add(skipped);
                }
                continue;
            }
            String role = str(m.get("role"));
            if ("owner".equals(role) || !MEMBER_ROLES.contains(role)) role = "member";
            jdbc.update("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
                    newId, targetUserId, role, nowOr(m.get("joined_at"), now));
            restoredUsers.add(targetUserId);
        }

        // ----- AI project agents (profiles only; AI settings / credentials are intentionally not part of backups)
        List<String> skippedAgents = new ArrayList<>();
        Set<String> restoredAgents = new HashSet<>();
        for (Map<String, Object> a : rowsOf(data, "projectAgents")) {
            String targetUserId = mapUser(str(a.get("user_id")), snapshot, targetIdByUsername, targetUsernameById);
            if (targetUserId == null || !restoredUsers.contains(targetUserId) || !restoredAgents.add(targetUserId)) {
                if (targetUserId == null) skippedAgents.add(str(a.get("user_id")));
                continue;
            }
            String createdBy = mapUser(str(a.get("created_by")), snapshot, targetIdByUsername, targetUsernameById);
            if (createdBy == null) createdBy = actor.id;
            String scope = str(a.get("access_scope"));
            if (!Set.of("project", "analysis", "readonly").contains(scope)) scope = "project";
            jdbc.update("INSERT INTO project_agents (project_id, user_id, role_title, responsibilities, capabilities, tools, "
                            + "access_scope, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    newId, targetUserId, nowOr(a.get("role_title"), "AI 协作成员"), str(a.get("responsibilities")),
                    str(a.get("capabilities")), str(a.get("tools")), scope, createdBy,
                    nowOr(a.get("created_at"), now), nowOr(a.get("updated_at"), now));
        }

        // ----- items with regenerated ids + codes (prefix follows the restored project's key)
        Map<String, String> itemMap = new LinkedHashMap<>();
        Map<String, String> originalParentByNewId = new LinkedHashMap<>();
        String prefix = newKey.toUpperCase(Locale.ROOT) + "-";
        int seq = 0;
        for (Map<String, Object> it : rowsOf(data, "items")) {
            seq++;
            String itemId = Ids.newId("item");
            itemMap.put(str(it.get("id")), itemId);
            String originalParentId = str(it.get("parent_id"));
            if (originalParentId != null && !originalParentId.isBlank()) {
                originalParentByNewId.put(itemId, originalParentId);
            }
            String code = prefix + String.format(Locale.ROOT, "%04d", seq);
            String type = str(it.get("type"));
            if (!ITEM_TYPES.contains(type)) type = "task";
            String status = str(it.get("status"));
            if (!ITEM_STATUSES.contains(status)) status = "todo";
            String stageId = it.get("stage_id") == null ? null : stageMap.get(str(it.get("stage_id")));
            String collab = str(it.get("collaborator_ids"));
            String tags = str(it.get("tags"));
            jdbc.update("INSERT INTO items (id, code, project_id, stage_id, title, type, status, owner_id, reviewer_id, "
                            + "description, start_day, end_day, due_date, blocked, block_reason, waiting_on, block_release_condition, collaborator_ids, tags, "
                            + "cancel_reason, cancelled_at, cancelled_by, reopened_at, "
                            + "position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    itemId, code, newId, stageId, nowOr(it.get("title"), "未命名事项"), type, status,
                    mapUser(str(it.get("owner_id")), snapshot, targetIdByUsername, targetUsernameById),
                    mapUser(str(it.get("reviewer_id")), snapshot, targetIdByUsername, targetUsernameById),
                    str(it.get("description")), intObj(it.get("start_day")), intObj(it.get("end_day")),
                    str(it.get("due_date")), flag(it.get("blocked")), str(it.get("block_reason")),
                    str(it.get("waiting_on")), str(it.get("block_release_condition")),
                    collab == null ? "[]" : collab, tags == null ? "[]" : tags,
                    str(it.get("cancel_reason")), str(it.get("cancelled_at")),
                    mapUser(str(it.get("cancelled_by")), snapshot, targetIdByUsername, targetUsernameById),
                    str(it.get("reopened_at")),
                    intVal(it.get("position"), seq - 1), nowOr(it.get("created_at"), now), nowOr(it.get("updated_at"), now));
        }
        // FR-03：恢复时把父级引用同步重映射到新主键；未知/自引用边丢弃，防御损坏备份形成环。
        Map<String, String> restoredParent = new LinkedHashMap<>();
        for (Map.Entry<String, String> e : originalParentByNewId.entrySet()) {
            String mappedParent = itemMap.get(e.getValue());
            if (mappedParent == null || mappedParent.equals(e.getKey())) continue;
            restoredParent.put(e.getKey(), mappedParent);
            jdbc.update("UPDATE items SET parent_id = ? WHERE id = ?", mappedParent, e.getKey());
        }
        for (String start : itemMap.values()) {
            Set<String> seen = new HashSet<>();
            String cursor = start;
            while (cursor != null) {
                if (!seen.add(cursor)) throw invalidBackup("备份数据中的事项层级存在循环引用，无法恢复");
                cursor = restoredParent.get(cursor);
            }
        }
        for (Map<String, Object> a : rowsOf(data, "acceptance")) {
            String itemId = itemMap.get(str(a.get("item_id")));
            if (itemId == null) continue;
            jdbc.update("INSERT INTO item_acceptance (id, item_id, text, done, sort_order, created_at, updated_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("acc"), itemId, nowOr(a.get("text"), ""), flag(a.get("done")),
                    intVal(a.get("sort_order"), 0), nowOr(a.get("created_at"), now), nowOr(a.get("updated_at"), now));
        }
        Map<String, String> deliverableMap = new LinkedHashMap<>();
        for (Map<String, Object> d : rowsOf(data, "deliverables")) {
            String itemId = itemMap.get(str(d.get("item_id")));
            if (itemId == null) continue;
            String sourceDeliverableId = str(d.get("id"));
            String deliverableId = Ids.newId("del");
            if (sourceDeliverableId != null && deliverableMap.put(sourceDeliverableId, deliverableId) != null) {
                throw invalidBackup("备份数据中的交付物标识重复：" + sourceDeliverableId);
            }
            String status = str(d.get("status"));
            if (status == null || !Set.of("draft", "submitted", "accepted", "rejected").contains(status)) status = "submitted";
            jdbc.update("INSERT INTO item_deliverables (id, item_id, version, name, size, uploaded_by, uploaded_at, status, "
                            + "notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    deliverableId, itemId, nowOr(d.get("version"), "v1"), nowOr(d.get("name"), "交付物"), str(d.get("size")),
                    mapUser(str(d.get("uploaded_by")), snapshot, targetIdByUsername, targetUsernameById),
                    str(d.get("uploaded_at")), status, str(d.get("notes")),
                    nowOr(d.get("created_at"), now), nowOr(d.get("updated_at"), now));
        }
        if (attachments != null) {
            restoreDeliverableFiles(data, attachments, deliverableMap, now, newId);
        }
        for (Map<String, Object> d : rowsOf(data, "dependencies")) {
            String itemId = itemMap.get(str(d.get("item_id")));
            String dependsOn = itemMap.get(str(d.get("depends_on_item_id")));
            if (itemId == null || dependsOn == null || itemId.equals(dependsOn)) continue;
            jdbc.update("INSERT IGNORE INTO item_dependencies (item_id, depends_on_item_id, created_at) VALUES (?, ?, ?)",
                    itemId, dependsOn, nowOr(d.get("created_at"), now));
        }

        // ----- discussions + messages
        Map<String, String> discussionMap = new LinkedHashMap<>();
        for (Map<String, Object> d : rowsOf(data, "discussions")) {
            String discId = Ids.newId("disc");
            discussionMap.put(str(d.get("id")), discId);
            String status = "closed".equals(str(d.get("status"))) ? "closed" : "open";
            String converted = itemMap.get(str(d.get("converted_item_id")));
            jdbc.update("INSERT INTO discussions (id, project_id, title, topic, author_id, status, converted_item_id, "
                            + "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    discId, newId, nowOr(d.get("title"), "讨论"), str(d.get("topic")),
                    mapUser(str(d.get("author_id")), snapshot, targetIdByUsername, targetUsernameById),
                    status, converted, nowOr(d.get("created_at"), now), nowOr(d.get("updated_at"), now));
        }
        for (Map<String, Object> m : rowsOf(data, "messages")) {
            String discId = discussionMap.get(str(m.get("discussion_id")));
            if (discId == null) continue;
            String kind = "system".equals(str(m.get("kind"))) ? "system" : "text";
            jdbc.update("INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("msg"), discId,
                    mapUser(str(m.get("author_id")), snapshot, targetIdByUsername, targetUsernameById),
                    nowOr(m.get("body"), ""), kind, intVal(m.get("seq"), 0), nowOr(m.get("created_at"), now));
        }

        // ----- change requests
        Map<String, String> changeMap = new LinkedHashMap<>();
        int crSeq = 0;
        for (Map<String, Object> c : rowsOf(data, "changeRequests")) {
            crSeq++;
            String changeId = Ids.newId("chg");
            changeMap.put(str(c.get("id")), changeId);
            String status = str(c.get("status"));
            if (!Set.of("pending", "approved", "revise", "rejected").contains(status)) status = "pending";
            String before = str(c.get("before_json"));
            String after = str(c.get("after_json"));
            String reviewers = str(c.get("reviewers_json"));
            jdbc.update("INSERT INTO change_requests (id, project_id, code, title, applicant_id, status, before_json, "
                            + "after_json, reason, impact, reviewers_json, decided_by, decided_at, created_at, updated_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    changeId, newId, nowOr(c.get("code"), String.format(Locale.ROOT, "CR-%02d", crSeq)),
                    nowOr(c.get("title"), "变更申请"),
                    mapUser(str(c.get("applicant_id")), snapshot, targetIdByUsername, targetUsernameById), status,
                    before == null ? "{}" : before, after == null ? "{}" : after, str(c.get("reason")), str(c.get("impact")),
                    reviewers == null ? "[]" : reviewers,
                    mapUser(str(c.get("decided_by")), snapshot, targetIdByUsername, targetUsernameById),
                    str(c.get("decided_at")), nowOr(c.get("created_at"), now), nowOr(c.get("updated_at"), now));
        }
        for (Map<String, Object> ci : rowsOf(data, "changeRequestItems")) {
            String changeId = changeMap.get(str(ci.get("change_request_id")));
            String itemId = itemMap.get(str(ci.get("item_id")));
            if (changeId == null || itemId == null) continue;
            jdbc.update("INSERT IGNORE INTO change_request_items (change_request_id, item_id) VALUES (?, ?)", changeId, itemId);
        }

        // ----- contribution rows
        for (Map<String, Object> r : rowsOf(data, "contributionRows")) {
            String status = str(r.get("status"));
            if (!Set.of("pending", "confirmed", "disputed").contains(status)) status = "pending";
            String itemsJson = str(r.get("items_json"));
            String typesJson = str(r.get("types_json"));
            String evidenceJson = str(r.get("evidence_json"));
            // FR-10：贡献证据流程元数据（标题/摘要/提交人/确认与更正历史）随备份恢复，并把其中的用户引用重映射到目标库用户。
            String restoredMeta = remapContributionMeta(str(r.get("meta_json")), snapshot, targetIdByUsername, targetUsernameById);
            jdbc.update("INSERT INTO contribution_rows (id, project_id, member_id, member_name, items_json, types_json, "
                            + "evidence_json, meta_json, status, note, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("ctr"), newId,
                    mapUser(str(r.get("member_id")), snapshot, targetIdByUsername, targetUsernameById),
                    nowOr(r.get("member_name"), ""), itemsJson == null ? "[]" : itemsJson, typesJson == null ? "[]" : typesJson,
                    evidenceJson == null ? "[]" : evidenceJson, restoredMeta, status, str(r.get("note")),
                    intVal(r.get("sort_order"), 0), nowOr(r.get("created_at"), now), nowOr(r.get("updated_at"), now));
        }

        // ----- free canvas
        for (Map<String, Object> n : rowsOf(data, "canvasNodes")) {
            String kind = "note".equals(str(n.get("kind"))) ? "note" : "item";
            String itemId = null;
            if ("item".equals(kind)) {
                itemId = itemMap.get(str(n.get("item_id")));
                if (itemId == null) continue;
            }
            jdbc.update("INSERT INTO canvas_nodes (id, project_id, kind, item_id, title, body, link_url, color, x, y, "
                            + "z_index, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("cnv"), newId, kind, itemId, str(n.get("title")), str(n.get("body")), str(n.get("link_url")),
                    str(n.get("color")), dbl(n.get("x"), 48), dbl(n.get("y"), 48), intVal(n.get("z_index"), 0),
                    mapUser(str(n.get("created_by")), snapshot, targetIdByUsername, targetUsernameById),
                    nowOr(n.get("created_at"), now), nowOr(n.get("updated_at"), now));
        }

        // ----- FR-05 knowledge resources and their bidirectional links
        Map<String, String> resourceMap = new LinkedHashMap<>();
        for (Map<String, Object> r : rowsOf(data, "resources")) {
            String oldId = str(r.get("id"));
            if (oldId == null || oldId.isBlank()) continue;
            String resourceId = Ids.newId("res");
            resourceMap.put(oldId, resourceId);
            String kind = str(r.get("kind"));
            if (kind == null || !RESOURCE_KINDS.contains(kind)) kind = "doc";
            String title = nowOr(r.get("title"), "未命名资料");
            if (title.length() > 200) title = title.substring(0, 200);
            String summary = str(r.get("summary"));
            if (summary != null && summary.length() > 500) summary = summary.substring(0, 500);
            String source = str(r.get("source"));
            if (source != null && source.length() > 500) source = source.substring(0, 500);
            jdbc.update("INSERT INTO resources (id, project_id, kind, title, summary, content, source, created_by, created_at, updated_at)"
                            + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    resourceId, newId, kind, title, summary, str(r.get("content")), source,
                    mapUser(str(r.get("created_by")), snapshot, targetIdByUsername, targetUsernameById),
                    nowOr(r.get("created_at"), now), nowOr(r.get("updated_at"), now));
        }
        for (Map<String, Object> l : rowsOf(data, "resourceLinks")) {
            String resourceId = resourceMap.get(str(l.get("resource_id")));
            if (resourceId == null) continue;
            String targetType = str(l.get("target_type"));
            String targetId;
            if ("item".equals(targetType)) targetId = itemMap.get(str(l.get("target_id")));
            else if ("resource".equals(targetType)) targetId = resourceMap.get(str(l.get("target_id")));
            else continue;
            if (targetId == null || resourceId.equals(targetId)) continue;
            // Keep the same canonical orientation as ResourcesService: resource↔resource stores the smaller id as resource_id.
            if ("resource".equals(targetType) && resourceId.compareTo(targetId) > 0) {
                String tmp = resourceId;
                resourceId = targetId;
                targetId = tmp;
            }
            String context = str(l.get("context"));
            if (context != null && context.length() > 500) context = context.substring(0, 500);
            jdbc.update("INSERT IGNORE INTO resource_links (id, project_id, resource_id, target_type, target_id, context, created_by, created_at)"
                            + " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("rlnk"), newId, resourceId, targetType, targetId, context,
                    mapUser(str(l.get("created_by")), snapshot, targetIdByUsername, targetUsernameById),
                    nowOr(l.get("created_at"), now));
        }

        // ----- agent delegations
        for (Map<String, Object> g : rowsOf(data, "agentDelegations")) {
            String toAgent = mapUser(str(g.get("to_agent_id")), snapshot, targetIdByUsername, targetUsernameById);
            if (toAgent == null) continue;
            String itemId = g.get("item_id") == null ? null : itemMap.get(str(g.get("item_id")));
            String action = str(g.get("action"));
            if (!DELEGATION_ACTIONS.contains(action)) action = "delegated";
            String status = str(g.get("status"));
            if (!DELEGATION_STATUSES.contains(status)) status = "pending";
            jdbc.update("INSERT INTO agent_delegations (id, project_id, item_id, from_user_id, to_agent_id, action, status, "
                            + "note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("dlg"), newId, itemId,
                    mapUser(str(g.get("from_user_id")), snapshot, targetIdByUsername, targetUsernameById),
                    toAgent, action, status, str(g.get("note")), nowOr(g.get("created_at"), now), nowOr(g.get("updated_at"), now));
        }

        // ----- FR-13 departments, members, frozen undertakings and append-only assignment history
        // 只重建四张业务表；同一用户的用户行、项目外历史都由既有恢复流程按用户名匹配，不复制账号或额度。
        Map<String, String> departmentMap = new LinkedHashMap<>();
        Map<String, String> departmentManagerByNewId = new LinkedHashMap<>();
        Set<String> usedDepartmentNames = new HashSet<>();
        List<Map<String, Object>> skippedDepartments = new ArrayList<>();
        for (Map<String, Object> d : rowsOf(data, "departments")) {
            String sourceId = str(d.get("id"));
            String departmentName = nowOr(d.get("name"), "").trim();
            if (departmentName.isEmpty()) departmentName = "未命名部门";
            departmentName = slice(departmentName, 80).trim();
            if (departmentName.isEmpty()) departmentName = "未命名部门";
            if (sourceId == null || sourceId.isBlank() || departmentMap.containsKey(sourceId)) {
                skippedDepartments.add(skippedRow("id", sourceId, "name", departmentName, "reason", "duplicate_id"));
                continue;
            }
            String managerId = mapUser(str(d.get("manager_agent_id")), snapshot, targetIdByUsername, targetUsernameById);
            if (managerId == null) {
                skippedDepartments.add(skippedRow("id", sourceId, "name", departmentName, "reason", "manager_unavailable"));
                continue;
            }
            if (!usedDepartmentNames.add(departmentName.toLowerCase(Locale.ROOT))) {
                skippedDepartments.add(skippedRow("id", sourceId, "name", departmentName, "reason", "duplicate_name"));
                continue;
            }
            String newDepartmentId = Ids.newId("dept");
            String createdBy = mapUser(str(d.get("created_by")), snapshot, targetIdByUsername, targetUsernameById);
            if (createdBy == null) createdBy = actor.id;
            String description = slice(nowOr(d.get("description"), ""), 500);
            jdbc.update("INSERT INTO project_departments (id, project_id, name, description, manager_agent_id, "
                            + "created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    newDepartmentId, newId, departmentName, description, managerId, createdBy,
                    nowOr(d.get("created_at"), now), nowOr(d.get("updated_at"), now));
            departmentMap.put(sourceId, newDepartmentId);
            departmentManagerByNewId.put(newDepartmentId, managerId);
        }

        List<Map<String, Object>> skippedDepartmentMembers = new ArrayList<>();
        Set<String> restoredDepartmentMembers = new HashSet<>();
        for (Map<String, Object> m : rowsOf(data, "departmentMembers")) {
            String sourceDepartmentId = str(m.get("department_id"));
            String sourceAgentId = str(m.get("agent_id"));
            String newDepartmentId = departmentMap.get(sourceDepartmentId);
            String newAgentId = mapUser(sourceAgentId, snapshot, targetIdByUsername, targetUsernameById);
            String reason = null;
            if (newDepartmentId == null) reason = "department_unavailable";
            else if (newAgentId == null) reason = "agent_unavailable";
            else if (newAgentId.equals(departmentManagerByNewId.get(newDepartmentId))) reason = "manager_already_leads";
            else if (restoredDepartmentMembers.contains(newDepartmentId + "|" + newAgentId)) reason = "duplicate_member";
            if (reason != null) {
                skippedDepartmentMembers.add(skippedRow("departmentId", sourceDepartmentId, "agentId", sourceAgentId,
                        "reason", reason));
                continue;
            }
            restoredDepartmentMembers.add(newDepartmentId + "|" + newAgentId);
            jdbc.update("INSERT INTO department_members (department_id, agent_id, created_at) VALUES (?, ?, ?)",
                    newDepartmentId, newAgentId, nowOr(m.get("created_at"), now));
        }

        Map<String, String> undertakingMap = new LinkedHashMap<>();
        Set<String> usedUndertakingItems = new HashSet<>();
        List<Map<String, Object>> skippedDepartmentUndertakings = new ArrayList<>();
        for (Map<String, Object> u : rowsOf(data, "departmentUndertakings")) {
            String sourceId = str(u.get("id"));
            String sourceItemId = str(u.get("item_id"));
            if (sourceId == null || sourceId.isBlank() || undertakingMap.containsKey(sourceId)) {
                skippedDepartmentUndertakings.add(skippedRow("id", sourceId, "itemId", sourceItemId, "reason", "duplicate_id"));
                continue;
            }
            String newItemId = itemMap.get(sourceItemId);
            String newDepartmentId = departmentMap.get(str(u.get("department_id")));
            String newManagerId = mapUser(str(u.get("manager_agent_id")), snapshot, targetIdByUsername, targetUsernameById);
            String newRequesterId = mapUser(str(u.get("requested_by")), snapshot, targetIdByUsername, targetUsernameById);
            String reason = null;
            if (newItemId == null) reason = "item_unavailable";
            else if (newDepartmentId == null) reason = "department_unavailable";
            else if (newManagerId == null) reason = "manager_unavailable";
            else if (newRequesterId == null) reason = "requester_unavailable";
            else if (usedUndertakingItems.contains(newItemId)) reason = "item_already_undertaken";
            if (reason != null) {
                skippedDepartmentUndertakings.add(skippedRow("id", sourceId, "itemId", sourceItemId, "reason", reason));
                continue;
            }
            usedUndertakingItems.add(newItemId);
            String newUndertakingId = Ids.newId("du");
            String note = str(u.get("note"));
            if (note != null) note = slice(note, 500);
            // 与 FR-13 服务一致，status 只有 active；经理/部门字段保留承接时的冻结快照。
            jdbc.update("INSERT INTO department_undertakings (id, project_id, item_id, department_id, manager_agent_id, "
                            + "requested_by, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)",
                    newUndertakingId, newId, newItemId, newDepartmentId, newManagerId, newRequesterId, note,
                    nowOr(u.get("created_at"), now), nowOr(u.get("updated_at"), now));
            undertakingMap.put(sourceId, newUndertakingId);
        }

        Set<String> usedAssignmentIds = new HashSet<>();
        Set<String> usedAssignedChildren = new HashSet<>();
        List<Map<String, Object>> skippedDepartmentAssignments = new ArrayList<>();
        for (Map<String, Object> a : rowsOf(data, "departmentAssignments")) {
            String sourceId = str(a.get("id"));
            String sourceChildId = str(a.get("child_item_id"));
            if (sourceId == null || sourceId.isBlank() || !usedAssignmentIds.add(sourceId)) {
                skippedDepartmentAssignments.add(skippedRow("id", sourceId, "childItemId", sourceChildId, "reason", "duplicate_id"));
                continue;
            }
            String newUndertakingId = undertakingMap.get(str(a.get("undertaking_id")));
            String newChildId = itemMap.get(sourceChildId);
            String newAssigneeId = mapUser(str(a.get("assignee_id")), snapshot, targetIdByUsername, targetUsernameById);
            String newManagerId = mapUser(str(a.get("manager_agent_id")), snapshot, targetIdByUsername, targetUsernameById);
            String newAssignedBy = mapUser(str(a.get("assigned_by")), snapshot, targetIdByUsername, targetUsernameById);
            String revokedAt = str(a.get("revoked_at"));
            if (revokedAt != null && revokedAt.isBlank()) revokedAt = null;
            boolean revoked = revokedAt != null;
            String rawRevokedBy = str(a.get("revoked_by"));
            String newRevokedBy = revoked ? mapUser(rawRevokedBy, snapshot, targetIdByUsername, targetUsernameById) : null;
            String rawPreviousOwner = str(a.get("previous_owner_id"));
            String newPreviousOwner = rawPreviousOwner == null ? null
                    : mapUser(rawPreviousOwner, snapshot, targetIdByUsername, targetUsernameById);
            String reason = null;
            if (newUndertakingId == null) reason = "undertaking_unavailable";
            else if (newChildId == null) reason = "child_unavailable";
            else if (newAssigneeId == null) reason = "assignee_unavailable";
            else if (newManagerId == null) reason = "manager_unavailable";
            else if (newAssignedBy == null) reason = "assigned_by_unavailable";
            else if (revoked && rawRevokedBy == null) reason = "revoked_by_unavailable";
            else if (revoked && newRevokedBy == null) reason = "revoked_by_unavailable";
            else if (rawPreviousOwner != null && newPreviousOwner == null) reason = "previous_owner_unavailable";
            else if (!revoked && usedAssignedChildren.contains(newChildId)) reason = "child_already_assigned";
            // 指派表是追加式历史，不要求子事项当前仍挂在承接父项下：指派之后 owner 可以合法地
            // 移动子事项的上级（ItemsService 不冻结历史）。恢复必须保留这段历史，不能用“当前
            // 是否仍为直接子项”这一新建指派时的业务前置条件来过滤备份。撤回的指派同样保留，
            // 但“同一子事项仅一条生效指派”的唯一约束只对未撤回记录生效。
            if (reason != null) {
                skippedDepartmentAssignments.add(skippedRow("id", sourceId, "childItemId", sourceChildId, "reason", reason));
                continue;
            }
            if (!revoked) usedAssignedChildren.add(newChildId);
            String note = str(a.get("note"));
            if (note != null) note = slice(note, 500);
            String revokeReason = revoked ? slice(str(a.get("revoke_reason")), 500) : null;
            jdbc.update("INSERT INTO department_assignments (id, undertaking_id, project_id, child_item_id, assignee_id, "
                            + "manager_agent_id, assigned_by, previous_owner_id, note, created_at, revoked_at, revoked_by, "
                            + "revoke_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("da"), newUndertakingId, newId, newChildId, newAssigneeId, newManagerId, newAssignedBy,
                    newPreviousOwner, note, nowOr(a.get("created_at"), now), revoked ? slice(revokedAt, 32) : null,
                    newRevokedBy, revokeReason);
        }

        Map<String, Object> restoredCounts = new LinkedHashMap<>();
        restoredCounts.put("stages", count("SELECT COUNT(*) FROM stages WHERE project_id = ?", newId));
        restoredCounts.put("members", count("SELECT COUNT(*) FROM project_members WHERE project_id = ?", newId));
        restoredCounts.put("projectAgents", count("SELECT COUNT(*) FROM project_agents WHERE project_id = ?", newId));
        restoredCounts.put("agentDelegations", count("SELECT COUNT(*) FROM agent_delegations WHERE project_id = ?", newId));
        restoredCounts.put("items", count("SELECT COUNT(*) FROM items WHERE project_id = ?", newId));
        restoredCounts.put("acceptance", count("SELECT COUNT(*) FROM item_acceptance a JOIN items i ON i.id = a.item_id WHERE i.project_id = ?", newId));
        restoredCounts.put("deliverables", count("SELECT COUNT(*) FROM item_deliverables d JOIN items i ON i.id = d.item_id WHERE i.project_id = ?", newId));
        restoredCounts.put("deliverableFiles", count("SELECT COUNT(*) FROM item_deliverable_files f "
                + "JOIN item_deliverables d ON d.id = f.deliverable_id JOIN items i ON i.id = d.item_id WHERE i.project_id = ?", newId));
        restoredCounts.put("dependencies", count("SELECT COUNT(*) FROM item_dependencies d JOIN items i ON i.id = d.item_id WHERE i.project_id = ?", newId));
        restoredCounts.put("discussions", count("SELECT COUNT(*) FROM discussions WHERE project_id = ?", newId));
        restoredCounts.put("messages", count("SELECT COUNT(*) FROM messages m JOIN discussions d ON d.id = m.discussion_id WHERE d.project_id = ?", newId));
        restoredCounts.put("changeRequests", count("SELECT COUNT(*) FROM change_requests WHERE project_id = ?", newId));
        restoredCounts.put("changeRequestItems", count("SELECT COUNT(*) FROM change_request_items ci JOIN change_requests c ON c.id = ci.change_request_id WHERE c.project_id = ?", newId));
        restoredCounts.put("contributionRows", count("SELECT COUNT(*) FROM contribution_rows WHERE project_id = ?", newId));
        restoredCounts.put("canvasNodes", count("SELECT COUNT(*) FROM canvas_nodes WHERE project_id = ?", newId));
        restoredCounts.put("resources", count("SELECT COUNT(*) FROM resources WHERE project_id = ?", newId));
        restoredCounts.put("resourceLinks", count("SELECT COUNT(*) FROM resource_links WHERE project_id = ?", newId));
        restoredCounts.put("departments", count("SELECT COUNT(*) FROM project_departments WHERE project_id = ?", newId));
        restoredCounts.put("departmentMembers", count("SELECT COUNT(*) FROM department_members dm JOIN project_departments d "
                + "ON d.id = dm.department_id WHERE d.project_id = ?", newId));
        restoredCounts.put("departmentUndertakings", count("SELECT COUNT(*) FROM department_undertakings WHERE project_id = ?", newId));
        restoredCounts.put("departmentAssignments", count("SELECT COUNT(*) FROM department_assignments WHERE project_id = ?", newId));

        LinkedHashMap<String, Object> info = new LinkedHashMap<>();
        info.put("sourceProjectId", str(srcProject.get("id")));
        info.put("sourceProjectKey", str(srcProject.get("project_key")));
        info.put("sourceProjectName", sourceName);
        info.put("backupExportedAt", root.path("exportedAt").asText(null));
        info.put("checksum", checksum);
        info.put("backupPackage", attachments != null);
        info.put("restored", restoredCounts);
        info.put("skippedMembers", skippedMembers);
        info.put("skippedAgents", skippedAgents);
        info.put("skippedDepartments", skippedDepartments);
        info.put("skippedDepartmentMembers", skippedDepartmentMembers);
        info.put("skippedDepartmentUndertakings", skippedDepartmentUndertakings);
        info.put("skippedDepartmentAssignments", skippedDepartmentAssignments);
        info.put("aiSettingsRestored", false);

        String label = newKey + " · " + name;
        audit.recordDiff(AuditEntry.of(actor.id, actor.name, "create", label)
                        .target("project", newId, label).project(newId).ip(ip),
                attachments == null ? "从备份恢复项目" : "从含附件备份包恢复项目", null, info, null);

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("project", projects.getProjectDetail(newId, "owner"));
        out.put("restore", info);
        return out;
    }

    /**
     * 只在含附件备份包恢复时调用：所有附件必须与清单一一对应；文件本体按持久化规则重新生成
     * 随机存储键，复核 SHA-256 后才登记数据库；事务未提交时删除本次已写文件。
     */
    private void restoreDeliverableFiles(Map<String, Object> data, Map<String, byte[]> attachments,
                                         Map<String, String> deliverableMap, String now, String newProjectId) {
        Set<String> metadataIds = new LinkedHashSet<>();
        for (Map<String, Object> f : rowsOf(data, "deliverableFiles")) {
            String oldDeliverableId = str(f.get("deliverable_id"));
            if (oldDeliverableId == null || oldDeliverableId.isBlank()) {
                throw invalidBackup("附件元数据缺少所属交付物标识");
            }
            if (!metadataIds.add(oldDeliverableId)) {
                throw invalidBackup("附件元数据包含重复的交付物：" + oldDeliverableId);
            }
            String deliverableId = deliverableMap.get(oldDeliverableId);
            if (deliverableId == null) {
                throw invalidBackup("备份包附件没有对应的交付物：" + oldDeliverableId);
            }
            byte[] payload = attachments.get(oldDeliverableId);
            if (payload == null) throw invalidBackup("备份包缺少附件文件：" + oldDeliverableId);
            if (payload.length > PACKAGE_MAX_ATTACHMENT_BYTES) {
                throw packageTooLarge("备份包中的单个附件超过 20 MB 上限");
            }
            long declaredSize = longVal(f.get("file_size"), -1);
            if (declaredSize < 0 || declaredSize != payload.length) {
                throw invalidBackup("附件大小与清单不一致：" + oldDeliverableId);
            }
            String declaredSha = str(f.get("sha256"));
            if (declaredSha == null || !declaredSha.matches("[0-9a-fA-F]{64}")) {
                throw invalidBackup("附件校验和格式不正确：" + oldDeliverableId);
            }
            String originalName = restoredFileName(str(f.get("original_name")));
            if (originalName == null) throw invalidBackup("附件元数据缺少有效文件名：" + oldDeliverableId);
            String mimeType = restoredMimeType(str(f.get("mime_type")));
            DeliverableStorage.StoredFile stored = deliverableStorage.store(new ByteArrayInputStream(payload));
            cleanupRestoredFileAfterRollback(stored.key());
            if (stored.size() != payload.length || !stored.sha256().equalsIgnoreCase(declaredSha)) {
                throw invalidBackup("附件校验和不匹配：" + oldDeliverableId);
            }
            jdbc.update("INSERT INTO item_deliverable_files (deliverable_id, original_name, mime_type, file_size, "
                            + "sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    deliverableId, originalName, mimeType, (long) payload.length, stored.sha256(), stored.key(),
                    nowOr(f.get("created_at"), now));
        }
        for (String extra : attachments.keySet()) {
            if (!metadataIds.contains(extra)) {
                throw invalidBackup("备份包包含未在清单登记的附件：" + extra);
            }
        }
    }

    private void cleanupRestoredFileAfterRollback(String storageKey) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            throw new IllegalStateException("附件恢复必须在数据库事务内执行");
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCompletion(int status) {
                if (status != TransactionSynchronization.STATUS_COMMITTED) deliverableStorage.delete(storageKey);
            }
        });
    }

    private static String restoredFileName(String raw) {
        if (raw == null) return null;
        String name = raw.replace('\\', '/');
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        name = name.replaceAll("\\p{Cntrl}", "").trim();
        if (name.isEmpty()) return null;
        return name.length() <= 255 ? name : name.substring(0, 255);
    }

    private static String restoredMimeType(String raw) {
        if (raw == null) return "application/octet-stream";
        String value = raw.replaceAll("[\\r\\n\\p{Cntrl}]", "").trim();
        if (value.isEmpty()) return "application/octet-stream";
        return value.length() <= 100 ? value : value.substring(0, 100);
    }

    // ------------------------------------------------------------------ data collection

    private Map<String, Object> collectData(String projectId, boolean includeAudit) {
        LinkedHashMap<String, Object> data = new LinkedHashMap<>();
        data.put("project", jdbc.queryForMap("SELECT * FROM projects WHERE id = ?", projectId));
        data.put("stages", jdbc.queryForList("SELECT * FROM stages WHERE project_id = ? ORDER BY sort_order ASC, id ASC", projectId));
        data.put("members", jdbc.queryForList(
                "SELECT pm.user_id, pm.role, pm.joined_at, u.username, u.name, u.type, u.title, u.avatar_color "
                        + "FROM project_members pm LEFT JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? "
                        + "ORDER BY FIELD(pm.role, 'owner', 'member', 'viewer'), pm.user_id ASC", projectId));
        data.put("projectAgents", jdbc.queryForList("SELECT * FROM project_agents WHERE project_id = ? ORDER BY created_at ASC, user_id ASC", projectId));
        data.put("agentDelegations", jdbc.queryForList("SELECT * FROM agent_delegations WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        data.put("items", jdbc.queryForList("SELECT * FROM items WHERE project_id = ? ORDER BY position ASC, code ASC", projectId));
        data.put("acceptance", jdbc.queryForList(
                "SELECT a.* FROM item_acceptance a JOIN items i ON i.id = a.item_id WHERE i.project_id = ? "
                        + "ORDER BY i.position ASC, i.code ASC, a.sort_order ASC, a.created_at ASC", projectId));
        data.put("deliverables", jdbc.queryForList(
                "SELECT d.* FROM item_deliverables d JOIN items i ON i.id = d.item_id WHERE i.project_id = ? "
                        + "ORDER BY i.position ASC, i.code ASC, d.created_at ASC", projectId));
        data.put("dependencies", jdbc.queryForList(
                "SELECT d.* FROM item_dependencies d JOIN items i ON i.id = d.item_id WHERE i.project_id = ? "
                        + "ORDER BY i.code ASC, d.depends_on_item_id ASC", projectId));
        data.put("discussions", jdbc.queryForList("SELECT * FROM discussions WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        data.put("messages", jdbc.queryForList(
                "SELECT m.* FROM messages m JOIN discussions d ON d.id = m.discussion_id WHERE d.project_id = ? "
                        + "ORDER BY d.created_at ASC, d.id ASC, m.seq ASC", projectId));
        data.put("changeRequests", jdbc.queryForList("SELECT * FROM change_requests WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        data.put("changeRequestItems", jdbc.queryForList(
                "SELECT ci.* FROM change_request_items ci JOIN change_requests c ON c.id = ci.change_request_id "
                        + "WHERE c.project_id = ? ORDER BY c.created_at ASC, c.id ASC, ci.item_id ASC", projectId));
        data.put("contributionRows", jdbc.queryForList("SELECT * FROM contribution_rows WHERE project_id = ? ORDER BY sort_order ASC, id ASC", projectId));
        data.put("canvasNodes", jdbc.queryForList("SELECT * FROM canvas_nodes WHERE project_id = ? ORDER BY z_index ASC, id ASC", projectId));
        data.put("resources", jdbc.queryForList("SELECT * FROM resources WHERE project_id = ? ORDER BY updated_at DESC, id ASC", projectId));
        data.put("resourceLinks", jdbc.queryForList("SELECT * FROM resource_links WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        data.put("departments", jdbc.queryForList("SELECT * FROM project_departments WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        data.put("departmentMembers", jdbc.queryForList(
                "SELECT dm.* FROM department_members dm JOIN project_departments d ON d.id = dm.department_id "
                        + "WHERE d.project_id = ? ORDER BY d.created_at ASC, d.id ASC, dm.created_at ASC, dm.agent_id ASC", projectId));
        data.put("departmentUndertakings", jdbc.queryForList("SELECT * FROM department_undertakings WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        data.put("departmentAssignments", jdbc.queryForList("SELECT * FROM department_assignments WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        data.put("users", referencedUsers(data));
        if (includeAudit) {
            data.put("auditLog", jdbc.queryForList("SELECT * FROM audit_log WHERE project_id = ? ORDER BY created_at ASC, id ASC", projectId));
        }
        return data;
    }

    /** 含附件备份包的交付物文件清单（不含随机 storage_key，恢复时按新随机键保存）。 */
    private List<Map<String, Object>> collectDeliverableFiles(String projectId) {
        return jdbc.queryForList(
                "SELECT f.deliverable_id, f.original_name, f.mime_type, f.file_size, f.sha256, f.created_at "
                        + "FROM item_deliverable_files f JOIN item_deliverables d ON d.id = f.deliverable_id "
                        + "JOIN items i ON i.id = d.item_id WHERE i.project_id = ? "
                        + "ORDER BY i.position ASC, i.code ASC, d.created_at ASC", projectId);
    }

    /**
     * 快照中被业务记录引用的用户（只含公开字段，不含密码/邮箱/会话），用于跨库恢复时按用户名重新关联。
     */
    private List<Map<String, Object>> referencedUsers(Map<String, Object> data) {
        Set<String> ids = new TreeSet<>();
        Map<String, Object> project = castMap(data.get("project"));
        addId(ids, project.get("owner_id"));
        addIds(ids, data, "members", "user_id");
        addIds(ids, data, "projectAgents", "user_id", "created_by");
        addIds(ids, data, "agentDelegations", "from_user_id", "to_agent_id");
        addIds(ids, data, "items", "owner_id", "reviewer_id");
        addIds(ids, data, "deliverables", "uploaded_by");
        addIds(ids, data, "discussions", "author_id");
        addIds(ids, data, "messages", "author_id");
        addIds(ids, data, "changeRequests", "applicant_id", "decided_by");
        addIds(ids, data, "contributionRows", "member_id");
        for (Map<String, Object> r : rowsOf(data, "contributionRows")) addContributionMetaActorIds(ids, r.get("meta_json"));
        addIds(ids, data, "canvasNodes", "created_by");
        addIds(ids, data, "resources", "created_by");
        addIds(ids, data, "resourceLinks", "created_by");
        addIds(ids, data, "departments", "manager_agent_id", "created_by");
        addIds(ids, data, "departmentMembers", "agent_id");
        addIds(ids, data, "departmentUndertakings", "manager_agent_id", "requested_by");
        addIds(ids, data, "departmentAssignments", "assignee_id", "manager_agent_id", "assigned_by",
                "previous_owner_id", "revoked_by");
        List<Map<String, Object>> out = new ArrayList<>();
        for (String id : ids) {
            out.addAll(jdbc.queryForList(
                    "SELECT id, username, name, short_name, type, title, avatar_color FROM users WHERE id = ?", id));
        }
        return out;
    }

    @SafeVarargs
    private static void addIds(Set<String> ids, Map<String, Object> data, String collection, String... fields) {
        for (Map<String, Object> r : rowsOf(data, collection)) {
            for (String f : fields) addId(ids, r.get(f));
        }
    }

    private static void addId(Set<String> ids, Object v) {
        if (v != null && !String.valueOf(v).isBlank()) ids.add(String.valueOf(v));
    }

    /** 贡献证据元数据里的提交人与历史操作人同样属于被引用用户，备份的 users 清单必须带上他们。 */
    private static void addContributionMetaActorIds(Set<String> ids, Object raw) {
        Map<String, Object> meta = metaOf(raw);
        if (meta.isEmpty()) return;
        addActorId(ids, meta.get("submittedBy"));
        if (meta.get("history") instanceof List<?> history) {
            for (Object e : history) {
                if (e instanceof Map<?, ?> em) addActorId(ids, em.get("actor"));
            }
        }
    }

    private static void addActorId(Set<String> ids, Object ref) {
        if (ref instanceof Map<?, ?> m) addId(ids, m.get("id"));
    }

    /** meta_json 可能是 JSON 文本（新库）或已解析结构；兼容两者，坏数据按无元数据降级。 */
    private static Map<String, Object> metaOf(Object raw) {
        if (raw == null) return new LinkedHashMap<>();
        if (raw instanceof Map<?, ?> m) return castMap(m);
        String text = String.valueOf(raw).trim();
        if (text.isEmpty() || "null".equals(text)) return new LinkedHashMap<>();
        return Json.readMap(text);
    }

    private String remapContributionMeta(String raw, Map<String, Map<String, Object>> snapshot,
                                         Map<String, String> targetIdByUsername, Map<String, String> targetUsernameById) {
        if (raw == null || raw.isBlank()) return null;
        Map<String, Object> meta = Json.readMap(raw);
        if (meta.isEmpty()) return null;
        if (meta.get("submittedBy") instanceof Map<?, ?> sb) {
            Map<String, Object> copy = new LinkedHashMap<>(castMap(sb));
            String remapped = mapUser(str(copy.get("id")), snapshot, targetIdByUsername, targetUsernameById);
            if (remapped != null) copy.put("id", remapped);
            meta.put("submittedBy", copy);
        }
        if (meta.get("history") instanceof List<?> history) {
            List<Object> out = new ArrayList<>();
            for (Object e : history) {
                if (e instanceof Map<?, ?> em) {
                    Map<String, Object> copy = new LinkedHashMap<>(castMap(em));
                    if (copy.get("actor") instanceof Map<?, ?> am) {
                        Map<String, Object> actor = new LinkedHashMap<>(castMap(am));
                        String remapped = mapUser(str(actor.get("id")), snapshot, targetIdByUsername, targetUsernameById);
                        if (remapped != null) actor.put("id", remapped);
                        copy.put("actor", actor);
                    }
                    out.add(copy);
                } else out.add(e);
            }
            meta.put("history", out);
        }
        return Json.write(meta);
    }

    // ------------------------------------------------------------------ serialization helpers

    private static Map<String, Object> briefUser(AuthUser actor) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", actor.id);
        m.put("name", actor.name);
        m.put("username", actor.username);
        return m;
    }

    private static Map<String, Object> projectHeader(Map<String, Object> project) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", project.get("id"));
        m.put("projectKey", project.get("project_key"));
        m.put("name", project.get("name"));
        m.put("status", project.get("status"));
        m.put("createdAt", project.get("created_at"));
        return m;
    }

    private static Map<String, Object> summaryOf(Map<String, Object> data) {
        LinkedHashMap<String, Object> s = new LinkedHashMap<>();
        for (String key : List.of("stages", "members", "projectAgents", "agentDelegations", "items", "acceptance",
                "deliverables", "deliverableFiles", "dependencies", "discussions", "messages", "changeRequests", "changeRequestItems",
                "contributionRows", "canvasNodes", "resources", "resourceLinks", "departments", "departmentMembers",
                "departmentUndertakings", "departmentAssignments", "auditLog")) {
            Object v = data.get(key);
            if (v instanceof List<?> l) s.put(key, l.size());
        }
        return s;
    }

    /** SHA-256 over the deterministic JSON serialization of the backup data tree. */
    public static String checksum(Map<String, Object> data) {
        try {
            JsonNode node = Json.M.readTree(Json.write(data));
            return checksumNode(node);
        } catch (Exception e) {
            throw new IllegalStateException("backup checksum failed", e);
        }
    }

    private static String checksumNode(JsonNode node) {
        try {
            String canonical = Json.write(node);
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(canonical.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder("sha256:");
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            throw new IllegalStateException("backup checksum failed", e);
        }
    }

    private static ApiException invalidBackup(String message) {
        return ApiException.of(400, "invalid_backup", message);
    }

    private static ApiException packageTooLarge(String message) {
        return ApiException.of(413, "package_too_large", message);
    }

    private String uniqueProjectKey(String base) {
        String key = base == null || base.isBlank() ? "RESTORE" : base;
        key = slice(key, 24);
        String candidate = key;
        int n = 1;
        while (!jdbc.queryForList("SELECT 1 FROM projects WHERE project_key = ?", candidate).isEmpty()) {
            n += 1;
            candidate = slice(key, 20) + "-" + n;
        }
        return candidate;
    }

    private String uniqueProjectId(String key) {
        String candidate = key;
        int n = 1;
        while (!jdbc.queryForList("SELECT 1 FROM projects WHERE id = ?", candidate).isEmpty()) {
            n += 1;
            candidate = key + "-" + n;
        }
        return candidate;
    }

    private static String cleanKey(String raw) {
        if (raw == null) return "RESTORE";
        String cleaned = raw.trim().replaceAll("[^A-Za-z0-9_-]", "");
        if (cleaned.isEmpty()) cleaned = "RESTORE";
        return slice(cleaned.toUpperCase(Locale.ROOT), 24);
    }

    private String mapUser(String sourceId, Map<String, Map<String, Object>> snapshot,
                           Map<String, String> targetIdByUsername, Map<String, String> targetUsernameById) {
        if (sourceId == null) return null;
        Map<String, Object> snap = snapshot.get(sourceId);
        String username = snap == null ? null : str(snap.get("username"));
        if (username != null) {
            String target = targetIdByUsername.get(username);
            if (target != null) return target;
            // Same id exists locally but with another username → not the same person.
            return targetUsernameById.containsKey(sourceId) ? null : null;
        }
        return targetUsernameById.containsKey(sourceId) ? sourceId : null;
    }

    // ------------------------------------------------------------------ coercion helpers

    @SuppressWarnings("unchecked")
    private static Map<String, Object> castMap(Object o) {
        return o instanceof Map<?, ?> m ? (Map<String, Object>) m : new LinkedHashMap<>();
    }

    private static Map<String, Object> skippedRow(Object... kv) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put(String.valueOf(kv[i]), kv[i + 1]);
        return m;
    }

    private static Map<String, Object> mapOf(Map<String, Object> data, String key) {
        return castMap(data.get(key));
    }

    private static List<Map<String, Object>> rowsOf(Map<String, Object> data, String key) {
        Object v = data.get(key);
        if (!(v instanceof List<?> list)) return List.of();
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object o : list) if (o instanceof Map<?, ?>) out.add(castMap(o));
        return out;
    }

    private int count(String sql, Object... args) {
        Integer n = jdbc.queryForObject(sql, Integer.class, args);
        return n == null ? 0 : n;
    }

    private static String str(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    private static String nowOr(Object v, String fallback) {
        String s = str(v);
        return s == null || s.isBlank() ? fallback : s;
    }

    private static int flag(Object v) {
        if (v instanceof Boolean b) return b ? 1 : 0;
        if (v instanceof Number n) return n.intValue() != 0 ? 1 : 0;
        String s = str(v);
        return "true".equalsIgnoreCase(s) || "1".equals(s) ? 1 : 0;
    }

    private static int intVal(Object v, int def) {
        if (v instanceof Number n) return n.intValue();
        if (v == null) return def;
        try {
            return Integer.parseInt(String.valueOf(v).trim());
        } catch (Exception e) {
            return def;
        }
    }

    private static Integer intObj(Object v) {
        if (v instanceof Number n) return n.intValue();
        if (v == null) return null;
        try {
            return Integer.parseInt(String.valueOf(v).trim());
        } catch (Exception e) {
            return null;
        }
    }

    private static double dbl(Object v, double def) {
        if (v instanceof Number n) return n.doubleValue();
        if (v == null) return def;
        try {
            return Double.parseDouble(String.valueOf(v).trim());
        } catch (Exception e) {
            return def;
        }
    }

    private static String num(Object v) {
        return v instanceof Number n ? String.valueOf(n.longValue()) : (v == null ? "0" : String.valueOf(v));
    }

    private static long longVal(Object v, long def) {
        if (v instanceof Number n) return n.longValue();
        if (v == null) return def;
        try {
            return Long.parseLong(String.valueOf(v).trim());
        } catch (Exception e) {
            return def;
        }
    }

    private static String slice(String s, int max) {
        if (s == null) return null;
        return s.length() <= max ? s : s.substring(0, max);
    }

    /** CSV cell: RFC 4180 quoting + BOM-friendly; text starting with a formula trigger is prefixed with '. */
    private static String csvCell(Object value) {
        String s = value == null ? "" : String.valueOf(value);
        if (!s.isEmpty() && "=+-@\t\r".indexOf(s.charAt(0)) >= 0) s = "'" + s;
        if (s.indexOf(',') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) {
            return "\"" + s.replace("\"", "\"\"") + "\"";
        }
        return s;
    }
}
