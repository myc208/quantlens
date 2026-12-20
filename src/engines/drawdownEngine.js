/**
 * drawdownEngine.js (V6.0): every big fall from a high, how deep it went and how long the way back took.
 *
 * Over the whole stored history (up to five years of dividend-adjusted daily closes, the series the
 * stops and the earnings moves use, whatever the time range):
 *
 *   fall       starts at a closing high, runs to the lowest close after it, and ends on the first
 *              close at or above that high again (the recovery); a fall still under its high at the
 *              last close is ongoing
 *   counted    only falls at least as deep as the asset class's threshold: 15% for a stock, 10% for
 *              a fund or an index, 30% for a coin, so ordinary wobbles are left out
 *   value      the deepest fall in the history (the maximum drawdown), whether or not it recovered
 *
 * Closes only, so intraday lows (deeper) are not seen, and a fall that began before the history
 * starts is measured from the first stored close. Past falls describe what has happened; they say
 * nothing about whether or when the next one comes.
 */

import { isNum } from '../core/precisionMath.js';
import { traced, notAvailable, input, step, threshold, interpretation, fmtPct, fmtN } from '../core/derivationTracer.js';

export const DRAWDOWN_CONFIG = Object.freeze({
  minDepth: Object.freeze({ equity: 0.15, etf: 0.10, index: 0.10, crypto: 0.30 }),
  minSessions: 60,
});

const DAY_MS = 86400000;

function calendarDays(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS);
}

function episode(dates, close, peak, trough, recovery) {
  const end = recovery ?? dates.length - 1;
  return {
    peakDate: dates[peak], peak: close[peak], troughDate: dates[trough], trough: close[trough],
    depth: close[trough] / close[peak] - 1,
    recoveryDate: recovery === null ? null : dates[recovery],
    toTrough: trough - peak,
    toRecover: recovery === null ? null : recovery - trough,
    sessions: end - peak,
    days: calendarDays(dates[peak], dates[end]),
    ongoing: recovery === null,
  };
}

/**
 * Every fall of at least `minDepth` (a positive fraction) in a close series, oldest first.
 * @returns {{ episodes:object[], deepest:object|null, current:{ depth:number, peakDate:string, peak:number, sessions:number } | null }}
 */
export function drawdownEpisodes(dates, close, minDepth) {
  const episodes = [];
  const first = close.findIndex((value) => isNum(value) && value > 0);
  if (first < 0) return { episodes, deepest: null, current: null };
  let peak = first;
  let last = first;
  let trough = null;
  let deepest = null;
  const consider = (candidate) => { if (!deepest || candidate.depth < deepest.depth) deepest = candidate; };
  for (let i = first + 1; i < close.length; i += 1) {
    if (!isNum(close[i]) || close[i] <= 0) continue;
    if (close[i] >= close[peak]) {
      if (trough !== null) {
        const fall = episode(dates, close, peak, trough, i);
        consider(fall);
        if (fall.depth <= -minDepth) episodes.push(fall);
      }
      peak = i;
      trough = null;
    } else if (trough === null || close[i] < close[trough]) {
      trough = i;
    }
    last = i;
  }
  if (trough !== null) {
    const fall = episode(dates, close, peak, trough, null);
    consider(fall);
    if (fall.depth <= -minDepth) episodes.push(fall);
  }
  const current = { depth: close[last] / close[peak] - 1, peakDate: dates[peak], peak: close[peak], sessions: last - peak };
  return { episodes, deepest, current };
}

function median(values) {
  const sorted = values.filter(isNum).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The drawdown history of one asset: { metrics: { drawdownHistory } }. */
export function analyzeDrawdowns(asset) {
  const id = 'drawdownHistory';
  const label = 'Big falls and recoveries';
  const formula = 'Fall = lowest close ÷ the closing high before it − 1; recovered on the first close back at that high';
  const series = asset ? asset.longSeries ?? asset.series : null;
  const minDepth = DRAWDOWN_CONFIG.minDepth[asset ? asset.assetClass : ''] ?? DRAWDOWN_CONFIG.minDepth.equity;
  if (!series || !Array.isArray(series.close) || series.close.length < DRAWDOWN_CONFIG.minSessions) {
    return { metrics: { [id]: notAvailable({ id, label, unit: 'pct', formula, reason: `At least ${DRAWDOWN_CONFIG.minSessions} daily closes are needed to describe falls and recoveries.` }) } };
  }
  const { dates, close } = series;
  const { episodes, deepest, current } = drawdownEpisodes(dates, close, minDepth);
  const from = dates[0];
  const to = dates[dates.length - 1];
  const years = calendarDays(from, to) / 365.25;
  const recovered = episodes.filter((fall) => !fall.ongoing);
  const typicalBack = median(recovered.map((fall) => fall.sessions));
  const longest = recovered.reduce((best, fall) => (!best || fall.sessions > best.sessions ? fall : best), null);
  const value = deepest ? Math.min(0, deepest.depth) : 0;
  const inFall = current && current.depth <= -minDepth;
  const newestFirst = [...episodes].reverse();
  const limit = fmtPct(minDepth, 0);

  const deepestWords = deepest && deepest.depth < 0
    ? `The deepest fall was ${fmtPct(deepest.depth, 1)} (high ${deepest.peakDate}, low ${deepest.troughDate}), and ${deepest.ongoing ? 'it has not been recovered' : `it took ${plural(deepest.sessions, 'session')} from the high to get back`}.`
    : 'It never closed below an earlier high.';
  const nowWords = current && current.depth < 0
    ? ` It is now ${fmtPct(-current.depth, 1)} below its high of ${current.peakDate}.`
    : ' It is at its high.';

  return {
    metrics: {
      [id]: traced({
        id, label, value, unit: 'pct', tone: inFall ? 'caution' : 'neutral',
        meta: {
          minDepth, count: episodes.length, recoveredCount: recovered.length, typicalBack, longest, deepest, current, from, to, years,
          episodes: newestFirst,
          table: {
            caption: `Every fall of ${limit} or more since ${from}, newest first`,
            columns: [
              { key: 'peakDate', label: 'High', unit: 'date' },
              { key: 'troughDate', label: 'Low', unit: 'date' },
              { key: 'depth', label: 'Fall', unit: 'pct' },
              { key: 'toTrough', label: 'Sessions down', unit: 'count' },
              { key: 'recoveryDate', label: 'Back at the high', unit: 'date', empty: 'not yet' },
              { key: 'sessions', label: 'Sessions, high to high', unit: 'count', ongoingKey: 'ongoing' },
            ],
            rows: newestFirst,
            filename: 'falls',
          },
        },
        formula,
        rawInputs: [
          input('Dividend-adjusted daily closes', String(close.length), '', `${from} → ${to}`, to),
          input('Threshold for a big fall', minDepth, 'fraction', `${asset.assetClass} assets`),
          ...newestFirst.slice(0, 8).map((fall) => input(`Fall from the high of ${fall.peakDate}`, fall.depth, 'fraction', fall.ongoing ? 'not recovered' : `back on ${fall.recoveryDate}`, fall.troughDate)),
        ],
        steps: [
          step('Track the highest close so far, and the lowest close after it', `${close.length} closes`, `${plural(episodes.length, 'fall')} of ${limit} or more`),
          step('Deepest fall from a high (maximum drawdown)', deepest ? `${deepest.peakDate} → ${deepest.troughDate}` : 'none', fmtPct(value, 1)),
          step('Typical time back to the high (median, recovered falls only)', `${recovered.length} recovered`, isNum(typicalBack) ? plural(Math.round(typicalBack), 'session') : 'N/A'),
          step('Where the last close stands', current ? `${fmtN(close[close.length - 1], 2)} against the high of ${current.peakDate} (${fmtN(current.peak, 2)})` : 'N/A', current ? fmtPct(current.depth, 1) : 'N/A'),
        ],
        interpretation: interpretation(
          `In ${fmtN(years, 1)} years of stored closes, ${asset.ticker} fell ${limit} or more from a high ${episodes.length === 1 ? 'once' : `${episodes.length} times`}${episodes.length ? `, and got back to the high ${recovered.length === episodes.length ? 'every time' : `${recovered.length} of those times`}` : ''}. ${deepestWords}${nowWords}`,
          [threshold(`Less than ${limit} below the high`, 'Not in a big fall', 'neutral'), threshold(`${limit} or more below the high`, 'In a fall as deep as the ones listed', 'caution')],
          'Daily closes, dividend-adjusted: intraday lows were deeper. The falls describe the past; they do not say whether or when the next one comes, or how long it would last.',
        ),
      }),
    },
  };
}
