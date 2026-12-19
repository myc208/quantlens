/**
 * incomeEngine.js (V6.0): what an allocation paid out over the past year, and when.
 *
 *   per holding   its trailing 12-month dividend yield (the Decision Radar's figure: dividends with
 *                 an ex-date in the 365 days to the last close, over that close), the ex-dates in
 *                 that year, the months they fell in, the last payment, and the next ex-date
 *                 (Yahoo's, or estimated from the payment rhythm, as the event layer does)
 *   the mix       the weighted trailing yield (Σ weight × yield, weights scaled to 100%; a holding
 *                 that paid nothing counts as 0%), and a 12-month calendar of who went ex-dividend
 *                 in each month of the past year
 *
 * It describes the past only: a yield is last year's dividends over today's price, and nothing
 * says the next year will pay the same. Yields are ratios, so holdings in USD and SGD add up
 * without converting currencies.
 */

import { isNum } from '../core/precisionMath.js';
import { trailingYield } from './radarEngine.js';
import { nextExDividendDate } from './eventEngine.js';

export const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const DAY_MS = 86_400_000;

/** One asset's income over the 365 days to its last close. */
export function incomeProfile(asset, today) {
  const series = asset && asset.longSeries;
  const last = series && Array.isArray(series.dates) ? series.dates.length - 1 : -1;
  const base = { ticker: asset ? asset.ticker : null, currency: asset ? asset.currency : null, yield: null, total: null, payments: 0, exDates: [], months: [], last: null, next: null, asOf: null };
  if (!asset || asset.assetClass === 'index' || last < 0) return base;
  const day = series.dates[last];
  const close = series.close[last];
  const trailing = trailingYield(asset.dividends, day, close);
  const dividends = asset.dividends && Array.isArray(asset.dividends.dates) ? asset.dividends : { dates: [], amounts: [] };
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - 365 * DAY_MS).toISOString().slice(0, 10);
  const exDates = dividends.dates.filter((date) => date > from && date <= day);
  const lastIndex = dividends.dates.length - 1;
  return {
    ...base,
    yield: trailing.value,
    total: trailing.total,
    payments: trailing.payments,
    exDates,
    months: [...new Set(exDates.map((date) => Number(date.slice(5, 7)) - 1))].sort((a, b) => a - b),
    last: lastIndex >= 0 ? { date: dividends.dates[lastIndex], amount: dividends.amounts[lastIndex] } : null,
    next: nextExDividendDate(asset.events, dividends, today),
    asOf: day,
  };
}

/**
 * The allocation's income.
 * @param {{ asset:object, weight:number }[]} entries weights in any unit; scaled to fractions of 1
 * @param {string} today YYYY-MM-DD, for the next ex-dates
 */
export function portfolioIncome(entries, today) {
  const list = (Array.isArray(entries) ? entries : []).filter((entry) => entry && entry.asset && isNum(entry.weight) && entry.weight > 0);
  const total = list.reduce((sum, entry) => sum + entry.weight, 0);
  if (!list.length || !(total > 0)) return { ok: false, holdings: [], weightedYield: null, calendar: [], payers: [], nonPayers: [] };
  const holdings = list.map((entry) => ({ ...incomeProfile(entry.asset, today), weight: entry.weight / total }));
  const weightedYield = holdings.reduce((sum, holding) => sum + holding.weight * (isNum(holding.yield) ? holding.yield : 0), 0);
  const calendar = MONTHS.map((name, month) => ({
    month, name, tickers: holdings.filter((holding) => holding.months.includes(month)).map((holding) => holding.ticker),
  }));
  const upcoming = holdings.filter((holding) => holding.next).sort((a, b) => a.next.date.localeCompare(b.next.date) || a.ticker.localeCompare(b.ticker));
  return {
    ok: true,
    holdings,
    weightedYield,
    calendar,
    upcoming: upcoming.map((holding) => ({ ticker: holding.ticker, date: holding.next.date, estimated: holding.next.estimated })),
    payers: holdings.filter((holding) => holding.payments > 0).map((holding) => holding.ticker),
    nonPayers: holdings.filter((holding) => holding.payments === 0).map((holding) => holding.ticker),
  };
}
