package com.hesio.common;

import java.util.Map;

public record ProjectAccess(Map<String, Object> project, String role) {}
