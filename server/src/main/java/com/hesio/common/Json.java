package com.hesio.common;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** JSON text column helpers and loose value coercion (JDBC returns Integer/Long/BigDecimal/byte[]). */
public final class Json {
    public static final ObjectMapper M = new ObjectMapper();
    private Json() {}

    public static String write(Object o) {
        try {
            return M.writeValueAsString(o);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    public static LinkedHashMap<String, Object> readMap(String raw) {
        if (raw == null || raw.isBlank()) return new LinkedHashMap<>();
        try {
            return M.readValue(raw, new TypeReference<LinkedHashMap<String, Object>>() {});
        } catch (Exception e) {
            return new LinkedHashMap<>();
        }
    }

    public static ArrayList<Object> readList(String raw) {
        if (raw == null || raw.isBlank()) return new ArrayList<>();
        try {
            return M.readValue(raw, new TypeReference<ArrayList<Object>>() {});
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }

    public static Object readAny(String raw, Object fallback) {
        if (raw == null || raw.isBlank()) return fallback;
        try {
            return M.readValue(raw, Object.class);
        } catch (Exception e) {
            return fallback;
        }
    }

    public static boolean bool(Object v) {
        if (v == null) return false;
        if (v instanceof Boolean b) return b;
        if (v instanceof Number n) return n.intValue() != 0;
        String s = String.valueOf(v);
        return s.equalsIgnoreCase("true") || s.equals("1");
    }

    public static int integer(Object v, int def) {
        if (v instanceof Number n) return n.intValue();
        if (v == null) return def;
        try {
            return Integer.parseInt(String.valueOf(v).trim());
        } catch (Exception e) {
            return def;
        }
    }

    public static Integer intOrNull(Object v) {
        if (v == null) return null;
        if (v instanceof Number n) return n.intValue();
        try {
            return Integer.parseInt(String.valueOf(v).trim());
        } catch (Exception e) {
            return null;
        }
    }

    public static String str(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> asMap(Object o) {
        return o instanceof Map ? (Map<String, Object>) o : new LinkedHashMap<>();
    }

    @SuppressWarnings("unchecked")
    public static List<Object> asList(Object o) {
        return o instanceof List ? (List<Object>) o : new ArrayList<>();
    }
}
