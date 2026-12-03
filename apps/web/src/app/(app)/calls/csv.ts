/** Rows as CSV text: every cell quoted, and a cell a spreadsheet would run as a formula made plain text. */
export function toCsv(rows: (string | number)[][]) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const text = String(cell);
          const safe = /^[\s\u0000-\u001f\u007f]*[=+\-@]/u.test(text)
            ? `'${text}`
            : text;
          return `"${safe.replaceAll('"', '""')}"`;
        })
        .join(","),
    )
    .join("\r\n");
}
