package com.hesio.common;

import java.util.LinkedHashMap;

/** Tiny helper for building JSON objects with preserved key order. */
public final class Maps {
    private Maps() {}

    public static LinkedHashMap<String, Object> of(Object... kv) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) {
            m.put(String.valueOf(kv[i]), kv[i + 1]);
        }
        return m;
    }
}
