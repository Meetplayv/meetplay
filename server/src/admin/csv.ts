type Cell = string | number | null;

function cell(value: Cell): string {
  if (value === null) return '';
  let s = String(value);
  // Names and comments are typed by strangers. A spreadsheet runs anything
  // starting with these characters as a formula, so neutralise it.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The BOM makes Excel read the file as UTF-8, so accented names survive. */
export function toCsv(header: string[], rows: Cell[][]): string {
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
