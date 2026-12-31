package com.hesio.api.ai;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/** 当前登录成员的个人 AI 密钥库；不依赖项目角色，也不能由 AI 成员账号调用。 */
@RestController
@RequestMapping("/api/me/ai-keys")
public class UserAiKeysController {
    private final UserAiKeysService keys;

    public UserAiKeysController(UserAiKeysService keys) {
        this.keys = keys;
    }

    private static AuthUser human() {
        AuthUser actor = AuthContext.require();
        if (actor.isAgent()) throw ApiException.forbidden("仅成员账号可以管理个人 AI 密钥");
        return actor;
    }

    @GetMapping
    public Object list() {
        return keys.list(human());
    }

    @PostMapping
    public Object create(@RequestBody(required = false) Map<String, Object> body) {
        return keys.create(human(), body == null ? Map.of() : body);
    }

    @PutMapping("/{keyId}")
    public Object update(@PathVariable String keyId, @RequestBody(required = false) Map<String, Object> body) {
        return keys.update(human(), keyId, body == null ? Map.of() : body);
    }

    @DeleteMapping("/{keyId}")
    public Object delete(@PathVariable String keyId) {
        return keys.delete(human(), keyId);
    }
}
