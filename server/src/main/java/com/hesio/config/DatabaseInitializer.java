package com.hesio.config;

import com.fasterxml.jackson.core.type.TypeReference;
import com.hesio.common.Json;
import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Creates the MySQL schema (idempotent) and installs the integrity triggers.
 * The seed fixture (db/seed-data.json) is only loaded when hesio.seed.enabled=true
 * (HESIO_SEED=true, used by the end-to-end tests); a normal start leaves the database empty.
 */
@Component
public class DatabaseInitializer {
    private static final Logger log = LoggerFactory.getLogger(DatabaseInitializer.class);

    private static final List<String> SEED_TABLES = List.of(
            "notification_subscriptions", "users", "projects", "stages", "project_members", "items", "item_dependencies",
            "item_acceptance", "item_deliverables", "discussions", "messages",
            "change_requests", "change_request_items", "contribution_rows",
            "notifications", "audit_log", "agent_delegations");

    private final JdbcTemplate jdbc;

    @Value("${hesio.seed.enabled:false}")
    private boolean seedEnabled;

    public DatabaseInitializer(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @PostConstruct
    public void init() throws Exception {
        runSchema();
        migratePlanChangeColumns();
        migrateNotificationColumns();
        migrateItemColumns();
        migrateItemParentFk();
        migrateItemStatusCheck();
        migrateIssueTypeChecks();
        migrateNotificationKindChecks();
        migrateContributionColumns();
        migrateAgentDelegationChecks();
        migrateAuditActionCheck();
        migrateDepartmentAssignmentColumns();
        migrateUserAiKeyColumns();
        createTriggers();
        if (seedEnabled) seedIfEmpty();
    }

    /**
     * FR-09 计划版本：旧库 change_requests 没有基线/生效版本列。
     * 新库 schema.sql 已包含，旧库幂等补列；历史申请保持 NULL（按旧快照兼容审批）。
     */
    private void migratePlanChangeColumns() {
        Map<String, String> columns = new LinkedHashMap<>();
        columns.put("baseline_version", "INT NULL");
        columns.put("applied_version", "INT NULL");
        for (Map.Entry<String, String> col : columns.entrySet()) {
            Integer exists = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM information_schema.COLUMNS"
                            + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'change_requests' AND COLUMN_NAME = ?",
                    Integer.class, col.getKey());
            if (exists == null || exists == 0) {
                jdbc.execute("ALTER TABLE change_requests ADD COLUMN " + col.getKey() + " " + col.getValue());
                log.info("migrated change_requests: added {} column", col.getKey());
            }
        }
    }

    /**
     * FR-11 通知订阅：旧库的 notifications 没有 project_id（事件所属项目），新库 schema.sql 已包含。
     * 历史种子通知保持 NULL（不参与按项目筛选，也不受订阅开关影响），这里只对旧库幂等补列。
     */
    private void migrateNotificationColumns() {
        Integer exists = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.COLUMNS"
                        + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'project_id'",
                Integer.class);
        if (exists == null || exists == 0) {
            jdbc.execute("ALTER TABLE notifications ADD COLUMN project_id VARCHAR(64) NULL");
            log.info("migrated notifications: added project_id column");
        }
    }

    /**
     * FR-07 影响分析：旧库 items 没有 waiting_on（登记阻塞时正在等待的对象）。
     * 新库 schema.sql 已包含；这里仅对旧库幂等补列，历史阻塞数据保持 NULL。
     */
    private void migrateItemColumns() {
        Map<String, String> columns = new LinkedHashMap<>();
        columns.put("parent_id", "VARCHAR(64) NULL");
        columns.put("waiting_on", "VARCHAR(200) NULL");
        columns.put("block_release_condition", "TEXT NULL");
        columns.put("cancel_reason", "TEXT NULL");
        columns.put("cancelled_at", "VARCHAR(32) NULL");
        columns.put("cancelled_by", "VARCHAR(64) NULL");
        columns.put("reopened_at", "VARCHAR(32) NULL");
        for (Map.Entry<String, String> col : columns.entrySet()) {
            Integer exists = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM information_schema.COLUMNS"
                            + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'items' AND COLUMN_NAME = ?",
                    Integer.class, col.getKey());
            if (exists == null || exists == 0) {
                jdbc.execute("ALTER TABLE items ADD COLUMN " + col.getKey() + " " + col.getValue());
                log.info("migrated items: added {} column", col.getKey());
            }
        }
    }

    /**
     * FR-03 事项层级：旧库 items 没有 parent_id；补列后还需补自引用外键，删除上级时自动解除下级归属。
     * 新库 schema.sql 已包含二者；所有步骤均按 information_schema 幂等判断。
     */
    private void migrateItemParentFk() {
        Integer exists = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS"
                        + " WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'items'"
                        + " AND CONSTRAINT_TYPE = 'FOREIGN KEY' AND CONSTRAINT_NAME = 'fk_items_parent'",
                Integer.class);
        if (exists == null || exists == 0) {
            jdbc.execute("ALTER TABLE items ADD CONSTRAINT fk_items_parent"
                    + " FOREIGN KEY (parent_id) REFERENCES items(id) ON DELETE SET NULL");
            log.info("migrated items: added fk_items_parent foreign key");
        }
    }

    /**
     * FR-08：旧库 items.status 的 CHECK 不含 cancelled；核对约束表达式（去除 MySQL 的反斜杠/反引号），
     * 删除缺少 cancelled 的旧检查并补上具名约束。新库已包含则跳过。
     */
    private void migrateItemStatusCheck() {
        List<Map<String, Object>> checks = jdbc.queryForList(
                "SELECT tc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause"
                        + " FROM information_schema.TABLE_CONSTRAINTS tc"
                        + " JOIN information_schema.CHECK_CONSTRAINTS cc"
                        + "   ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME"
                        + " WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'items'"
                        + "   AND tc.CONSTRAINT_TYPE = 'CHECK'");
        boolean ok = false;
        List<String> toDrop = new ArrayList<>();
        for (Map<String, Object> chk : checks) {
            String normalized = String.valueOf(chk.get("clause")).replace("\\", "").replace("`", "")
                    .replaceAll("\\s+", " ").toLowerCase();
            if (!normalized.contains("status in")) continue;
            if (normalized.contains("'cancelled'")) ok = true;
            else toDrop.add(String.valueOf(chk.get("name")));
        }
        for (String name : toDrop) {
            jdbc.execute("ALTER TABLE items DROP CHECK `" + name.replace("`", "``") + "`");
        }
        if (!ok) {
            jdbc.execute("ALTER TABLE items ADD CONSTRAINT chk_items_status"
                    + " CHECK (status IN ('draft', 'todo', 'doing', 'review', 'done', 'cancelled'))");
        }
        if (!ok || !toDrop.isEmpty()) {
            log.info("migrated items.status CHECK (cancelled ok={}, dropped={})", ok, toDrop);
        }
    }

    /**
     * 问题事项类型：旧库 items / ai_proposals 的 type CHECK 还不包含 'issue'。
     * schema.sql 的 CREATE TABLE IF NOT EXISTS 不会改动旧表，这里按表幂等重建具名 CHECK；新库与已迁移库直接跳过。
     * <p>MySQL 8 的 CHECK_CLAUSE 会反斜杠转义单引号并回填反引号，比较前先去反斜杠、反引号并折叠空白，
     * 只处理 type 列表检查，避免误删其他约束或重复 ADD 同名约束导致启动失败。</p>
     */
    private void migrateIssueTypeChecks() {
        String[][] targets = {
                {"items", "chk_items_type"},
                {"ai_proposals", "chk_ai_proposals_type"},
        };
        for (String[] target : targets) {
            String table = target[0];
            String constraint = target[1];
            List<Map<String, Object>> checks = jdbc.queryForList(
                    "SELECT tc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause"
                            + " FROM information_schema.TABLE_CONSTRAINTS tc"
                            + " JOIN information_schema.CHECK_CONSTRAINTS cc"
                            + "   ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME"
                            + " WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.TABLE_NAME = ?"
                            + "   AND tc.CONSTRAINT_TYPE = 'CHECK'",
                    table);
            boolean issueOk = false;
            List<String> toDrop = new ArrayList<>();
            for (Map<String, Object> chk : checks) {
                String normalized = String.valueOf(chk.get("clause")).replace("\\", "").replace("`", "")
                        .replaceAll("\\s+", " ").toLowerCase(java.util.Locale.ROOT);
                if (!normalized.matches(".*\\btype in\\b.*")) continue;
                if (normalized.contains("'issue'")) {
                    issueOk = true;
                } else {
                    toDrop.add(String.valueOf(chk.get("name")));
                }
            }
            for (String name : toDrop) {
                jdbc.execute("ALTER TABLE " + table + " DROP CHECK `" + name.replace("`", "``") + "`");
            }
            if (!issueOk) {
                jdbc.execute("ALTER TABLE " + table + " ADD CONSTRAINT " + constraint
                        + " CHECK (type IN ('task', 'milestone', 'decision', 'issue'))");
            }
            if (!issueOk || !toDrop.isEmpty()) {
                log.info("migrated {}.type CHECK (issue ok={}, dropped={})", table, issueOk, toDrop);
            }
        }
    }

    private void runSchema() throws Exception {
        String sql;
        try (InputStream in = new ClassPathResource("db/schema.sql").getInputStream()) {
            sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        StringBuilder cleaned = new StringBuilder();
        for (String line : sql.split("\n")) {
            if (line.trim().startsWith("--")) continue;
            cleaned.append(line).append('\n');
        }
        int count = 0;
        for (String stmt : cleaned.toString().split(";")) {
            String s = stmt.trim();
            if (s.isEmpty()) continue;
            jdbc.execute(s);
            count++;
        }
        log.info("schema ready ({} statements)", count);
    }

    /**
     * FR-10 贡献证据流程：旧库的 contribution_rows 没有 meta_json（证据标题、摘要、来源与确认过程历史）。
     * 新库 schema.sql 已包含该列；这里只对旧库幂等补列，历史种子行保持 NULL，由服务层按旧记录兼容读取。
     */
    private void migrateContributionColumns() {
        Integer exists = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.COLUMNS"
                        + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contribution_rows' AND COLUMN_NAME = 'meta_json'",
                Integer.class);
        if (exists == null || exists == 0) {
            jdbc.execute("ALTER TABLE contribution_rows ADD COLUMN meta_json TEXT NULL");
            log.info("migrated contribution_rows: added meta_json column");
        }
    }

    /**
     * FR-11：旧库 notifications / notification_subscriptions 的 kind CHECK 还不包含 'blocked'（阻塞/解除阻塞）。
     * schema.sql 的 CREATE TABLE IF NOT EXISTS 不会改动旧表，这里幂等重建具名 CHECK；
     * 新库（已含 blocked）与已迁移库直接跳过。CHECK_CLAUSE 同样需要去掉反斜杠再比较。
     */
    private void migrateNotificationKindChecks() {
        String[][] targets = {
                {"notifications", "chk_notifications_kind"},
                {"notification_subscriptions", "chk_notif_subscription_kind"},
        };
        for (String[] target : targets) {
            String table = target[0];
            String constraint = target[1];
            List<Map<String, Object>> checks = jdbc.queryForList(
                    "SELECT tc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause"
                            + " FROM information_schema.TABLE_CONSTRAINTS tc"
                            + " JOIN information_schema.CHECK_CONSTRAINTS cc"
                            + "   ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME"
                            + " WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.TABLE_NAME = ?"
                            + "   AND tc.CONSTRAINT_TYPE = 'CHECK'",
                    table);
            boolean blockedOk = false;
            List<String> toDrop = new ArrayList<>();
            for (Map<String, Object> chk : checks) {
                String normalized = String.valueOf(chk.get("clause")).replace("\\", "").replace("`", "")
                        .replaceAll("\\s+", " ").toLowerCase();
                if (!normalized.contains("kind in")) continue;
                if (normalized.contains("'blocked'")) {
                    blockedOk = true;
                } else {
                    toDrop.add(String.valueOf(chk.get("name")));
                }
            }
            for (String name : toDrop) {
                jdbc.execute("ALTER TABLE " + table + " DROP CHECK `" + name.replace("`", "``") + "`");
            }
            if (!blockedOk) {
                jdbc.execute("ALTER TABLE " + table + " ADD CONSTRAINT " + constraint
                        + " CHECK (kind IN ('assign', 'review', 'mention', 'change', 'system', 'blocked'))");
            }
            if (!blockedOk || !toDrop.isEmpty()) {
                log.info("migrated {}.kind CHECK (blocked ok={}, dropped={})", table, blockedOk, toDrop);
            }
        }
    }

    /**
     * 已有库的 agent_delegations 建表较早，CHECK 约束里还没有 'completed'（委派完成态）。
     * schema.sql 的 CREATE TABLE IF NOT EXISTS 不会改动旧表，这里检测旧 CHECK 并重建为带 completed 的具名约束；
     * 新库（schema.sql 已包含 completed）与已迁移库都会直接跳过，可重复执行。
     * <p>注意 MySQL 8.0 的 information_schema.CHECK_CONSTRAINTS.CHECK_CLAUSE 会把单引号存成 {@code \'}，
     * 旧实现直接查找 {@code 'completed'} 永远匹配不到，重启后会重复 ADD 同名约束导致启动失败；
     * 这里先去反斜杠归一化，再按「是否包含 completed」决定保留或删除（旧匿名约束一并清掉，避免重复约束）。</p>
     */
    private void migrateAgentDelegationChecks() {
        List<Map<String, Object>> checks = jdbc.queryForList(
                "SELECT tc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause"
                        + " FROM information_schema.TABLE_CONSTRAINTS tc"
                        + " JOIN information_schema.CHECK_CONSTRAINTS cc"
                        + "   ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME"
                        + " WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'agent_delegations'"
                        + "   AND tc.CONSTRAINT_TYPE = 'CHECK'");
        boolean actionOk = false;
        boolean statusOk = false;
        List<String> toDrop = new java.util.ArrayList<>();
        for (Map<String, Object> chk : checks) {
            String clause = String.valueOf(chk.get("clause"));
            String name = String.valueOf(chk.get("name"));
            String normalized = clause.replace("\\", "");
            boolean isAction = normalized.contains("`action`") || normalized.contains(" action ");
            boolean isStatus = normalized.contains("`status`") || normalized.contains(" status ");
            if (!isAction && !isStatus) continue;
            if (normalized.contains("'completed'")) {
                if (isAction) actionOk = true;
                if (isStatus) statusOk = true;
            } else {
                // 旧约束缺少 completed：先收集，循环结束后统一删除（边遍历边改 information_schema 结果更脆弱）
                toDrop.add(name);
            }
        }
        for (String name : toDrop) {
            jdbc.execute("ALTER TABLE agent_delegations DROP CHECK `" + name.replace("`", "``") + "`");
        }
        if (!actionOk) {
            jdbc.execute("ALTER TABLE agent_delegations ADD CONSTRAINT chk_agent_deleg_action"
                    + " CHECK (action IN ('delegated', 'accepted', 'completed', 'returned'))");
        }
        if (!statusOk) {
            jdbc.execute("ALTER TABLE agent_delegations ADD CONSTRAINT chk_agent_deleg_status"
                    + " CHECK (status IN ('pending', 'accepted', 'completed', 'returned', 'cancelled'))");
        }
        if (!actionOk || !statusOk || !toDrop.isEmpty()) {
            log.info("migrated agent_delegations CHECK constraints (action ok={}, status ok={}, dropped={})", actionOk, statusOk, toDrop);
        }
    }

    /**
     * FR-05：资料删除会写入 action='delete' 的审计记录，旧库 audit_log 的 CHECK 还不包含 delete。
     * 新库 schema.sql 已包含；旧库（含 MySQL 生成的 audit_log_chk_1）幂等重建具名约束。
     */
    private void migrateAuditActionCheck() {
        List<Map<String, Object>> checks = jdbc.queryForList(
                "SELECT tc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause"
                        + " FROM information_schema.TABLE_CONSTRAINTS tc"
                        + " JOIN information_schema.CHECK_CONSTRAINTS cc"
                        + "   ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME"
                        + " WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'audit_log'"
                        + "   AND tc.CONSTRAINT_TYPE = 'CHECK'");
        boolean deleteOk = false;
        boolean lifecycleOk = false;
        List<String> toDrop = new ArrayList<>();
        for (Map<String, Object> chk : checks) {
            String normalized = String.valueOf(chk.get("clause")).replace("\\", "").replace("`", "")
                    .replaceAll("\\s+", " ").toLowerCase();
            if (!normalized.contains("action in")) continue;
            boolean lifecycle = normalized.contains("'delete'") && normalized.contains("'cancel'")
                    && normalized.contains("'reopen'");
            if (lifecycle) lifecycleOk = true;
            else {
                if (!normalized.contains("'cancel'") || !normalized.contains("'reopen'")) deleteOk = false;
                toDrop.add(String.valueOf(chk.get("name")));
            }
            if (normalized.contains("'delete'") && !lifecycle) deleteOk = true;
        }
        for (String name : toDrop) {
            jdbc.execute("ALTER TABLE audit_log DROP CHECK `" + name.replace("`", "``") + "`");
        }
        if (!lifecycleOk) {
            jdbc.execute("ALTER TABLE audit_log ADD CONSTRAINT chk_audit_log_action"
                    + " CHECK (action IN ('create', 'update', 'delete', 'accept', 'reject', 'approve', 'block', 'archive', 'cancel', 'reopen', 'login', 'logout'))");
        }
        if (!lifecycleOk || !toDrop.isEmpty()) {
            log.info("migrated audit_log.action CHECK (lifecycle ok={}, delete={}, dropped={})", lifecycleOk, deleteOk, toDrop);
        }
    }

    /**
     * FR-13 指派撤回：旧库 department_assignments 没有撤回/前负责人字段，且 child_item_id 全局唯一。
     * 新库 schema.sql 已含这些列；旧库幂等补列，并把唯一约束收窄为仅“生效中的指派”
     * （生成列在撤回后为 NULL，可保留多条历史并重新指派）。最后补齐新增用户外键。
     */
    private void migrateDepartmentAssignmentColumns() {
        Map<String, String> columns = new LinkedHashMap<>();
        columns.put("previous_owner_id", "VARCHAR(64) NULL");
        columns.put("revoked_at", "VARCHAR(32) NULL");
        columns.put("revoked_by", "VARCHAR(64) NULL");
        columns.put("revoke_reason", "VARCHAR(500) NULL");
        columns.put("active_child_item_id", "VARCHAR(64) GENERATED ALWAYS AS "
                // VIRTUAL 可在旧表上原地增加并建立唯一索引；同结构若用 STORED 会触发表重建，
                // 与既有子事项外键冲突（MySQL 1215 Cannot add foreign key constraint）。
                + "(CASE WHEN revoked_at IS NULL THEN child_item_id ELSE NULL END) VIRTUAL");
        for (Map.Entry<String, String> col : columns.entrySet()) {
            Integer exists = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM information_schema.COLUMNS"
                            + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'department_assignments' AND COLUMN_NAME = ?",
                    Integer.class, col.getKey());
            if (exists == null || exists == 0) {
                jdbc.execute("ALTER TABLE department_assignments ADD COLUMN " + col.getKey() + " " + col.getValue());
                log.info("migrated department_assignments: added {} column", col.getKey());
            }
        }
        // 旧唯一索引可能正被 child_item_id 外键借用来维护索引；先补一条普通历史索引，
        // 再移除旧唯一索引，否则 MySQL 会拒绝删除外键所需的索引。
        Integer historyIndex = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.STATISTICS"
                        + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'department_assignments'"
                        + " AND INDEX_NAME = 'idx_department_assignment_child_history'",
                Integer.class);
        if (historyIndex == null || historyIndex == 0) {
            jdbc.execute("ALTER TABLE department_assignments ADD INDEX idx_department_assignment_child_history (child_item_id, created_at)");
            log.info("migrated department_assignments: added child history index");
        }
        Integer legacyUnique = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.STATISTICS"
                        + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'department_assignments'"
                        + " AND INDEX_NAME = 'uq_department_assignment_child'",
                Integer.class);
        if (legacyUnique != null && legacyUnique > 0) {
            jdbc.execute("ALTER TABLE department_assignments DROP INDEX uq_department_assignment_child");
            log.info("migrated department_assignments: dropped legacy unique child index");
        }
        Integer activeUnique = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.STATISTICS"
                        + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'department_assignments'"
                        + " AND INDEX_NAME = 'uq_department_assignment_active_child'",
                Integer.class);
        if (activeUnique == null || activeUnique == 0) {
            jdbc.execute("ALTER TABLE department_assignments ADD UNIQUE INDEX uq_department_assignment_active_child (active_child_item_id)");
            log.info("migrated department_assignments: added active-child unique index");
        }
        ensureDepartmentAssignmentForeignKey("fk_department_assignments_previous_owner", "previous_owner_id");
        ensureDepartmentAssignmentForeignKey("fk_department_assignments_revoker", "revoked_by");
    }

    private void ensureDepartmentAssignmentForeignKey(String name, String column) {
        Integer exists = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS"
                        + " WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'department_assignments' AND CONSTRAINT_NAME = ?",
                Integer.class, name);
        if (exists == null || exists == 0) {
            jdbc.execute("ALTER TABLE department_assignments ADD CONSTRAINT " + name
                    + " FOREIGN KEY (" + column + ") REFERENCES users(id)");
            log.info("migrated department_assignments: added foreign key {}", name);
        }
    }

    /**
     * 个人 AI 密钥库与项目 AI / AI 员工的可选绑定。新库 schema.sql 已包含；
     * 旧库先幂等补列（保留已有官方与自定义 API 设置），再补 ON DELETE SET NULL 外键。
     */
    private void migrateUserAiKeyColumns() {
        for (String table : new String[]{"project_agents", "ai_settings"}) {
            Integer exists = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM information_schema.COLUMNS"
                            + " WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'user_ai_key_id'",
                    Integer.class, table);
            if (exists == null || exists == 0) {
                jdbc.execute("ALTER TABLE " + table + " ADD COLUMN user_ai_key_id VARCHAR(64) NULL");
                log.info("migrated {}: added user_ai_key_id column", table);
            }
        }
        ensureUserAiKeyForeignKey("fk_project_agents_ai_key", "project_agents");
        ensureUserAiKeyForeignKey("fk_ai_settings_ai_key", "ai_settings");
    }

    private void ensureUserAiKeyForeignKey(String name, String table) {
        Integer exists = jdbc.queryForObject(
                "SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS"
                        + " WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?",
                Integer.class, table, name);
        if (exists == null || exists == 0) {
            jdbc.execute("ALTER TABLE " + table + " ADD CONSTRAINT " + name
                    + " FOREIGN KEY (user_ai_key_id) REFERENCES user_ai_keys(id) ON DELETE SET NULL");
            log.info("migrated {}: added foreign key {}", table, name);
        }
    }

    private void createTriggers() {
        jdbc.execute("DROP TRIGGER IF EXISTS trg_item_dependencies_no_cycle");
        jdbc.execute("DROP TRIGGER IF EXISTS trg_audit_log_no_update");
        jdbc.execute("DROP TRIGGER IF EXISTS trg_audit_log_no_delete");
        jdbc.execute("""
                CREATE TRIGGER trg_item_dependencies_no_cycle BEFORE INSERT ON item_dependencies
                FOR EACH ROW
                BEGIN
                  DECLARE hit INT DEFAULT 0;
                  WITH RECURSIVE reach(id) AS (
                    SELECT depends_on_item_id FROM item_dependencies WHERE item_id = NEW.depends_on_item_id
                    UNION
                    SELECT d.depends_on_item_id FROM item_dependencies d JOIN reach r ON d.item_id = r.id
                  )
                  SELECT COUNT(*) INTO hit FROM reach WHERE id = NEW.item_id;
                  IF hit > 0 THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'item dependency cycle detected';
                  END IF;
                END
                """);
        jdbc.execute("CREATE TRIGGER trg_audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log is append-only: UPDATE is forbidden'");
        jdbc.execute("CREATE TRIGGER trg_audit_log_no_delete BEFORE DELETE ON audit_log FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log is append-only: DELETE is forbidden'");
        log.info("integrity triggers ready");
    }

    private void seedIfEmpty() throws Exception {
        Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM users", Integer.class);
        if (n != null && n > 0) return;

        Map<String, List<Map<String, Object>>> data;
        TypeReference<Map<String, List<Map<String, Object>>>> type = new TypeReference<>() {};
        try (InputStream in = new ClassPathResource("db/seed-data.json").getInputStream()) {
            data = Json.M.readValue(in, type);
        }
        int total = 0;
        for (String table : SEED_TABLES) {
            List<Map<String, Object>> rows = data.get(table);
            if (rows == null || rows.isEmpty()) continue;
            List<String> cols = new ArrayList<>(rows.get(0).keySet());
            String colSql = String.join(", ", cols.stream().map(c -> "`" + c + "`").toList());
            String qs = String.join(", ", Collections.nCopies(cols.size(), "?"));
            String sql = "INSERT INTO `" + table + "` (" + colSql + ") VALUES (" + qs + ")";
            for (Map<String, Object> row : rows) {
                Object[] args = cols.stream().map(c -> {
                    Object v = row.get(c);
                    return v instanceof Boolean b ? (b ? 1 : 0) : v;
                }).toArray();
                jdbc.update(sql, args);
                total++;
            }
        }
        log.info("seeded {} rows", total);
    }
}
