package com.hesio.common;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

public final class Ids {
    private Ids() {}

    /** URL-safe, collision-resistant id with a domain prefix (e.g. item_3f2a...). */
    public static String newId(String prefix) {
        return prefix + "_" + UUID.randomUUID().toString().replace("-", "");
    }

    /** ISO-8601 UTC with millisecond precision, same shape as JavaScript Date#toISOString. */
    public static String nowIso() {
        return Instant.now().truncatedTo(ChronoUnit.MILLIS).toString();
    }
}
