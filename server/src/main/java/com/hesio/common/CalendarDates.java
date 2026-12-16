package com.hesio.common;

import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.regex.Pattern;

/**
 * Calendar dates accepted by the HTTP API. A value must be exactly YYYY-MM-DD
 * and must exist in the Gregorian calendar. Checking only the shape would let
 * impossible values such as 2026-02-30 reach storage, where later date
 * comparisons and timeline views would silently treat them as unscheduled.
 */
public final class CalendarDates {
    private static final Pattern ISO_DATE = Pattern.compile("^\\d{4}-\\d{2}-\\d{2}$");

    private CalendarDates() {
    }

    public static boolean isValid(String value) {
        if (value == null || !ISO_DATE.matcher(value).matches()) return false;
        try {
            LocalDate.parse(value);
            return true;
        } catch (DateTimeParseException e) {
            return false;
        }
    }
}
