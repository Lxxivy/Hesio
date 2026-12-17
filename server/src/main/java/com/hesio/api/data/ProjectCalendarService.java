package com.hesio.api.data;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Project calendar export (RFC 5545): all non-cancelled items with a valid due date.
 * Read-only and available to every project member, including viewers.
 */
@Service
public class ProjectCalendarService {
    private static final DateTimeFormatter ICS_DATE = DateTimeFormatter.BASIC_ISO_DATE;
    private static final DateTimeFormatter ICS_STAMP =
            DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);
    private static final Map<String, String> STATUS_LABELS = Map.of(
            "draft", "草稿", "todo", "待办", "doing", "进行中", "review", "待验收", "done", "已完成");
    private static final Map<String, String> TYPE_LABELS = Map.of(
            "task", "任务", "milestone", "里程碑", "decision", "决策", "issue", "问题");

    private final JdbcTemplate jdbc;

    public ProjectCalendarService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** scope = all (all non-cancelled states) or open (exclude done). */
    public String build(String projectId, String projectName, String scope) {
        String sql = "SELECT i.id, i.code, i.title, i.type, i.status, i.due_date, i.description, "
                + "o.name AS owner_name, s.name AS stage_name "
                + "FROM items i LEFT JOIN users o ON o.id = i.owner_id "
                + "LEFT JOIN stages s ON s.id = i.stage_id "
                + "WHERE i.project_id = ? AND i.status <> 'cancelled' "
                + "ORDER BY i.due_date IS NULL, i.due_date ASC, i.position ASC, i.code ASC";
        List<Map<String, Object>> rows = jdbc.queryForList(sql, projectId);
        boolean openOnly = "open".equals(scope);
        String now = ICS_STAMP.format(Instant.now());
        StringBuilder out = new StringBuilder();

        addLine(out, "BEGIN:VCALENDAR");
        addLine(out, "VERSION:2.0");
        addLine(out, "PRODID:-//Hesio//Project Calendar//ZH-CN");
        addLine(out, "CALSCALE:GREGORIAN");
        addLine(out, "METHOD:PUBLISH");
        addLine(out, "X-WR-CALNAME:" + escapeText(projectName == null || projectName.isBlank() ? "Hesio 项目" : projectName));

        for (Map<String, Object> row : rows) {
            String status = text(row.get("status"));
            if (openOnly && "done".equals(status)) continue;
            LocalDate due;
            try {
                due = LocalDate.parse(text(row.get("due_date")).trim());
            } catch (DateTimeParseException e) {
                continue;
            }
            String code = text(row.get("code"));
            String title = text(row.get("title"));
            String ownerName = text(row.get("owner_name")).trim();
            String stageName = text(row.get("stage_name")).trim();
            String type = text(row.get("type"));
            String description = text(row.get("description")).trim();

            List<String> details = new ArrayList<>();
            details.add("状态：" + STATUS_LABELS.getOrDefault(status, status));
            details.add("类型：" + TYPE_LABELS.getOrDefault(type, type));
            if (!ownerName.isEmpty()) details.add("负责人：" + ownerName);
            if (!stageName.isEmpty()) details.add("阶段：" + stageName);
            if (!description.isEmpty()) {
                details.add("");
                details.add(description);
            }

            addLine(out, "BEGIN:VEVENT");
            addLine(out, "UID:hesio-item-" + text(row.get("id")) + "@hesio.local");
            addLine(out, "DTSTAMP:" + now);
            addLine(out, "DTSTART;VALUE=DATE:" + ICS_DATE.format(due));
            addLine(out, "DTEND;VALUE=DATE:" + ICS_DATE.format(due.plusDays(1)));
            addLine(out, "SUMMARY:" + escapeText(code + " · " + title));
            addLine(out, "DESCRIPTION:" + escapeText(String.join("\n", details)));
            addLine(out, "X-HESIO-STATUS:" + status);
            addLine(out, "STATUS:CONFIRMED");
            addLine(out, "END:VEVENT");
        }

        addLine(out, "END:VCALENDAR");
        return out.toString();
    }

    /** RFC 5545 TEXT escaping: backslash, semicolon, comma and embedded line breaks. */
    static String escapeText(String raw) {
        String s = raw == null ? "" : raw.replace("\r\n", "\n").replace('\r', '\n');
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\' -> out.append("\\\\");
                case ';' -> out.append("\\;");
                case ',' -> out.append("\\,");
                case '\n' -> out.append("\\n");
                default -> {
                    if (c == '\t' || c >= 0x20) out.append(c);
                }
            }
        }
        return out.toString();
    }

    /**
     * Fold a content line to at most 75 UTF-8 octets on the first physical line and
     * 74 on continuation lines (the leading space counts toward the 75-octet limit).
     * Never splits a Unicode code point or combines transport CRLFs in the input.
     */
    static String foldLine(String line) {
        if (line.getBytes(StandardCharsets.UTF_8).length <= 75) return line;
        StringBuilder out = new StringBuilder();
        StringBuilder current = new StringBuilder();
        int octets = 0;
        int limit = 75;
        for (int i = 0; i < line.length(); ) {
            int cp = line.codePointAt(i);
            String ch = new String(Character.toChars(cp));
            int len = ch.getBytes(StandardCharsets.UTF_8).length;
            if (octets + len > limit) {
                out.append(current).append("\r\n ");
                current.setLength(0);
                octets = 0;
                limit = 74;
            }
            current.append(ch);
            octets += len;
            i += Character.charCount(cp);
        }
        out.append(current);
        return out.toString();
    }

    private static void addLine(StringBuilder out, String line) {
        out.append(foldLine(line)).append("\r\n");
    }

    private static String text(Object value) {
        return value == null ? "" : String.valueOf(value);
    }
}
