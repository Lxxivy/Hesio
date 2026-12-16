package com.hesio.common;

import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class IdsTest {

    @Test
    void alwaysFormatsExactlyThreeFractionalDigits() {
        assertEquals("2026-12-16T10:33:00.000Z", Ids.formatIso(Instant.parse("2026-12-16T10:33:00Z")));
        assertEquals("2026-12-16T10:33:00.047Z", Ids.formatIso(Instant.parse("2026-12-16T10:33:00.047Z")));
        assertEquals("2026-12-16T10:33:00.100Z", Ids.formatIso(Instant.parse("2026-12-16T10:33:00.100Z")));
        assertEquals("2026-12-16T10:33:00.999Z", Ids.formatIso(Instant.parse("2026-12-16T10:33:00.999Z")));
        assertEquals(Instant.parse("2026-12-16T10:33:00Z"), Instant.parse(Ids.formatIso(Instant.parse("2026-12-16T10:33:00Z"))));
    }

    @Test
    void wholeSecondSortsBeforeLaterSameSecond() {
        String accepted = Ids.formatIso(Instant.parse("2026-12-16T10:33:00Z"));
        String completed = Ids.formatIso(Instant.parse("2026-12-16T10:33:00.047Z"));
        assertTrue(accepted.compareTo(completed) < 0);
    }
}
