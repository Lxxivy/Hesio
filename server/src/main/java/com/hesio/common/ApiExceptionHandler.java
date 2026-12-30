package com.hesio.common;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.async.AsyncRequestNotUsableException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.servlet.NoHandlerFoundException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import java.util.LinkedHashMap;
import java.util.Map;

/** Maps exceptions to the API error envelope { error: { code, message, details? } }. */
@RestControllerAdvice
public class ApiExceptionHandler {
    private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

    private static Map<String, Object> body(String code, String message, Object details) {
        Map<String, Object> error = new LinkedHashMap<>();
        error.put("code", code);
        error.put("message", message);
        if (details != null) error.put("details", details);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("error", error);
        return out;
    }

    @ExceptionHandler(ApiException.class)
    public ResponseEntity<Map<String, Object>> handleApi(ApiException e) {
        // 显式固定错误体媒体类型：下载类端点会带 Accept: application/zip 等，仍应返回结构化 401/403/400，
        // 而不是因无法协商 JSON 错误体而退化成无内容的 500。
        return ResponseEntity.status(e.getStatus()).contentType(MediaType.APPLICATION_JSON)
                .body(body(e.getCode(), e.getMessage(), e.getDetails()));
    }

    @ExceptionHandler({
            HttpMessageNotReadableException.class,
            MissingServletRequestParameterException.class,
            MethodArgumentTypeMismatchException.class
    })
    public ResponseEntity<Map<String, Object>> handleBadRequest(Exception e) {
        return ResponseEntity.status(400).contentType(MediaType.APPLICATION_JSON)
                .body(body("validation_error", "请求参数不合法", null));
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<Map<String, Object>> handleUploadTooLarge(MaxUploadSizeExceededException e) {
        return ResponseEntity.status(413).contentType(MediaType.APPLICATION_JSON)
                .body(body("file_too_large", "成果文件不能超过 20 MB", null));
    }

    @ExceptionHandler(MultipartException.class)
    public ResponseEntity<Map<String, Object>> handleMultipart(MultipartException e) {
        return ResponseEntity.status(400).contentType(MediaType.APPLICATION_JSON)
                .body(body("validation_error", "上传请求格式不正确，请使用 multipart/form-data", null));
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<Map<String, Object>> handleIntegrity(DataIntegrityViolationException e) {
        Throwable cause = e.getMostSpecificCause() != null ? e.getMostSpecificCause() : e;
        String msg = cause.getMessage() == null ? "" : cause.getMessage();
        if (msg.contains("item dependency cycle detected")) {
            return ResponseEntity.status(409).contentType(MediaType.APPLICATION_JSON)
                    .body(body("dependency_cycle", "依赖关系形成环，无法添加", null));
        }
        log.warn("data integrity violation: {}", msg);
        return ResponseEntity.status(409).contentType(MediaType.APPLICATION_JSON).body(body("conflict", "资源冲突", null));
    }

    @ExceptionHandler({NoResourceFoundException.class, NoHandlerFoundException.class, HttpRequestMethodNotSupportedException.class})
    public ResponseEntity<Map<String, Object>> handleNotFound(Exception e) {
        return ResponseEntity.status(404).contentType(MediaType.APPLICATION_JSON).body(body("not_found", "接口不存在", null));
    }

    /** 客户端关闭页面或重连时旧 SSE 连接被取消；响应已不可写，属正常断连而非服务端故障。 */
    @ExceptionHandler(AsyncRequestNotUsableException.class)
    public void handleClientDisconnect(AsyncRequestNotUsableException e) {
        log.debug("SSE client disconnected: {}", e.getMessage());
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<Map<String, Object>> handleOther(Exception e) {
        log.error("unhandled server error", e);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).contentType(MediaType.APPLICATION_JSON)
                .body(body("internal_error", "服务器内部错误", null));
    }
}
