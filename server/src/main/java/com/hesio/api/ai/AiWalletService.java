package com.hesio.api.ai;

import com.hesio.common.ApiException;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Official-AI credits wallet (the paid surface of Hesio AI extraction).
 *
 * <ul>
 *   <li>Free plan: a one-off {@code free-credits} grant (default 20).</li>
 *   <li>Pro plan: ¥{pro-price}/month, {@code pro-credits} (default 300) per 30 days, renewed automatically on expiry.</li>
 *   <li>Each successful official-AI extraction consumes one credit; custom-API extraction costs none.</li>
 * </ul>
 * Checkout runs in demo mode ({@code hesio.ai.billing.demo-checkout=true}) until a real payment
 * gateway is wired in: subscribing credits the quota immediately and records a ledger entry.
 */
@Service
public class AiWalletService {
    private static final int PERIOD_DAYS = 30;

    private final JdbcTemplate jdbc;
    private final AiSettingsService settings;

    @Value("${hesio.ai.billing.free-credits:20}")
    private int freeCredits;

    @Value("${hesio.ai.billing.pro-credits:300}")
    private int proCredits;

    @Value("${hesio.ai.billing.pro-price:39}")
    private int proPrice;

    @Value("${hesio.ai.billing.demo-checkout:true}")
    private boolean demoCheckout;

    public AiWalletService(JdbcTemplate jdbc, AiSettingsService settings) {
        this.jdbc = jdbc;
        this.settings = settings;
    }

    public Map<String, Object> walletRow(String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM ai_wallets WHERE user_id = ?", userId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private Map<String, Object> ensureWallet(String userId) {
        Map<String, Object> w = walletRow(userId);
        if (w == null) {
            String now = Ids.nowIso();
            jdbc.update("INSERT INTO ai_wallets (user_id, plan, credits, period_start, period_end, created_at, updated_at) "
                    + "VALUES (?, 'free', ?, NULL, NULL, ?, ?)", userId, freeCredits, now, now);
            addLedger(userId, freeCredits, freeCredits, "free_grant", null, null,
                    "新用户赠送 " + freeCredits + " 次官方 AI 分析额度", now);
            w = walletRow(userId);
        }
        if (w != null && "pro".equals(Json.str(w.get("plan"))) && w.get("period_end") != null) {
            Instant end = null;
            try {
                end = Instant.parse(String.valueOf(w.get("period_end")));
            } catch (Exception ignored) {
                // unparseable period_end: fall through, treat as not expired
            }
            if (end != null && end.isBefore(Instant.now())) {
                int oldCredits = Json.integer(w.get("credits"), 0);
                String now = Ids.nowIso();
                String newEnd = Instant.now().plus(PERIOD_DAYS, ChronoUnit.DAYS).toString();
                jdbc.update("UPDATE ai_wallets SET credits = ?, period_start = ?, period_end = ?, updated_at = ? WHERE user_id = ?",
                        proCredits, now, newEnd, now, userId);
                addLedger(userId, proCredits - oldCredits, proCredits, "renew", null, null,
                        "专业版月度额度自动续期", now);
                w = walletRow(userId);
            }
        }
        return w;
    }

    public synchronized Map<String, Object> getWallet(String userId) {
        return toDto(ensureWallet(userId));
    }

    /** Current credit balance without charging anything (creates the wallet on first call). */
    public synchronized int peekCredits(String userId) {
        return Json.integer(ensureWallet(userId).get("credits"), 0);
    }

    /**
     * Charge one official-AI credit after a successful extraction. Throws 402 when exhausted.
     * Callers should {@link #peekCredits(String)} before invoking the provider so a zero balance
     * never reaches the upstream.
     */
    public synchronized int consumeCredit(String userId, String projectId, String runId, String note) {
        Map<String, Object> w = ensureWallet(userId);
        int credits = Json.integer(w.get("credits"), 0);
        if (credits <= 0) {
            throw new ApiException(402, "ai_quota_exhausted", "官方 AI 额度已用完，请开通专业版或改用自定义 API");
        }
        int next = credits - 1;
        String now = Ids.nowIso();
        jdbc.update("UPDATE ai_wallets SET credits = ?, updated_at = ? WHERE user_id = ?", next, now, userId);
        addLedger(userId, -1, next, "consume", projectId, runId, note, now);
        return next;
    }

    /** Demo checkout: subscribe or renew the Pro plan (adds pro-credits and extends by 30 days). */
    public synchronized Map<String, Object> subscribe(String userId, String plan) {
        if (!"pro".equals(plan)) throw ApiException.badRequest("仅支持开通专业版（plan=pro）");
        if (!demoCheckout) throw new ApiException(501, "checkout_disabled", "在线支付尚未接入，请联系管理员开通专业版");
        Map<String, Object> w = ensureWallet(userId);
        boolean alreadyPro = "pro".equals(Json.str(w.get("plan")));
        String now = Ids.nowIso();
        String start = alreadyPro && w.get("period_start") != null ? String.valueOf(w.get("period_start")) : now;
        Instant base = Instant.now();
        if (alreadyPro && w.get("period_end") != null) {
            try {
                Instant cur = Instant.parse(String.valueOf(w.get("period_end")));
                if (cur.isAfter(base)) base = cur;
            } catch (Exception ignored) {
                // keep base = now
            }
        }
        String end = base.plus(PERIOD_DAYS, ChronoUnit.DAYS).toString();
        int credits = Json.integer(w.get("credits"), 0) + proCredits;
        jdbc.update("UPDATE ai_wallets SET plan = 'pro', credits = ?, period_start = ?, period_end = ?, updated_at = ? WHERE user_id = ?",
                credits, start, end, now, userId);
        addLedger(userId, proCredits, credits, "subscribe", null, null,
                (alreadyPro ? "续费专业版" : "开通专业版") + "（演示环境模拟支付，¥" + proPrice + "/月）", now);
        return toDto(walletRow(userId));
    }

    private void addLedger(String userId, int delta, int balanceAfter, String reason, String projectId, String runId,
                           String note, String createdAt) {
        jdbc.update("INSERT INTO ai_credit_ledger (id, user_id, delta, balance_after, reason, project_id, run_id, note, created_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                Ids.newId("ail"), userId, delta, balanceAfter, reason, projectId, runId,
                note == null ? null : (note.length() > 480 ? note.substring(0, 480) : note), createdAt);
    }

    private static String reasonLabel(String reason) {
        if (reason == null) return "额度变动";
        return switch (reason) {
            case "free_grant" -> "新用户赠送";
            case "subscribe" -> "开通 / 续费专业版";
            case "renew" -> "月度自动续期";
            case "consume" -> "官方 AI 分析";
            default -> reason;
        };
    }

    private Map<String, Object> ledgerDto(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("delta", Json.integer(row.get("delta"), 0));
        m.put("balanceAfter", Json.integer(row.get("balance_after"), 0));
        m.put("reason", row.get("reason"));
        m.put("reasonLabel", reasonLabel(Json.str(row.get("reason"))));
        m.put("note", row.get("note"));
        m.put("projectId", row.get("project_id"));
        m.put("runId", row.get("run_id"));
        m.put("createdAt", row.get("created_at"));
        return m;
    }

    public Map<String, Object> toDto(Map<String, Object> w) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        String plan = w == null ? "free" : Json.str(w.get("plan"));
        if (plan == null) plan = "free";
        int credits = w == null ? 0 : Json.integer(w.get("credits"), 0);
        m.put("userId", w == null ? null : w.get("user_id"));
        m.put("plan", plan);
        m.put("planName", "pro".equals(plan) ? "专业版" : "免费体验");
        m.put("credits", credits);
        m.put("price", proPrice);
        m.put("monthlyCredits", "pro".equals(plan) ? proCredits : freeCredits);
        m.put("periodStart", w == null ? null : w.get("period_start"));
        m.put("periodEnd", w == null ? null : w.get("period_end"));
        m.put("autoRenew", "pro".equals(plan));
        m.put("demoCheckout", demoCheckout);
        m.put("freeCredits", freeCredits);
        m.put("proCredits", proCredits);

        List<Map<String, Object>> ledgerRows = w == null ? List.of()
                : jdbc.queryForList("SELECT * FROM ai_credit_ledger WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20",
                String.valueOf(w.get("user_id")));
        List<Map<String, Object>> ledger = new ArrayList<>();
        for (Map<String, Object> row : ledgerRows) ledger.add(ledgerDto(row));
        m.put("ledger", ledger);

        List<Map<String, Object>> plans = new ArrayList<>();
        LinkedHashMap<String, Object> free = new LinkedHashMap<>();
        free.put("id", "free");
        free.put("name", "免费体验");
        free.put("price", 0);
        free.put("credits", freeCredits);
        free.put("periodLabel", "一次性体验额度");
        free.put("description", "新用户赠送 " + freeCredits + " 次官方 AI 分析额度");
        plans.add(free);
        LinkedHashMap<String, Object> pro = new LinkedHashMap<>();
        pro.put("id", "pro");
        pro.put("name", "专业版");
        pro.put("price", proPrice);
        pro.put("credits", proCredits);
        pro.put("periodLabel", "每月 " + proCredits + " 次");
        pro.put("description", "每月 " + proCredits + " 次官方 AI 分析与自动提取，到期自动续期");
        plans.add(pro);
        m.put("plans", plans);

        LinkedHashMap<String, Object> official = new LinkedHashMap<>();
        official.put("configured", settings.officialConfigured());
        official.put("model", settings.officialModel());
        official.put("baseUrl", settings.officialBaseUrl());
        m.put("official", official);
        return m;
    }
}
