package com.hesio.common;

/** Per-request holder filled by {@link AuthFilter}. */
public final class AuthContext {
    private static final ThreadLocal<AuthUser> HOLDER = new ThreadLocal<>();
    private AuthContext() {}

    public static void set(AuthUser user) { HOLDER.set(user); }
    public static void clear() { HOLDER.remove(); }
    public static AuthUser get() { return HOLDER.get(); }

    public static AuthUser require() {
        AuthUser u = HOLDER.get();
        if (u == null) throw ApiException.unauthorized();
        return u;
    }
}
