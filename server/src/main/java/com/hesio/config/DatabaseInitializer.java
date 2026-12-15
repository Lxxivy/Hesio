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
            "users", "projects", "stages", "project_members", "items", "item_dependencies",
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
        createTriggers();
        if (seedEnabled) seedIfEmpty();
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
