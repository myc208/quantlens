/**
 * radarRecordEngine.js: what followed the Decision Radar, replayed over the stored years (V5.2).
 *
 * For every past session with 200 closes behind it, the health score and tier are recomputed by
 * the radar engine's own scoreSession and healthTier, from the history up to that day only (the
 * dividend history, the benchmark and the volatility as they stood then), so the last replayed day
 * reproduces today's live tier exactly. Then two questions are asked of the price that followed:
 *
 *   tiers   the total return over the next 63 sessions (about three months) after each tier,
 *           against the same asset's average day, and the rank IC of the score (0-4) against it
 *   stops   each horizon's two-stage stop, sized from that day's EWMA volatility and entered at
 *           that day's close, followed on closes for its holding period (short 21 sessions,
 *           medium 126, long 252): how often the initial stop was hit, how often the breakeven
 *           trigger was reached, and how often a stopped-out price was back above the exit by
 *           the end of the hold (a stop taken by an ordinary swing, not a lasting fall)
 *
 * Replayed at the Calm multiplier (×1.00): FRED's credit and rates pillars have no stored history,
 * so stops in past stressed markets were a little tighter here than the live engine would set them,
 * and the hit rates lean high, not low. Days on which a benchmark did not reach back three months
 * cannot score the strength point and are left out (the ES3.SI history starts later than the assets').
 *
 * Like the trend-regime research (backtestEngine.js), this reports what followed and never turns it
 * into a forecast: overlapping windows share days, the watchlist was chosen today with hindsight,
 * and five years hold only a handful of independent three-month periods per asset.
 */

import { isNum, mean } from '../core/precisionMath.js';
import { traced, notAvailable, input, step, threshold, interpretation, fmtN, fmtPct } from '../core/derivationTracer.js';
import { scoreSession, healthTier, horizonStop, RADAR_CONFIG, RADAR_TIERS, RADAR_HORIZONS, radarBenchmark } from './radarEngine.js';
import { spearman } from './backtestEngine.js';

export const RADAR_RECORD_CONFIG = Object.freeze({
  horizon: 63,                                                  // sessions ahead for the tier outcome
  holds: Object.freeze({ short: 21, medium: 126, long: 252 }), // sessions each horizon's stop is followed
  holdLabels: Object.freeze({ short: '1 month', medium: '6 months', long: '1 year' }),
  multiplier: 1,                                                // the Calm multiplier: no stored FRED history
  minDays: 120,                                                 // replayed days with an outcome before anything is reported
  minTierDays: 20,                                              // days in a tier before its average is reported
  minEntries: 30,                                               // stop entries before a horizon's rates are reported
  noiseIc: 0.05,
});

const HORIZON_NAMES = Object.freeze({ short: 'Short', medium: 'Medium', long: 'Long' });

/** Count, mean and share up of a list of returns. */
function describe(returns) {
  if (!returns.length) return { count: 0, mean: null, upShare: null };
  return { count: returns.length, mean: mean(returns), upShare: returns.filter((value) => value > 0).length / returns.length };
}

/**
 * One two-stage stop entered at closes[entry], followed on closes for `hold` sessions.
 * @returns {{ stage: 0|1|2, armed: boolean, exit: number, exitReturn: number, endReturn: number, recovered: boolean|null }}
 *   stage 1: the initial stop was hit; 2: the breakeven trigger was reached and the raised stop
 *   was hit; 0: still open at the end. `recovered` (stage 1 only): the close at the end of the hold
 *   was above the exit close.
 */
export function replayStop(closes, entry, hold, stop) {
  const start = closes[entry];
  const initLevel = start * (1 + stop.initPct);
  const trigger = start * (1 + stop.breakevenPct);
  const trail = Math.abs(stop.trailPct);
  const end = Math.min(closes.length - 1, entry + hold);
  const endReturn = closes[end] / start - 1;
  let armed = false;
  let high = start;
  for (let k = entry + 1; k <= end; k += 1) {
    const close = closes[k];
    if (!armed) {
      if (close <= initLevel) return { stage: 1, armed, exit: k, exitReturn: close / start - 1, endReturn, recovered: closes[end] > close };
      if (close >= trigger) {
        armed = true;
        high = close;
      }
      continue;
    }
    high = Math.max(high, close);
    if (close <= Math.max(start, high * (1 - trail))) return { stage: 2, armed, exit: k, exitReturn: close / start - 1, endReturn, recovered: null };
  }
  return { stage: 0, armed, exit: end, exitReturn: endReturn, endReturn, recovered: null };
}

/** Rates of one horizon's replayed stops. */
function summariseStops(results) {
  const entries = results.length;
  if (!entries) return { entries: 0 };
  const stopped = results.filter((result) => result.stage === 1);
  const recovered = stopped.filter((result) => result.recovered === true);
  return {
    entries,
    stopped: stopped.length,
    hitShare: stopped.length / entries,
    armedShare: results.filter((result) => result.armed).length / entries,
    trailedShare: results.filter((result) => result.stage === 2).length / entries,
    openShare: results.filter((result) => result.stage === 0).length / entries,
    recoveredShare: stopped.length ? recovered.length / stopped.length : null,
    exitMean: stopped.length ? mean(stopped.map((result) => result.exitReturn)) : null,
    stopMean: mean(results.map((result) => result.stop)),
  };
}

/**
 * The replay of one asset.
 * @param {object} asset normalised asset (longSeries: adjusted closes; dividends; series: the last year)
 * @param {object|null} benchmark from radarBenchmark()
 */
export function radarRecordAsset(asset, benchmark) {
  const series = asset.longSeries;
  const closes = series ? series.close : [];
  const n = closes.length;
  const window = asset.series && Array.isArray(asset.series.close) ? asset.series.close.length : 252;
  const { horizon, holds } = RADAR_RECORD_CONFIG;
  const measured = (session) => Boolean(session) && (!benchmark || benchmark.self || session.strength !== null);
  const sessions = new Array(n).fill(null);   // scored sessions whose strength point could be measured
  const volatility = new Array(n).fill(null); // every scored session's EWMA volatility, for the stops
  let uncovered = 0;
  for (let t = RADAR_CONFIG.smaSlow - 1; t < n; t += 1) {
    const session = scoreSession(asset, series, t, { benchmark, window });
    if (!session) continue;
    volatility[t] = session.volatility;
    if (measured(session)) sessions[t] = session;
    else uncovered += 1;
  }
  const tiers = [];
  const scores = [];
  const forward = [];
  const days = [];
  const stops = Object.fromEntries(RADAR_HORIZONS.map((name) => [name, []]));
  let lastTier = null;
  for (let t = RADAR_CONFIG.smaSlow - 1; t < n; t += 1) {
    // The stops need only that day's volatility, so they are replayed on every scored day.
    for (const name of RADAR_HORIZONS) {
      if (!volatility[t] || t + holds[name] >= n) continue;
      const stop = horizonStop(name, volatility[t].daily, RADAR_RECORD_CONFIG.multiplier);
      stops[name].push({ ...replayStop(closes, t, holds[name], stop), stop: stop.distance });
    }
    if (t < RADAR_CONFIG.smaSlow + 1 || !sessions[t] || !sessions[t - 1] || !sessions[t - 2]) continue;
    const { tier } = healthTier([sessions[t].score, sessions[t - 1].score, sessions[t - 2].score]);
    if (t === n - 1) lastTier = tier;
    if (t + horizon >= n) continue;
    tiers.push(tier);
    scores.push(sessions[t].score);
    forward.push(closes[t + horizon] / closes[t] - 1);
    days.push(series.dates[t]);
  }
  const base = describe(forward);
  const byTier = {};
  for (const tier of RADAR_TIERS) {
    const band = describe(forward.filter((_, i) => tiers[i] === tier));
    band.excess = isNum(band.mean) && isNum(base.mean) ? band.mean - base.mean : null;
    byTier[tier] = band;
  }
  const ic = forward.length >= 3 ? spearman(scores, forward) : null;
  const independent = Math.floor(forward.length / horizon);
  const tStat = isNum(ic) && independent > 2 && Math.abs(ic) < 1 ? ic * Math.sqrt((independent - 2) / (1 - ic * ic)) : null;
  const stopSummary = Object.fromEntries(RADAR_HORIZONS.map((name) => [name, summariseStops(stops[name])]));
  return {
    ticker: asset.ticker, days: days.length, span: days.length ? { from: days[0], to: days[days.length - 1] } : null,
    uncovered, lastTier, base, byTier, ic, independent, tStat, stops: stopSummary,
  };
}

const signedPct = (value, digits = 2) => (isNum(value) ? `${value >= 0 ? '+' : '−'}${fmtPct(Math.abs(value), digits)}` : 'N/A');
const share = (value) => (isNum(value) ? fmtPct(value, 0) : 'N/A');

/** The two traced metrics of one asset's replay: what followed its tiers, and how its stops fared. */
export function radarRecordMetrics(asset, record, currentTier) {
  const { horizon, holds, holdLabels, minDays, minTierDays, minEntries, noiseIc } = RADAR_RECORD_CONFIG;
  const tierId = 'radarRecord';
  const tierLabel = 'What followed each tier (backtest)';
  const tierFormula = `Average total return over the next ${horizon} sessions after each past day in a tier, against the asset's average day; rank IC of the score (0-4) against it`;
  const stopId = 'stopRecord';
  const stopLabel = 'How often the stops were hit (backtest)';
  const stopFormula = 'Each past day: the two-stage stop of each horizon at that day\'s volatility (×1.00), followed on closes for 21, 126 or 252 sessions';
  const metrics = {};
  const span = record.span ? `${record.span.from} to ${record.span.to}` : 'no days';
  const coverage = record.uncovered ? ` ${record.uncovered} earlier sessions were left out: the benchmark's history did not reach back three months.` : '';
  const caveat = `What followed, not a forecast. Overlapping ${horizon}-session windows share days, so the effective sample is about ${record.independent} periods; the watchlist was chosen today, with hindsight; closes are dividend-adjusted.`;

  const own = currentTier ? record.byTier[currentTier] : null;
  if (record.days < minDays) {
    const reason = `Only ${record.days} past days have 200 closes behind them and a ${horizon}-session outcome; at least ${minDays} are needed.${coverage}`;
    metrics[tierId] = notAvailable({ id: tierId, label: tierLabel, unit: 'pct', formula: tierFormula, reason });
  } else if (!own || own.count < minTierDays) {
    const reason = currentTier
      ? `Only ${own ? own.count : 0} of the ${record.days} replayed days were ${currentTier}; at least ${minTierDays} are needed to report what followed.${coverage}`
      : 'The current tier is not defined.';
    metrics[tierId] = notAvailable({ id: tierId, label: tierLabel, unit: 'pct', formula: tierFormula, reason,
      meta: { tier: currentTier, horizon, n: record.days, base: record.base, byTier: record.byTier, ic: record.ic } });
  } else {
    const meaningful = isNum(record.tStat) && Math.abs(record.tStat) >= 2 && Math.abs(record.ic) >= noiseIc;
    let verdict = `the score showed no reliable link with the next ${horizon} sessions (rank IC ${fmtN(record.ic, 2)}).`;
    if (!isNum(record.ic)) verdict = 'the scores did not vary enough to measure a link with what followed.';
    else if (meaningful && record.ic > 0) verdict = `higher scores were followed by better ${horizon}-session returns (rank IC ${fmtN(record.ic, 2)}): a modest, past-only pattern for this asset, not a promise.`;
    else if (meaningful) verdict = `higher scores were followed by WORSE ${horizon}-session returns (rank IC ${fmtN(record.ic, 2)}).`;
    const ownText = `After ${own.count} ${currentTier} days, ${asset.ticker} returned ${signedPct(own.mean)} on average over the next ${horizon} sessions, against ${signedPct(record.base.mean)} on all ${record.base.count} days. `;
    metrics[tierId] = traced({
      id: tierId, label: tierLabel, value: own.mean, unit: 'pct', tone: 'neutral',
      meta: { tier: currentTier, horizon, n: record.days, from: record.span.from, to: record.span.to, base: record.base, byTier: record.byTier, ic: record.ic, tStat: record.tStat, independent: record.independent, meaningful, uncovered: record.uncovered },
      formula: tierFormula,
      rawInputs: [
        input('Days replayed', record.days, 'days', `${span}, each scored from the history up to that day`),
        input('Average return over all those days', record.base.mean, 'fraction', `${horizon}-session forward total returns`),
      ],
      steps: [
        ...RADAR_TIERS.map((tier) => step(`${tier} days`, `${record.byTier[tier].count} days`,
          record.byTier[tier].count >= minTierDays ? `${signedPct(record.byTier[tier].mean)} on average (${signedPct(record.byTier[tier].excess)} vs all days), rose ${share(record.byTier[tier].upShare)} of the time` : `${record.byTier[tier].count ? 'too few to report' : 'none'}`)),
        step('All days', `${record.base.count} days`, `${signedPct(record.base.mean)} on average, rose ${share(record.base.upShare)} of the time`),
        step('Rank IC: the score\'s rank against the forward return\'s rank', `Spearman over ${record.days} days`, isNum(record.ic) ? fmtN(record.ic, 3) : 'N/A'),
        step(`Rough significance with about ${record.independent} non-overlapping ${horizon}-session periods`, 't ≈ IC × √((periods − 2) ÷ (1 − IC²))', isNum(record.tStat) ? fmtN(record.tStat, 2) : 'N/A'),
      ],
      interpretation: interpretation(
        `${ownText}Over ${record.days} days, ${verdict}`,
        [threshold(`|IC| below ${noiseIc}`, 'Indistinguishable from noise', 'neutral'), threshold(`|IC| ${noiseIc} or more with t ≥ 2`, 'A modest past pattern', 'neutral')],
        `${caveat}${coverage} A tier describes how the holding has behaved; it is not a recommendation.`,
      ),
      dependsOn: ['healthTier'],
    });
  }

  const medium = record.stops.medium;
  if (!medium || medium.entries < minEntries) {
    metrics[stopId] = notAvailable({ id: stopId, label: stopLabel, unit: 'pct', formula: stopFormula, reason: `Only ${medium ? medium.entries : 0} past days have 200 closes behind them and six months after them; at least ${minEntries} are needed.${coverage}` });
  } else {
    const steps = [];
    for (const name of RADAR_HORIZONS) {
      const result = record.stops[name];
      if (!result || result.entries < minEntries) {
        steps.push(step(`${HORIZON_NAMES[name]} stop, held ${holdLabels[name]}`, `${result ? result.entries : 0} entries`, 'too few to report'));
        continue;
      }
      steps.push(step(`${HORIZON_NAMES[name]} stop (average ${fmtPct(result.stopMean, 1)} below), held ${holdLabels[name]}: ${result.entries} entries`,
        `initial stop hit ${share(result.hitShare)} · breakeven trigger reached ${share(result.armedShare)} · trailed out ${share(result.trailedShare)} · still open ${share(result.openShare)}`,
        result.stopped ? `of the stopped, ${share(result.recoveredShare)} were back above the exit by the end; exits averaged ${signedPct(result.exitMean, 1)}` : 'never stopped'));
    }
    metrics[stopId] = traced({
      id: stopId, label: stopLabel, value: medium.hitShare, unit: 'pct', tone: 'neutral',
      meta: { holds, multiplier: RADAR_RECORD_CONFIG.multiplier, stops: record.stops, from: record.span ? record.span.from : null, to: record.span ? record.span.to : null },
      formula: stopFormula,
      rawInputs: [
        input('Entries', medium.entries, 'days', 'every replayed day with a full six months after it (medium horizon)'),
        input('Stop multiplier', RADAR_RECORD_CONFIG.multiplier, '×', 'Calm: the credit and rates pillars have no stored history'),
      ],
      steps,
      interpretation: interpretation(
        `Entered at any past close, the medium stop (about ${fmtPct(medium.stopMean, 1)} below) was hit within six months ${share(medium.hitShare)} of the time${medium.stopped ? `, and ${share(medium.recoveredShare)} of those stop-outs were back above the exit price by the end of the six months` : ''}.`,
        [],
        `Followed on closes: an intraday low can reach a stop sooner, and a gap can fill below it (exits averaged ${signedPct(medium.exitMean, 1)} against the stop). Replayed at ×1.00, so in past stressed markets these stops were tighter than the live engine would set them. ${caveat}`,
      ),
      dependsOn: ['stopMedium'],
    });
  }
  return metrics;
}

/** Count-weighted pooling of { count, mean } bands. */
function pool(bands) {
  const used = bands.filter((band) => band && band.count && isNum(band.mean));
  const count = used.reduce((total, band) => total + band.count, 0);
  return count ? { count, mean: used.reduce((total, band) => total + band.count * band.mean, 0) / count, assets: used.length } : { count: 0, mean: null, assets: 0 };
}

/**
 * The replay of the whole watchlist (run in the Web Worker): per asset, its record and its two
 * metrics; pooled, the tiers' average outcomes and excess over each asset's own average day, and
 * each horizon's stop rates.
 * @param {{ assets: object[], byTicker?: object, benchmarks?: object }} payload normalised assets
 *   (longSeries, series, dividends, market, assetClass), and what radarBenchmark() needs
 * @param {Record<string, string|null>} [currentTiers] today's tier of each asset, from analyzeRadar
 */
export function radarRecordWatchlist({ assets = [], benchmarks = {}, currentTiers = {} } = {}) {
  const byTicker = Object.fromEntries(assets.map((asset) => [asset.ticker, asset]));
  const results = {};
  for (const asset of assets) {
    if (asset.assetClass === 'index') continue;
    const benchmark = radarBenchmark(asset, { byTicker, benchmarks });
    const record = radarRecordAsset(asset, benchmark);
    results[asset.ticker] = { ...record, metrics: radarRecordMetrics(asset, record, currentTiers[asset.ticker] ?? record.lastTier) };
  }
  const reported = Object.values(results).filter((record) => record.days >= RADAR_RECORD_CONFIG.minDays);
  const tiers = {};
  for (const tier of RADAR_TIERS) {
    const pooled = pool(reported.map((record) => record.byTier[tier]));
    const excess = pool(reported.map((record) => ({ count: record.byTier[tier].count, mean: record.byTier[tier].excess })));
    const up = pool(reported.map((record) => ({ count: record.byTier[tier].count, mean: record.byTier[tier].upShare })));
    tiers[tier] = { ...pooled, excess: excess.mean, upShare: up.mean };
  }
  const stops = {};
  for (const name of RADAR_HORIZONS) {
    const list = reported.map((record) => record.stops[name]).filter((result) => result && result.entries);
    const weighted = (key, weight = 'entries') => pool(list.map((result) => ({ count: result[weight], mean: result[key] })));
    stops[name] = {
      entries: list.reduce((total, result) => total + result.entries, 0),
      hitShare: weighted('hitShare').mean, armedShare: weighted('armedShare').mean, trailedShare: weighted('trailedShare').mean,
      recoveredShare: weighted('recoveredShare', 'stopped').mean, exitMean: weighted('exitMean', 'stopped').mean, stopMean: weighted('stopMean').mean,
    };
  }
  const ics = reported.map((record) => record.ic).filter(isNum);
  const spans = reported.map((record) => record.span).filter(Boolean);
  return {
    byTicker: results,
    summary: {
      assets: reported.length, horizon: RADAR_RECORD_CONFIG.horizon, holds: RADAR_RECORD_CONFIG.holds,
      all: pool(reported.map((record) => record.base)), tiers, stops,
      meanIc: ics.length ? mean(ics) : null, positiveIc: ics.filter((ic) => ic > 0).length, icAssets: ics.length,
      meaningful: reported.filter((record) => isNum(record.tStat) && Math.abs(record.tStat) >= 2 && Math.abs(record.ic) >= RADAR_RECORD_CONFIG.noiseIc).length,
      span: spans.length ? { from: spans.map((s) => s.from).sort()[0], to: spans.map((s) => s.to).sort().at(-1) } : null,
    },
  };
}
