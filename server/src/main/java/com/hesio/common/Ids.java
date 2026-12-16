package com.hesio.common;

import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.UUID;

public final class Ids {
    // created_at columns are ISO-8601 text sorted lexicographically. Keep exactly three
    // fractional digits so a whole-second value (".000Z") never sorts after a later
    // same-second value that has a non-zero millisecond part (".047Z").
    private static final DateTimeFormatter ISO_MILLIS = new DateTimeFormatterBuilder().appendInstant(3).toFormatter();

    private Ids() {}

    /** URL-safe, collision-resistant id with a domain prefix (e.g. item_3f2a...). */
    public static String newId(String prefix) {
        return prefix + "_" + UUID.randomUUID().toString().replace("-", "");
    }

    /** ISO-8601 UTC with millisecond precision, same shape as JavaScript Date#toISOString. */
    public static String nowIso() {
        return formatIso(Instant.now());
    }

    static String formatIso(Instant instant) {
        return ISO_MILLIS.format(instant);
    }
}
