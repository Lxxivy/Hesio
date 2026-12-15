package com.hesio.api.ai;

import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Project-level AI extraction settings: provider (official | custom OpenAI-compatible API),
 * automatic interval, and the AES-GCM encrypted custom API key.
 */
@Service
public class AiSettingsService {
    public static final int MIN_INTERVAL_MINUTES = 1;
    public static final int MAX_INTERVAL_MINUTES = 1440;
    public static final int DEFAULT_INTERVAL_MINUTES = 30;
    public static final List<Integer> INTERVAL_OPTIONS = List.of(15, 30, 60, 120, 360, 1440);

    public record ResolvedProvider(String provider, String baseUrl, String model, String apiKey) {}

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final AiCrypto crypto;
    private final AiClient client;

    @Value("${hesio.ai.official.base-url:https://api.deepseek.com/v1}")
    private String officialBaseUrl;

    @Value("${hesio.ai.official.api-key:}")
    private String officialApiKey;

    @Value("${hesio.ai.official.model:deepseek-chat}")
    private String officialModel;

    public AiSettingsService(JdbcTemplate jdbc, AuditService audit, AiCrypto crypto, AiClient client) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.crypto = crypto;
        this.client = client;
    }

    public String officialBaseUrl() {
        String v = trimToNull(officialBaseUrl);
        return v == null ? "https://api.deepseek.com/v1" : stripSlash(v);
    }

    public String officialModel() {
        String v = trimToNull(officialModel);
        return v == null ? "deepseek-chat" : v;
    }

    public String officialApiKey() {
        return officialApiKey == null ? "" : officialApiKey.trim();
    }

    public boolean officialConfigured() {
        return !officialApiKey().isEmpty();
    }

    public Map<String, Object> settingsRow(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM ai_settings WHERE project_id = ?", projectId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    /** Public (masked) settings view; never returns the plaintext API key. */
    public Map<String, Object> getSettingsDto(String projectId) {
        Map<String, Object> row = settingsRow(projectId);
        boolean hasRow = row != null;
        String provider = hasRow ? Json.str(row.get("provider")) : "official";
        boolean autoEnabled = hasRow && Json.bool(row.get("auto_enabled"));
        int interval = hasRow ? Json.integer(row.get("interval_minutes"), DEFAULT_INTERVAL_MINUTES) : DEFAULT_INTERVAL_MINUTES;
        String baseUrl = hasRow ? Json.str(row.get("base_url")) : null;
        String model = hasRow ? Json.str(row.get("model")) : null;
        String keyPlain = hasRow ? crypto.decrypt(Json.str(row.get("api_key_enc"))) : null;

        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("projectId", projectId);
        m.put("provider", provider == null ? "official" : provider);
        m.put("autoEnabled", autoEnabled);
        m.put("intervalMinutes", interval);
        m.put("baseUrl", baseUrl == null ? "" : baseUrl);
        m.put("model", model == null ? "" : model);
        m.put("hasApiKey", keyPlain != null && !keyPlain.isEmpty());
        m.put("apiKeyMasked", AiCrypto.mask(keyPlain));
        m.put("updatedBy", hasRow ? row.get("updated_by") : null);
        m.put("updatedAt", hasRow ? row.get("updated_at") : null);
        m.put("lastRunAt", hasRow ? row.get("last_run_at") : null);
        m.put("lastRunStatus", hasRow ? row.get("last_run_status") : null);
        m.put("lastError", hasRow ? row.get("last_error") : null);

        LinkedHashMap<String, Object> official = new LinkedHashMap<>();
        official.put("configured", officialConfigured());
        official.put("model", officialModel());
        official.put("baseUrl", officialBaseUrl());
        m.put("official", official);

        LinkedHashMap<String, Object> limits = new LinkedHashMap<>();
        limits.put("minIntervalMinutes", MIN_INTERVAL_MINUTES);
        limits.put("maxIntervalMinutes", MAX_INTERVAL_MINUTES);
        limits.put("intervalOptions", INTERVAL_OPTIONS);
        m.put("limits", limits);
        return m;
    }

    public ResolvedProvider resolveProvider(Map<String, Object> settingsRow) {
        String provider = settingsRow == null ? "official" : Json.str(settingsRow.get("provider"));
        if ("custom".equals(provider)) {
            String baseUrl = trimToNull(settingsRow.get("base_url"));
            return new ResolvedProvider("custom", baseUrl == null ? null : stripSlash(baseUrl),
                    trimToNull(settingsRow.get("model")),
                    crypto.decrypt(Json.str(settingsRow.get("api_key_enc"))));
        }
        return new ResolvedProvider("official", officialBaseUrl(), officialModel(), officialApiKey());
    }

    public static boolean isConfigured(ResolvedProvider p) {
        return p != null && notBlank(p.apiKey()) && notBlank(p.baseUrl()) && notBlank(p.model());
    }

    public static String notConfiguredMessage(ResolvedProvider p) {
        if (p != null && "custom".equals(p.provider())) {
            return "自定义 API 配置不完整，请在 AI 设置中补全 Base URL、模型与 API Key";
        }
        return "官方 AI 尚未配置，请联系管理员设置 HESIO_AI_OFFICIAL_API_KEY，或改用自定义 API";
    }

    public Map<String, Object> saveSettings(Map<String, Object> project, AuthUser actor, Map<String, Object> body, String ip) {
        String projectId = Json.str(project.get("id"));
        Map<String, Object> before = getSettingsDto(projectId);
        Map<String, Object> row = settingsRow(projectId);

        String provider = row == null ? "official" : Json.str(row.get("provider"));
        boolean autoEnabled = row != null && Json.bool(row.get("auto_enabled"));
        int interval = row == null ? DEFAULT_INTERVAL_MINUTES : Json.integer(row.get("interval_minutes"), DEFAULT_INTERVAL_MINUTES);
        String baseUrl = row == null ? null : Json.str(row.get("base_url"));
        String model = row == null ? null : Json.str(row.get("model"));
        String enc = row == null ? null : Json.str(row.get("api_key_enc"));
        String plain = crypto.decrypt(enc);

        if (body.containsKey("provider")) {
            String p = body.get("provider") == null ? null : String.valueOf(body.get("provider")).trim();
            if (!"official".equals(p) && !"custom".equals(p)) throw ApiException.badRequest("provider 只能是 official 或 custom");
            provider = p;
        }
        if (body.containsKey("autoEnabled")) {
            Object v = body.get("autoEnabled");
            if (!(v instanceof Boolean) && !(v instanceof String) && !(v instanceof Number)) {
                throw ApiException.badRequest("autoEnabled 必须是布尔值");
            }
            autoEnabled = Json.bool(v);
        }
        if (body.containsKey("intervalMinutes")) {
            Integer n = Json.intOrNull(body.get("intervalMinutes"));
            if (n == null || n < MIN_INTERVAL_MINUTES || n > MAX_INTERVAL_MINUTES) {
                throw ApiException.badRequest("总结间隔需为 " + MIN_INTERVAL_MINUTES + "–" + MAX_INTERVAL_MINUTES + " 分钟的整数");
            }
            interval = n;
        }
        if (body.containsKey("baseUrl")) {
            String v = trimToNull(body.get("baseUrl"));
            if (v != null && !(v.startsWith("http://") || v.startsWith("https://"))) {
                throw ApiException.badRequest("Base URL 必须以 http:// 或 https:// 开头");
            }
            if (v != null && v.length() > 500) throw ApiException.badRequest("Base URL 过长（最多 500 字符）");
            baseUrl = v;
        }
        if (body.containsKey("model")) {
            String v = trimToNull(body.get("model"));
            if (v != null && v.length() > 200) throw ApiException.badRequest("模型名称过长（最多 200 字符）");
            model = v;
        }
        if (body.containsKey("apiKey")) {
            Object kv = body.get("apiKey");
            String v = kv == null ? "" : String.valueOf(kv).trim();
            if (v.isEmpty()) {
                plain = null;
                enc = null;
            } else {
                if (v.length() > 500) throw ApiException.badRequest("API Key 过长");
                plain = v;
                enc = crypto.encrypt(v);
            }
        }
        if (baseUrl != null) baseUrl = stripSlash(baseUrl);
        if ("custom".equals(provider)) {
            if (baseUrl == null || baseUrl.isEmpty()) throw ApiException.badRequest("请填写自定义 API 的 Base URL");
            if (model == null || model.isEmpty()) throw ApiException.badRequest("请填写自定义 API 的模型名称");
            if (plain == null || plain.isEmpty()) throw ApiException.badRequest("请填写自定义 API 的 API Key");
        }

        String now = Ids.nowIso();
        String storedBase = baseUrl == null ? null : (baseUrl.length() > 500 ? baseUrl.substring(0, 500) : baseUrl);
        if (row == null) {
            jdbc.update("INSERT INTO ai_settings (project_id, provider, auto_enabled, interval_minutes, base_url, model, api_key_enc, "
                            + "updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    projectId, provider, autoEnabled ? 1 : 0, interval, storedBase, model, enc, actor.id, now, now);
        } else {
            jdbc.update("UPDATE ai_settings SET provider = ?, auto_enabled = ?, interval_minutes = ?, base_url = ?, model = ?, "
                            + "api_key_enc = ?, updated_by = ?, updated_at = ? WHERE project_id = ?",
                    provider, autoEnabled ? 1 : 0, interval, storedBase, model, enc, actor.id, now, projectId);
        }

        Map<String, Object> after = getSettingsDto(projectId);
        String name = Json.str(project.get("name"));
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "update", "AI 设置 · " + (name == null ? projectId : name))
                        .target("ai_settings", projectId, "AI 设置 · " + name).project(projectId).ip(ip),
                "更新 AI 提取设置", before, after, null);
        return after;
    }

    /**
     * Validate connectivity for the given (possibly unsaved) provider configuration.
     * Owner-only; the endpoint enforces that before calling this method.
     */
    public Map<String, Object> testProvider(Map<String, Object> project, Map<String, Object> body, AuthUser actor) {
        String projectId = Json.str(project.get("id"));
        Map<String, Object> row = settingsRow(projectId);
        ResolvedProvider saved = resolveProvider(row);

        String provider = body.get("provider") == null ? saved.provider() : String.valueOf(body.get("provider")).trim();
        if (!"official".equals(provider) && !"custom".equals(provider)) throw ApiException.badRequest("provider 只能是 official 或 custom");

        ResolvedProvider cfg;
        if ("custom".equals(provider)) {
            String baseUrl = trimToNull(body.get("baseUrl"));
            if (baseUrl == null) baseUrl = row == null ? null : trimToNull(row.get("base_url"));
            String model = trimToNull(body.get("model"));
            if (model == null) model = row == null ? null : trimToNull(row.get("model"));
            String plain = trimToNull(body.get("apiKey"));
            if (plain == null) plain = crypto.decrypt(row == null ? null : Json.str(row.get("api_key_enc")));
            if (baseUrl != null && !(baseUrl.startsWith("http://") || baseUrl.startsWith("https://"))) {
                throw ApiException.badRequest("Base URL 必须以 http:// 或 https:// 开头");
            }
            cfg = new ResolvedProvider("custom", baseUrl == null ? null : stripSlash(baseUrl), model, plain);
            if (!isConfigured(cfg)) throw ApiException.badRequest("请先填写完整的 Base URL、模型与 API Key 再测试连接");
        } else {
            cfg = new ResolvedProvider("official", officialBaseUrl(), officialModel(), officialApiKey());
            if (!isConfigured(cfg)) throw ApiException.of(400, "ai_not_configured", "官方 AI 尚未配置，请联系管理员设置 HESIO_AI_OFFICIAL_API_KEY，或改用自定义 API");
        }

        long started = System.currentTimeMillis();
        try {
            AiClient.ChatResult res = client.chat(cfg.baseUrl(), cfg.apiKey(), cfg.model(),
                    "You are a connectivity probe. Reply with exactly: pong", "ping", 8, 30);
            LinkedHashMap<String, Object> out = new LinkedHashMap<>();
            out.put("ok", true);
            out.put("provider", cfg.provider());
            out.put("model", cfg.model());
            out.put("latencyMs", (int) Math.min(Integer.MAX_VALUE, System.currentTimeMillis() - started));
            out.put("reply", res.content.trim().length() > 40 ? res.content.trim().substring(0, 40) : res.content.trim());
            return out;
        } catch (AiClient.AiCallException e) {
            throw new ApiException(e.status, e.code, e.getMessage());
        }
    }

    private static String trimToNull(Object v) {
        if (v == null) return null;
        String s = String.valueOf(v).trim();
        return s.isEmpty() ? null : s;
    }

    private static boolean notBlank(String v) {
        return v != null && !v.trim().isEmpty();
    }

    private static String stripSlash(String v) {
        String s = v.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }
}
