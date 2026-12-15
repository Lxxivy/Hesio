package com.hesio.common;

import com.hesio.api.auth.SessionService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

/**
 * Non-blocking authentication: resolves the hesio_session cookie for /api/* when present.
 * Endpoints decide whether they need a session via {@link AuthContext#require()}.
 */
@Component
public class AuthFilter extends OncePerRequestFilter {
    private final SessionService sessions;

    public AuthFilter(SessionService sessions) {
        this.sessions = sessions;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String uri = request.getRequestURI();
        return uri == null || !uri.startsWith("/api/");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        try {
            String token = Web.cookie(request, SessionService.COOKIE);
            if (token != null && !token.isEmpty()) {
                AuthUser user = sessions.resolve(token, Web.ip(request));
                if (user != null) {
                    AuthContext.set(user);
                } else {
                    sessions.deleteByToken(token);
                    response.addHeader("Set-Cookie", sessions.clearCookieHeader());
                }
            }
            chain.doFilter(request, response);
        } finally {
            AuthContext.clear();
        }
    }
}
