package com.hesio.common;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CalendarDatesTest {
    @Test
    void acceptsExistingGregorianDatesIncludingLeapDays() {
        assertTrue(CalendarDates.isValid("2026-12-16"));
        assertTrue(CalendarDates.isValid("2024-02-29"));
        assertTrue(CalendarDates.isValid("2000-02-29"));
    }

    @Test
    void rejectsImpossibleDaysMonthsAndNonIsoShapes() {
        assertFalse(CalendarDates.isValid("2026-02-29"));
        assertFalse(CalendarDates.isValid("2026-02-30"));
        assertFalse(CalendarDates.isValid("2026-04-31"));
        assertFalse(CalendarDates.isValid("2026-13-01"));
        assertFalse(CalendarDates.isValid("2026-00-10"));
        assertFalse(CalendarDates.isValid("1900-02-29"));
        assertFalse(CalendarDates.isValid("2026-2-3"));
        assertFalse(CalendarDates.isValid("2026-12-16T00:00:00"));
        assertFalse(CalendarDates.isValid(""));
        assertFalse(CalendarDates.isValid(null));
    }
}
