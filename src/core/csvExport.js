/**
 * csvExport.js (V6.0): tables as CSV files, built and saved in the browser.
 *
 * Nothing leaves the page: the file is made from what is on screen and handed to the browser's
 * download with a temporary object URL. Percentages are written as percentage numbers (12.5 for
 * 12.5%) and named so in the header; missing values are empty cells. A text cell that a
 * spreadsheet would read as a formula (it starts with = + - @, a tab or a carriage return) gets a
 * leading apostrophe, so an asset name can never run as a formula.
 */

import { isNum } from './precisionMath.js';

const FORMULA_START = /^[=+\-@\t\r]/;

/** One cell: numbers as they are (rounded to `digits` decimals), text quoted when it must be. */
export function csvCell(value, digits = 6) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return isNum(value) ? String(Number(value.toFixed(digits))) : '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  let text = String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows (the first is the header) as CSV text, with a byte-order mark so spreadsheets read UTF-8. */
export function toCsv(rows) {
  return `\uFEFF${rows.map((row) => row.map((cell) => csvCell(cell)).join(',')).join('\r\n')}\r\n`;
}

/** quantlens-leaderboard-2026-12-19.csv */
export function csvFilename(kind, asOf) {
  const day = typeof asOf === 'string' && /^\d{4}-\d{2}-\d{2}/.test(asOf) ? asOf.slice(0, 10) : new Date().toISOString().slice(0, 10);
  return `quantlens-${kind}-${day}.csv`;
}

/** A metric's cell: percentages ×100, labels as text, anything not available empty. */
export function metricCell(metric) {
  if (!metric || metric.status !== 'ok') return null;
  if (typeof metric.value === 'string') return metric.value;
  if (!isNum(metric.value)) return null;
  return metric.unit === 'pct' ? metric.value * 100 : metric.value;
}

/**
 * V6.0: a metric's history table (meta.table: { columns, rows }) as CSV rows. Dates stay ISO,
 * percentages become percent figures with "(%)" in the header, and an empty cell stays empty.
 */
export function tableCsvRows(table) {
  const columns = table && Array.isArray(table.columns) ? table.columns : [];
  const header = columns.map((column) => (column.unit === 'pct' ? `${column.label} (%)` : column.label));
  const rows = (table && Array.isArray(table.rows) ? table.rows : []).map((row) => columns.map((column) => {
    const value = row[column.key];
    if (value === null || value === undefined) return null;
    return column.unit === 'pct' && isNum(value) ? value * 100 : value;
  }));
  return [header, ...rows];
}

/** Hand the text to the browser as a download. Returns the file name. */
export function downloadCsv(filename, text, { doc = document, urls = URL } = {}) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const href = urls.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = href;
  link.download = filename;
  link.hidden = true;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => urls.revokeObjectURL(href), 0);
  return filename;
}
