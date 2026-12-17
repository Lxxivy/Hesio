/**
 * Quote one CSV cell (RFC 4180) and neutralize spreadsheet formulas.
 *
 * A quoted CSV cell is still interpreted as a formula by Excel/WPS when its
 * text starts with =, +, -, @, tab or carriage return. Prefixing an apostrophe
 * keeps the original text visible in the cell without executing it. This must
 * be applied to user-controlled columns before the CSV is downloaded.
 */
export function csvCell(value) {
  let text = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

/** Join header and row arrays as CRLF-delimited RFC 4180 CSV. */
export function csvText(rows) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
}
