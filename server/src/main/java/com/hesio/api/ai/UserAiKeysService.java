package com.hesio.api.ai;

import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 个人 AI 密钥库：每个人类账号可以保存多条命名的 OpenAI 兼容服务配置。
 *
 * <p>密钥只以 AES-256-GCM 密文保存，任何列表/详情都只返回掩码。项目 AI 设置与
 * AI 协作成员绑定的是密钥 ID，不复制明文或密文，因此吊销/改名会立即生效。</p>
 */
@Service
public class UserAiKeysService {
    public static final int MAX_NAME_LENGTH = 80;
    private static final int MAX_BASE_URL_LENGTH = 500;
    private static final int MAX_MODEL_LENGTH = 200;
    private static final int MAX_API_KEY_LENGTH = 500;

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final AiCrypto crypto;

    public UserAiKeysService(JdbcTemplate jdbc, AuditService audit, AiCrypto crypto) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.crypto = crypto;
    }

    public Map<String, Object> list(AuthUser actor) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM user_ai_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC", actor.id);
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) items.add(toDto(row));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", items);
        return out;
    }

    public Map<String, Object> create(AuthUser actor, Map<String, Object> body) {
        String name = requireName(body.get("name"), true);
        String baseUrl = normalizeBaseUrl(body.get("baseUrl"));
        String model = requireModel(body.get("model"), true);
        String plain = readPlainKey(body.get("apiKey"), true);
        if (nameTaken(actor.id, name, null)) throw duplicateName(name);

        String id = Ids.newId("ai-key");
        String now = Ids.nowIso();
        try {
            jdbc.update("INSERT INTO user_ai_keys (id, user_id, name, base_url, model, api_key_enc, created_at, updated_at)"
                            + " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    id, actor.id, name, baseUrl, model, crypto.encrypt(plain), now, now);
        } catch (DuplicateKeyException e) {
            throw duplicateName(name);
        }
        audit.record(AuditEntry.of(actor.id, actor.name, "create", "新增个人 AI 密钥：" + name)
                .target("user_ai_key", id, name).detail("模型=" + model + "；密钥仅保存密文"));
        return toDto(findRow(id));
    }

    public Map<String, Object> update(AuthUser actor, String keyId, Map<String, Object> body) {
        Map<String, Object> row = requireOwnedRow(actor.id, keyId);
        String name = requireName(body.containsKey("name") ? body.get("name") : row.get("name"), false);
        String baseUrl = body.containsKey("baseUrl") ? normalizeBaseUrl(body.get("baseUrl")) : normalizeBaseUrl(row.get("base_url"));
        String model = requireModel(body.containsKey("model") ? body.get("model") : row.get("model"), false);
        String enc = Json.str(row.get("api_key_enc"));
        String plain = readPlainKey(body.get("apiKey"), false);
        if (plain != null) enc = crypto.encrypt(plain);
        if (nameTaken(actor.id, name, keyId)) throw duplicateName(name);

        try {
            jdbc.update("UPDATE user_ai_keys SET name = ?, base_url = ?, model = ?, api_key_enc = ?, updated_at = ?"
                            + " WHERE id = ? AND user_id = ?",
                    name, baseUrl, model, enc, Ids.nowIso(), keyId, actor.id);
        } catch (DuplicateKeyException e) {
            throw duplicateName(name);
        }
        audit.record(AuditEntry.of(actor.id, actor.name, "update", "更新个人 AI 密钥：" + name)
                .target("user_ai_key", keyId, name)
                .detail("模型=" + model + (plain == null ? "；未更换密钥" : "；已更新加密密钥")));
        return toDto(findRow(keyId));
    }

    @Transactional
    public Map<String, Object> delete(AuthUser actor, String keyId) {
        Map<String, Object> row = requireOwnedRow(actor.id, keyId);
        String name = Json.str(row.get("name"));
        Integer projectSettings = jdbc.queryForObject(
                "SELECT COUNT(*) FROM ai_settings WHERE user_ai_key_id = ?", Integer.class, keyId);
        Integer agents = jdbc.queryForObject(
                "SELECT COUNT(*) FROM project_agents WHERE user_ai_key_id = ?", Integer.class, keyId);
        int uses = (projectSettings == null ? 0 : projectSettings) + (agents == null ? 0 : agents);
        if (uses > 0) {
            throw ApiException.of(409, "ai_key_in_use",
                    "「" + name + "」正在被 " + uses + " 处 AI 设置或 AI 成员使用，请先更换后再删除");
        }
        jdbc.update("DELETE FROM user_ai_keys WHERE id = ? AND user_id = ?", keyId, actor.id);
        audit.record(AuditEntry.of(actor.id, actor.name, "delete", "删除个人 AI 密钥：" + name)
                .target("user_ai_key", keyId, name).detail("已从个人密钥库移除密文"));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("id", keyId);
        return out;
    }

    /** 项目/AI 成员保存绑定时校验归属：只能绑定当前账号自己的密钥。 */
    public boolean isOwnedBy(String userId, String keyId) {
        if (keyId == null || keyId.isBlank()) return false;
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM user_ai_keys WHERE id = ? AND user_id = ?", Integer.class, keyId, userId);
        return count != null && count > 0;
    }

    /** 内部使用：只按 ID 取整行（含密文），不得直接返回给前端。 */
    public Map<String, Object> findRow(String keyId) {
        if (keyId == null || keyId.isBlank()) return null;
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM user_ai_keys WHERE id = ?", keyId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public String decrypt(Map<String, Object> keyRow) {
        return keyRow == null ? null : crypto.decrypt(Json.str(keyRow.get("api_key_enc")));
    }

    public static String stripSlash(String value) {
        String s = value.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private Map<String, Object> requireOwnedRow(String userId, String keyId) {
        Map<String, Object> row = findRow(keyId);
        if (row == null || !userId.equals(Json.str(row.get("user_id")))) {
            throw ApiException.of(404, "ai_key_not_found", "个人 AI 密钥不存在或无权访问");
        }
        return row;
    }

    private Map<String, Object> toDto(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("name", row.get("name"));
        m.put("baseUrl", row.get("base_url"));
        m.put("model", row.get("model"));
        String plain = decrypt(row);
        m.put("apiKeyMasked", AiCrypto.mask(plain));
        m.put("hasApiKey", plain != null && !plain.isEmpty());
        m.put("createdAt", row.get("created_at"));
        m.put("updatedAt", row.get("updated_at"));
        return m;
    }

    private boolean nameTaken(String userId, String name, String excludeId) {
        Integer n = excludeId == null
                ? jdbc.queryForObject("SELECT COUNT(*) FROM user_ai_keys WHERE user_id = ? AND name = ?",
                Integer.class, userId, name)
                : jdbc.queryForObject("SELECT COUNT(*) FROM user_ai_keys WHERE user_id = ? AND name = ? AND id <> ?",
                Integer.class, userId, name, excludeId);
        return n != null && n > 0;
    }

    private static ApiException duplicateName(String name) {
        return ApiException.of(409, "ai_key_name_exists", "已有名为「" + name + "」的个人密钥，请换一个名称");
    }

    private static String requireName(Object raw, boolean creating) {
        String value = raw == null ? "" : String.valueOf(raw).trim();
        if (value.isEmpty()) {
            if (creating) throw ApiException.badRequest("请填写密钥名称，例如「DeepSeek 个人」");
            throw ApiException.badRequest("密钥名称不能为空");
        }
        if (value.length() > MAX_NAME_LENGTH) {
            throw ApiException.badRequest("密钥名称不能超过 " + MAX_NAME_LENGTH + " 个字符");
        }
        if (value.codePoints().anyMatch(Character::isISOControl)) {
            throw ApiException.badRequest("密钥名称不能包含控制字符");
        }
        return value;
    }

    private static String normalizeBaseUrl(Object raw) {
        String value = raw == null ? "" : String.valueOf(raw).trim();
        if (value.isEmpty()) throw ApiException.badRequest("请填写服务地址 Base URL");
        if (!(value.startsWith("http://") || value.startsWith("https://"))) {
            throw ApiException.badRequest("Base URL 必须以 http:// 或 https:// 开头");
        }
        if (value.length() > MAX_BASE_URL_LENGTH) {
            throw ApiException.badRequest("Base URL 过长（最多 " + MAX_BASE_URL_LENGTH + " 字符）");
        }
        String normalized = stripSlash(value);
        if (normalized.isEmpty() || normalized.endsWith(":")) throw ApiException.badRequest("Base URL 格式不正确");
        return normalized;
    }

    private static String requireModel(Object raw, boolean creating) {
        String value = raw == null ? "" : String.valueOf(raw).trim();
        if (value.isEmpty()) {
            if (creating) throw ApiException.badRequest("请填写模型名称，例如 deepseek-chat");
            throw ApiException.badRequest("模型名称不能为空");
        }
        if (value.length() > MAX_MODEL_LENGTH) {
            throw ApiException.badRequest("模型名称过长（最多 " + MAX_MODEL_LENGTH + " 字符）");
        }
        return value;
    }

    /** 返回新的明文密钥；编辑时留空表示保留原密钥。 */
    private static String readPlainKey(Object raw, boolean creating) {
        String value = raw == null ? "" : String.valueOf(raw).trim();
        if (value.isEmpty()) {
            if (creating) throw ApiException.badRequest("请填写 API Key");
            return null;
        }
        if (value.length() > MAX_API_KEY_LENGTH) throw ApiException.badRequest("API Key 过长");
        return value;
    }
}
