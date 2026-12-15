package com.hesio.api.ai;

import com.hesio.common.Json;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Minimal OpenAI-compatible Chat Completions client (DeepSeek, Qwen, Kimi, Ollama, vLLM...).
 * It only depends on {@code POST {baseUrl}/chat/completions} with a Bearer key, so both the
 * official AI gateway and customer-supplied endpoints share the same code path.
 */
@Service
public class AiClient {
    public static class ChatResult {
        public String content;
        public int promptTokens;
        public int completionTokens;
    }

    /** Failure of a single provider call; translated into an HTTP error by the caller. */
    public static class AiCallException extends RuntimeException {
        public final int status;
        public final String code;

        public AiCallException(int status, String code, String message) {
            super(message);
            this.status = status;
            this.code = code;
        }
    }

    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    public static String normalizeUrl(String baseUrl) {
        String b = baseUrl == null ? "" : baseUrl.trim();
        while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
        if (b.endsWith("/chat/completions")) return b;
        return b + "/chat/completions";
    }

    public ChatResult chat(String baseUrl, String apiKey, String model, String system, String user,
                            int maxTokens, int timeoutSeconds) {
        List<Map<String, Object>> messages = new ArrayList<>();
        Map<String, Object> sys = new LinkedHashMap<>();
        sys.put("role", "system");
        sys.put("content", system);
        messages.add(sys);
        Map<String, Object> usr = new LinkedHashMap<>();
        usr.put("role", "user");
        usr.put("content", user);
        messages.add(usr);
        return chat(baseUrl, apiKey, model, messages, maxTokens, timeoutSeconds);
    }

    public ChatResult chat(String baseUrl, String apiKey, String model, List<Map<String, Object>> messages,
                            int maxTokens, int timeoutSeconds) {
        String url = normalizeUrl(baseUrl);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", model);
        body.put("messages", messages);
        body.put("temperature", 0.2);
        body.put("stream", false);
        body.put("max_tokens", maxTokens);

        HttpRequest request;
        try {
            request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofSeconds(timeoutSeconds))
                    .header("Authorization", "Bearer " + apiKey)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(Json.write(body), StandardCharsets.UTF_8))
                    .build();
        } catch (IllegalArgumentException e) {
            throw new AiCallException(400, "ai_invalid_config", "AI 接口地址不合法：" + url);
        }

        HttpResponse<String> response;
        try {
            response = http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (HttpTimeoutException e) {
            throw new AiCallException(504, "ai_timeout", "AI 接口响应超时（超过 " + timeoutSeconds + " 秒），请稍后重试");
        } catch (IOException e) {
            throw new AiCallException(502, "ai_upstream_error", "无法连接 AI 接口：" + shortMessage(e));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AiCallException(502, "ai_upstream_error", "AI 接口调用被中断");
        }

        int status = response.statusCode();
        String raw = response.body() == null ? "" : response.body();
        if (status < 200 || status >= 300) {
            String detail = null;
            try {
                Map<String, Object> err = Json.readMap(raw);
                Map<String, Object> em = Json.asMap(err.get("error"));
                Object m = em.get("message");
                if (m != null) detail = String.valueOf(m);
            } catch (Exception ignored) {
                // fall through to the raw snippet
            }
            if (detail == null || detail.isBlank()) detail = snippet(raw, 240);
            throw new AiCallException(502, "ai_upstream_error",
                    "AI 接口返回 HTTP " + status + (detail == null || detail.isBlank() ? "" : "：" + detail));
        }

        Map<String, Object> root = Json.readMap(raw);
        List<Object> choices = Json.asList(root.get("choices"));
        if (choices.isEmpty()) {
            throw new AiCallException(502, "ai_upstream_error",
                    "AI 接口响应缺少 choices（请确认该接口兼容 OpenAI Chat Completions 规范）");
        }
        Map<String, Object> first = Json.asMap(choices.get(0));
        Map<String, Object> message = Json.asMap(first.get("message"));
        Object contentObj = message.get("content");
        String content;
        if (contentObj instanceof String s) {
            content = s;
        } else if (contentObj instanceof List<?> parts) {
            StringBuilder sb = new StringBuilder();
            for (Object p : parts) {
                Object t = Json.asMap(p).get("text");
                if (t != null) sb.append(t);
            }
            content = sb.toString();
        } else {
            content = null;
        }
        if (content == null || content.isBlank()) {
            throw new AiCallException(502, "ai_upstream_error", "AI 接口返回了空内容");
        }
        ChatResult result = new ChatResult();
        result.content = content;
        Map<String, Object> usage = Json.asMap(root.get("usage"));
        result.promptTokens = Math.max(0, Json.integer(usage.get("prompt_tokens"), 0));
        result.completionTokens = Math.max(0, Json.integer(usage.get("completion_tokens"), 0));
        return result;
    }

    private static String snippet(String raw, int max) {
        if (raw == null) return "";
        String s = raw.replaceAll("\\s+", " ").trim();
        return s.length() <= max ? s : s.substring(0, max) + "…";
    }

    private static String shortMessage(Throwable e) {
        String m = e.getMessage();
        if (m == null || m.isBlank()) return e.getClass().getSimpleName();
        return m.length() > 200 ? m.substring(0, 200) : m;
    }
}
