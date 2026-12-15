package com.hesio.common;

/** Business error carrying the HTTP status and stable error code of the API contract. */
public class ApiException extends RuntimeException {
    private final int status;
    private final String code;
    private final Object details;

    public ApiException(int status, String code, String message, Object details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }

    public ApiException(int status, String code, String message) {
        this(status, code, message, null);
    }

    public int getStatus() { return status; }
    public String getCode() { return code; }
    public Object getDetails() { return details; }

    public static ApiException of(int status, String code, String message) {
        return new ApiException(status, code, message);
    }

    public static ApiException of(int status, String code, String message, Object details) {
        return new ApiException(status, code, message, details);
    }

    public static ApiException unauthorized() { return new ApiException(401, "unauthorized", "请先登录"); }
    public static ApiException unauthorized(String message) { return new ApiException(401, "unauthorized", message); }
    public static ApiException forbidden(String message) { return new ApiException(403, "forbidden", message == null ? "无权执行此操作" : message); }
    public static ApiException notFound(String message) { return new ApiException(404, "not_found", message == null ? "资源不存在" : message); }
    public static ApiException conflict(String message) { return new ApiException(409, "conflict", message == null ? "资源冲突" : message); }
    public static ApiException badRequest(String message) { return new ApiException(400, "validation_error", message == null ? "请求参数不合法" : message); }
    public static ApiException validation(Object details) { return new ApiException(400, "validation_error", "请求参数不合法", details); }
    public static ApiException dependencyCycle(String message) { return new ApiException(409, "dependency_cycle", message); }
}
